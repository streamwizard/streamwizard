package com.streamwizard.irl.diagnostics

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.streamwizard.irl.net.DiagnosticsUploadResult
import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class DiagnosticsRow(val part: DiagnosticsPart, val on: Boolean)

sealed interface DiagnosticsOutcome {
    data class Sent(val ref: String) : DiagnosticsOutcome
    data class Failed(val message: String) : DiagnosticsOutcome
}

data class DiagnosticsSendState(
    val loading: Boolean = true,
    val rows: List<DiagnosticsRow> = emptyList(),
    val note: String = "",
    val sending: Boolean = false,
    val outcome: DiagnosticsOutcome? = null,
    /** Reading the parts failed: shown instead of the rows. */
    val loadError: String? = null,
) {
    val canSend: Boolean get() = !loading && !sending && outcome !is DiagnosticsOutcome.Sent && rows.any { it.on }
}

/**
 * The confirm screen of "Send diagnostics to StreamWizard" (SWIRL-497). Made fresh each time the
 * screen opens (scoped to its back stack entry), so the defaults come back every time: Location,
 * older app logs and frame traces off. [send] is the only way to [upload], one request per tap;
 * a failure shows its reason and waits for the next tap, never retries by itself.
 */
class DiagnosticsSendViewModel(
    loadParts: suspend () -> List<DiagnosticsPart>,
    private val app: DiagnosticsApp,
    private val upload: suspend (DiagnosticsBundle) -> DiagnosticsUploadResult,
    /** `cacheDir/diagnostics-upload`: the gzip files of one send, emptied after it, success or failure. */
    private val tmpDir: File,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val maxUploadBytes: Long = DiagnosticsBundleBuilder.MAX_UPLOAD_BYTES,
    private val maxInputBytes: Long = DiagnosticsBundleBuilder.MAX_INPUT_BYTES,
) : ViewModel() {
    private val _state = MutableStateFlow(DiagnosticsSendState())
    val state: StateFlow<DiagnosticsSendState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            val parts = withContext(io) {
                try {
                    loadParts()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    null
                }
            }
            _state.update { s ->
                if (parts == null) s.copy(loading = false, loadError = "Could not read what can be sent. Go back and try again.")
                else s.copy(loading = false, rows = parts.map { DiagnosticsRow(it, it.defaultOn) })
            }
        }
    }

    fun toggle(name: String, on: Boolean) = _state.update { s ->
        s.copy(rows = s.rows.map { if (it.part.name == name) it.copy(on = on) else it })
    }

    fun setNote(text: String) = _state.update { it.copy(note = text.take(DiagnosticsBundleBuilder.NOTE_MAX)) }

    /** Send (or Try again): a new tap each time. Does nothing while sending or with nothing on. */
    fun send() {
        val s = _state.value
        if (!s.canSend) return
        _state.update { it.copy(sending = true, outcome = null) }
        val parts = s.rows.filter { it.on }.map { it.part }
        viewModelScope.launch {
            val outcome = try {
                val bundle = withContext(io) {
                    tmpDir.deleteRecursively()
                    DiagnosticsBundleBuilder.build(parts, s.note, app, tmpDir, maxInputBytes)
                }
                // Over the server's cap: refused here, before any network.
                if (bundle.gzipBytes > maxUploadBytes) TOO_BIG else outcome(upload(bundle), parts)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                DiagnosticsOutcome.Failed("Could not make the diagnostics files. Try again.")
            } catch (e: OutOfMemoryError) {
                DiagnosticsOutcome.Failed("Not enough memory to make the diagnostics files. Switch off big parts and try again.")
            } finally {
                withContext(NonCancellable + io) { tmpDir.deleteRecursively() }
            }
            _state.update { it.copy(sending = false, outcome = outcome) }
        }
    }

    /** The redacted text of [part] as it is sent (long files: first and last lines). */
    suspend fun preview(part: DiagnosticsPart): String = withContext(io) {
        try {
            DiagnosticsBundleBuilder.preview(part)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            "Could not read this part (${e.javaClass.simpleName})."
        }
    }

    private fun outcome(r: DiagnosticsUploadResult, parts: List<DiagnosticsPart>): DiagnosticsOutcome = when (r) {
        is DiagnosticsUploadResult.Sent -> DiagnosticsOutcome.Sent(r.ref)
        DiagnosticsUploadResult.NotSignedIn -> DiagnosticsOutcome.Failed("You are signed out. Sign in and try again.")
        DiagnosticsUploadResult.NoAccess -> DiagnosticsOutcome.Failed("Your account has no StreamWizard Live access.")
        DiagnosticsUploadResult.TooBig -> TOO_BIG
        is DiagnosticsUploadResult.TooMany -> DiagnosticsOutcome.Failed("You sent diagnostics a few times already. " + waitText(r.retryAfterS))
        is DiagnosticsUploadResult.Secret -> {
            val title = parts.firstOrNull { it.fileName == r.file }?.title ?: r.file ?: "One file"
            DiagnosticsOutcome.Failed("\"$title\" looked like it had a secret in it, so nothing was sent. Switch it off and try again.")
        }
        is DiagnosticsUploadResult.Rejected -> DiagnosticsOutcome.Failed("StreamWizard did not accept it" + (r.error?.let { ": $it" } ?: "."))
        DiagnosticsUploadResult.Failure -> DiagnosticsOutcome.Failed("Could not send. Check your connection and try again.")
    }

    private fun waitText(seconds: Long?): String = when {
        seconds == null -> "Try again later."
        seconds < 90 -> "Try again in a minute."
        seconds < 90 * 60 -> "Try again in ${(seconds + 59) / 60} minutes."
        else -> "Try again in ${(seconds + 3599) / 3600} hours."
    }

    private companion object {
        val TOO_BIG = DiagnosticsOutcome.Failed("Too big to send. Switch off older app logs or big files and try again.")
    }
}

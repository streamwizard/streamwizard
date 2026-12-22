package com.streamwizard.irl.ui

import android.os.Build
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.composable
import com.streamwizard.irl.AppContainer
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.diagnostics.DiagnosticsApp
import com.streamwizard.irl.diagnostics.DiagnosticsBigFiles
import com.streamwizard.irl.diagnostics.DiagnosticsParts
import com.streamwizard.irl.diagnostics.DiagnosticsSendViewModel
import com.streamwizard.irl.ui.screens.settings.DiagnosticsSendScreen
import java.io.File

/** The confirm screen of "Send diagnostics to StreamWizard" (SWIRL-497); its view model lives as long as this back stack entry. */
internal fun NavGraphBuilder.diagnosticsScreen(container: AppContainer, nav: NavHostController) {
    composable(Routes.SEND_DIAGNOSTICS) {
        val appContext = LocalContext.current.applicationContext
        val vm: DiagnosticsSendViewModel = viewModel(
            factory = viewModelFactory {
                initializer {
                    val parts = DiagnosticsParts(appContext, { container.eventLog.lines.value })
                    DiagnosticsSendViewModel(
                        loadParts = { parts.load(bigFiles = DiagnosticsBigFiles.on) },
                        app = DiagnosticsApp(
                            appVersion = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) ${BuildConfig.BUILD_TYPE}",
                            device = "${Build.MANUFACTURER} ${Build.MODEL}",
                            android = "${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})",
                        ),
                        upload = { container.diagnosticsApi.upload(it.metaJson, it.files) },
                        tmpDir = File(appContext.cacheDir, "diagnostics-upload"),
                    )
                }
            },
        )
        val state by vm.state.collectAsState()
        DiagnosticsSendScreen(
            state = state,
            onToggle = vm::toggle,
            onNote = vm::setNote,
            onSend = vm::send,
            onPreview = vm::preview,
            onBack = { nav.popBackStack() },
        )
    }
}

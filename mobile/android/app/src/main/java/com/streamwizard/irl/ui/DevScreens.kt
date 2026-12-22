package com.streamwizard.irl.ui

import android.content.Context
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.core.content.edit
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.composable
import com.streamwizard.irl.AppContainer
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.audio.SharedPreferencesMicDelaySettings
import com.streamwizard.irl.media.audio.activeMicFlow
import com.streamwizard.irl.net.FrameTimingTrace
import com.streamwizard.irl.settings.autoGrowMaxMs
import com.streamwizard.irl.stream.AppLog
import com.streamwizard.irl.stream.LocationLog
import com.streamwizard.irl.stream.PhoneRecording
import com.streamwizard.irl.ui.screens.CameraTestScreen
import com.streamwizard.irl.ui.screens.CameraTestViewModel
import com.streamwizard.irl.ui.screens.SessionDebugScreen
import com.streamwizard.irl.ui.screens.SessionDebugViewModel
import com.streamwizard.irl.ui.screens.StreamTestScreen
import com.streamwizard.irl.ui.screens.StreamTestViewModel
import com.streamwizard.irl.ui.screens.live.DevIngestOverride

/**
 * The test and debug screens (Session debug, Camera test, Stream test) and Settings > Developer
 * (SWIRL-292). Debug builds always have them. A release build shows them only after the user taps
 * "App version" [TAPS] times; the switch is saved until turned off or Reset settings. The parts that
 * send a stream elsewhere or write trace files (ingest overrides, frame trace, location log, phone
 * recording, app log, software encoder) stay behind `BuildConfig.DEBUG` in the screens themselves.
 */
object DevScreens {
    const val FILE = "dev_screens"
    const val TAPS = 7
    private const val KEY_ON = "on"

    fun isOn(context: Context): Boolean =
        BuildConfig.DEBUG || context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getBoolean(KEY_ON, false)

    fun set(context: Context, on: Boolean) =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit { putBoolean(KEY_ON, on) }
}

/** Registers the debug screens; only the Developer group in Settings opens them. */
internal fun NavGraphBuilder.devScreens(container: AppContainer, nav: NavHostController) {
    composable(Routes.SESSION_DEBUG) {
        val vm: SessionDebugViewModel = viewModel(
            factory = viewModelFactory { initializer { SessionDebugViewModel(container.liveSessionApi, container.ingestRegions::loadStreamDelayMs, container.ingestRegions::loadKeyId, container.ingestRegions::autoGrowMaxMs) } },
        )
        val state by vm.state.collectAsState()
        SessionDebugScreen(
            state = state,
            onGetSession = vm::getSession,
            onEndSession = vm::endSession,
            onBack = { nav.popBackStack() },
        )
    }
    composable(Routes.CAMERA_TEST) {
        val appContext = LocalContext.current.applicationContext
        val vm: CameraTestViewModel = viewModel(
            factory = viewModelFactory { initializer { CameraTestViewModel(appContext) } },
        )
        val state by vm.state.collectAsState()
        val cameraState by vm.camera.state.collectAsState()
        val pipState by vm.pip.state.collectAsState()
        CameraTestScreen(
            state = state,
            showSoftwareOverride = BuildConfig.DEBUG,
            onPermissionResult = vm::onPermissionResult,
            onForegroundChanged = vm::onForegroundChanged,
            onPreviewSurface = vm::onPreviewSurface,
            onBitrate = vm::setBitrate,
            onKeyframe = vm::requestKeyframe,
            onStartRecording = vm::startRecording,
            onStopRecording = vm::stopRecording,
            onAllowSoftware = vm::setAllowSoftware,
            onBack = { nav.popBackStack() },
            cameraState = cameraState,
            camera = vm.camera,
            mixedPreview = pipState.mixedPreview,
        )
    }
    composable(Routes.STREAM_TEST) {
        val appContext = LocalContext.current.applicationContext
        val vm: StreamTestViewModel = viewModel(
            factory = viewModelFactory {
                initializer {
                    StreamTestViewModel(
                        container.streamController,
                        container.authRepository.tokenHealth,
                        allowIngestOverride = BuildConfig.DEBUG,
                        frameTraceSwitch = { on -> if (BuildConfig.DEBUG) FrameTimingTrace.set(appContext, on) else null },
                        initialFrameTraceDir = FrameTimingTrace.currentDir,
                        locationLogSwitch = { on -> if (BuildConfig.DEBUG) LocationLog.set(appContext, on) else null },
                        initialLocationLogDir = LocationLog.currentDir,
                        phoneRecordingSwitch = { on -> if (BuildConfig.DEBUG) PhoneRecording.set(appContext, on) else null },
                        initialPhoneRecordingDir = PhoneRecording.currentDir,
                        phoneRecordingNote = PhoneRecording.note,
                        appLogSwitch = { on -> if (BuildConfig.DEBUG) AppLog.set(appContext, on) else null },
                        initialAppLogDir = AppLog.currentDir,
                        initialIngestOverride = if (BuildConfig.DEBUG) DevIngestOverride(appContext).text() else "",
                        initialCellularOverride = if (BuildConfig.DEBUG) DevIngestOverride(appContext).cellularText() else "",
                        activeMic = activeMicFlow(appContext),
                        micDelays = SharedPreferencesMicDelaySettings(appContext),
                        onStarted = { ingest, cellular ->
                            if (BuildConfig.DEBUG) DevIngestOverride(appContext).save(ingest, cellular)
                        },
                    )
                }
            },
        )
        val state by vm.state.collectAsState()
        val cameraState by container.streamCamera.state.collectAsState()
        val pipState by container.streamPip.state.collectAsState()
        StreamTestScreen(
            state = state,
            debugControls = BuildConfig.DEBUG,
            onPermissionResult = vm::onPermissionResult,
            onPreviewSurface = vm::onPreviewSurface,
            onGetSession = vm::getSession,
            onStart = vm::start,
            onStop = vm::stop,
            onToggleMute = vm::toggleMute,
            onMaxBitrate = vm::setMaxBitrate,
            onIngestOverride = vm::setIngestOverride,
            onCellularOverride = vm::setCellularOverride,
            onAllowSoftware = vm::setAllowSoftware,
            onBack = { nav.popBackStack() },
            cameraState = cameraState,
            camera = container.streamCamera,
            mixedPreview = pipState.mixedPreview,
            onFrameTrace = vm::setFrameTrace,
            onLocationLog = vm::setLocationLog,
            onPhoneRecording = vm::setPhoneRecording,
            onAppLog = vm::setAppLog,
            onMicDelayText = vm::setMicDelayText,
            onSaveMicDelay = vm::saveMicDelay,
            onManualLinkShares = vm::setManualLinkShares,
            onLinkShare = vm::setLinkShare,
            onLinkSharesDone = vm::applyLinkShares,
            onLinkLimit = vm::setLinkLimit,
            onLinkLimitsDone = vm::applyLinkLimits,
            onKeepLinkLimit = vm::setKeepLinkLimit,
        )
    }
}

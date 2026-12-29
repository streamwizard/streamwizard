package com.streamwizard.irl

import android.content.Context
import android.os.SystemClock
import android.util.Log
import com.streamwizard.irl.auth.AccountLeft
import com.streamwizard.irl.auth.AuthRepository
import com.streamwizard.irl.auth.AuthState
import com.streamwizard.irl.auth.SignInLink
import com.streamwizard.irl.auth.TokenWatchdog
import com.streamwizard.irl.auth.storage.EncryptedStore
import com.streamwizard.irl.auth.storage.KeystoreSessionCipher
import com.streamwizard.irl.auth.storage.SecureCodeVerifierCache
import com.streamwizard.irl.auth.storage.SecureSessionManager
import com.streamwizard.irl.auth.storage.SharedPreferencesBlobStore
import coil3.ImageLoader
import com.streamwizard.irl.chat.ChatSocket
import com.streamwizard.irl.chat.WsSubscriber
import com.streamwizard.irl.phone.PhoneActions
import com.streamwizard.irl.phone.PhoneCommands
import com.streamwizard.irl.phone.PhoneMessage
import com.streamwizard.irl.phone.PhoneMessages
import com.streamwizard.irl.phone.PhoneStream
import com.streamwizard.irl.phone.SystemVoice
import com.streamwizard.irl.phone.showPhoneNotice
import com.streamwizard.irl.phone.PhonePhotoCues
import com.streamwizard.irl.phone.PhonePhotoStream
import com.streamwizard.irl.phone.PhotoLinkWatch
import com.streamwizard.irl.phone.PhotoOutbox
import com.streamwizard.irl.phone.StreamPhoto
import com.streamwizard.irl.phone.StreamPhotoApi
import com.streamwizard.irl.stream.setMutedAfterCover
import com.streamwizard.irl.stream.setStreamCover
import com.streamwizard.irl.switcher.AutoSwitcher
import com.streamwizard.irl.switcher.AutoSwitcherApi
import com.streamwizard.irl.workflows.WorkflowButtons
import com.streamwizard.irl.workflows.WorkflowButtonsApi
import com.streamwizard.irl.chat.emoteImageLoader
import com.streamwizard.irl.chat.chatSocketUrl
import com.streamwizard.irl.chat.okHttpChatConnector
import com.streamwizard.irl.config.AppConfig
import com.streamwizard.irl.media.CameraEncodePipeline
import com.streamwizard.irl.media.setStreamOverlay
import com.streamwizard.irl.media.setStreamCover
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.ui.screens.live.CloudObsControl
import com.streamwizard.irl.ui.screens.live.CloudObsLink
import com.streamwizard.irl.ui.screens.live.CloudObsScenes
import com.streamwizard.irl.ui.screens.live.PRIVACY_FEED_MARGIN_MS
import com.streamwizard.irl.ui.screens.live.PrivacyScene
import com.streamwizard.irl.ui.theme.coverCardStyle
import com.streamwizard.irl.R
import com.streamwizard.irl.media.tellStreamOverlay
import com.streamwizard.irl.media.audio.OverlayStreamMix
import com.streamwizard.irl.media.audio.SharedPreferencesMicProcessingStore
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraManagerAvailability
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.SharedPreferencesPipSettings
import com.streamwizard.irl.net.AndroidAvailableNetworks
import com.streamwizard.irl.media.audio.SharedPreferencesMicChoiceSettings
import com.streamwizard.irl.net.AndroidNetworkMonitor
import com.streamwizard.irl.net.AndroidNetworkSource
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkManager
import com.streamwizard.irl.power.PipePowerSwitches
import com.streamwizard.irl.net.ApiOrigin
import com.streamwizard.irl.net.AccountApi
import com.streamwizard.irl.net.DiagnosticsApi
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.diagnostics.DiagnosticsRecorder
import com.streamwizard.irl.diagnostics.DiagnosticsSettings
import com.streamwizard.irl.net.LiveSessionApi
import com.streamwizard.irl.net.CloudObsSessionApi
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.obs.ObsSocket
import com.streamwizard.irl.obs.listSceneItems
import com.streamwizard.irl.obs.listScenes
import com.streamwizard.irl.obs.okHttpObsConnector
import com.streamwizard.irl.obs.setSceneItemEnabled
import com.streamwizard.irl.obs.switchScene
import com.streamwizard.irl.net.SupabaseUserApi
import com.streamwizard.irl.overlay.OverlayLayouts
import com.streamwizard.irl.overlay.OverlayPrefs
import com.streamwizard.irl.overlay.OverlayReloads
import com.streamwizard.irl.overlay.OverlayScenes
import com.streamwizard.irl.overlay.StreamOverlayOwner
import com.streamwizard.irl.overlay.forgetOverlays
import com.streamwizard.irl.overlay.signedOutNow
import com.streamwizard.irl.net.createAuthenticatedHttpClient
import com.streamwizard.irl.net.hasUsableNetwork
import com.streamwizard.irl.net.relay.RelayClient
import com.streamwizard.irl.net.relay.RelayFinder
import com.streamwizard.irl.net.relay.RelayNetworkSource
import com.streamwizard.irl.settings.IngestRegionStore
import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.settings.keyStatus
import com.streamwizard.irl.settings.ChatSettingsPrefs
import com.streamwizard.irl.settings.LiveViewPrefs
import com.streamwizard.irl.settings.PrivacyScenePrefs
import com.streamwizard.irl.settings.SharedPreferencesAudioBitrate
import com.streamwizard.irl.settings.SharedPreferencesIngestRegions
import com.streamwizard.irl.settings.SharedPreferencesRecordingSettings
import com.streamwizard.irl.settings.SharedPreferencesStreamSettings
import com.streamwizard.irl.stream.EventLog
import com.streamwizard.irl.stream.OwnerThread
import com.streamwizard.irl.stream.PhoneStreamRecorder
import com.streamwizard.irl.stream.PowerGuard
import com.streamwizard.irl.stream.PrivacyStore
import com.streamwizard.irl.stream.SharedPreferencesPrivacyStore
import com.streamwizard.irl.stream.StreamSnapshots
import com.streamwizard.irl.stream.StreamEventObserver
import com.streamwizard.irl.stream.StreamController
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.stream.StreamingService
import com.streamwizard.irl.stream.privacySceneChanged
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.auth.ExternalAuthAction
import io.github.jan.supabase.auth.FlowType
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.logging.LogLevel
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import java.io.File
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.withContext

/** Manual DI: app-wide singletons, created once in [SwirlApplication]. */
class AppContainer(context: Context) {

    val config: AppConfig = AppConfig.fromBuildConfig()

    private val appContext = context.applicationContext

    /** App-wide scope for work that must outlive a screen. */
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private val secureStore = EncryptedStore(
        cipher = KeystoreSessionCipher(),
        store = SharedPreferencesBlobStore(context),
        onUnreadable = { slot, cause ->
            Log.w(TAG, "Stored '$slot' could not be decrypted and was wiped (${cause.javaClass.simpleName})")
        },
    )

    val supabase: SupabaseClient = createSupabaseClient(
        supabaseUrl = config.supabaseUrl,
        supabaseKey = config.supabasePublishableKey,
    ) {
        // supabase-kt logs whole sessions (raw tokens) at DEBUG; keep it at WARNING or above.
        defaultLogLevel = LogLevel.WARNING
        httpEngine = OkHttp.create()
        install(Auth) {
            flowType = FlowType.PKCE
            alwaysAutoRefresh = true
            autoLoadFromStorage = true
            autoSaveToStorage = true
            // The stream runs in the background under a foreground service and its API calls need the
            // session. With the default lifecycle callbacks, supabase-kt stops auto-refresh and resets the
            // status to Initializing on every app ON_STOP, so a request with the screen off had no token.
            // Off: the session is loaded from storage once at init and auto-refresh keeps running in the
            // background; an expired token is still handled by BearerAuth's refresh-on-401 retry.
            enableLifecycleCallbacks = false
            sessionManager = SecureSessionManager(secureStore)
            codeVerifierCache = SecureCodeVerifierCache(secureStore)
            defaultExternalAuthAction = ExternalAuthAction.CustomTabs()
        }
    }

    val authRepository = AuthRepository(
        supabase,
        appScope,
        SignInLink(config.signInHost),
        isOnline = { hasUsableNetwork(appContext) },
    )

    /**
     * Wall-clock token watchdog (SWIRL-94); [StreamingService] runs it while it is in the
     * foreground. Checks every 60 s and refreshes when the token has less than 5 minutes
     * (at most 10 % of its lifetime) left.
     */
    val tokenWatchdog = TokenWatchdog(
        scope = appScope,
        check = { authRepository.checkTokenFreshness() },
        onError = { e -> Log.w(TAG, "Token watchdog round failed (${e.javaClass.simpleName})") },
    )

    /** Authenticated client for app API calls; Trusted origins: Supabase and the StreamWizard rest-api. */
    val apiClient: HttpClient = createAuthenticatedHttpClient(
        engine = OkHttp.create(),
        tokenProvider = authRepository,
        origins = listOf(
            ApiOrigin(config.supabaseUrl, apiKey = config.supabasePublishableKey),
            ApiOrigin(config.restApiUrl),
        ),
    )

    val supabaseUserApi = SupabaseUserApi(apiClient, config.supabaseUrl)

    /** The user's StreamWizard overlay scenes (SWIRL-62). */
    val overlayScenes = OverlayScenes(apiClient, config.supabaseUrl)

    /** Sends nothing without an access token (a 401 counts towards the rest-api's IP block). */
    val liveSessionApi = LiveSessionApi(apiClient, config.restApiUrl, hasAccessToken = { authRepository.accessToken() != null })

    /** Web-setup check and account delete (SWIRL-429). */
    val accountApi = AccountApi(apiClient, config.restApiUrl, hasAccessToken = { authRepository.accessToken() != null })

    private val workflowButtonsApi = WorkflowButtonsApi(apiClient, config.restApiUrl, hasAccessToken = { authRepository.accessToken() != null })

    /** The workflow buttons for one live screen. */
    fun workflowButtons() = WorkflowButtons(workflowButtonsApi, appScope + Dispatchers.Main)

    /** The Cloud OBS state and start for Home and the live view (SWIRL-415): one, so a start shows on both. */
    val cloudObs = CloudObsControl(liveSessionApi::cloudObs, liveSessionApi::startCloudObs, appScope + Dispatchers.Main)

    /** Cloud OBS socket tickets from the rest-api (SWIRL-431, §7.1): no OBS password or node token on the phone. */
    private val cloudObsSession = CloudObsSessionApi(apiClient, config.restApiUrl, hasAccessToken = { authRepository.accessToken() != null })
    val cloudObsScenes = CloudObsScenes(
        { obsSocket.listScenes() },
        { uuid ->
            diagnosticsRecorder.obs("scene switch request")
            obsSocket.switchScene(uuid).also { r -> diagnosticsRecorder.obs("scene switch answer: ${if (r is ObsCommandResult.Ok) "ok" else "failed (${(r as ObsCommandResult.Failed).error})"}") }
        },
        { obsSocket.listSceneItems(it) },
        { scene, item, enabled -> obsSocket.setSceneItemEnabled(scene, item, enabled) },
        appScope + Dispatchers.Main,
        onTap = { uuid, name, switched -> autoSwitcher.holdTapped(uuid, name, switched) },
    )

    /** The auto switcher's place, frozen time, status and holds (SWIRL-491). */
    val autoSwitcher: AutoSwitcher by lazy {
        val api = AutoSwitcherApi(apiClient, config.restApiUrl, hasAccessToken = { authRepository.accessToken() != null })
        AutoSwitcher(api, appScope + Dispatchers.Main.immediate, { subscriber }, { cloudObsScenes.say(it) })
    }

    /** The ingest server choice (SWIRL-313); shared by the stream and the settings screen. */
    val ingestRegions: IngestRegionStore by lazy { SharedPreferencesIngestRegions(appContext) }

    /** Overlay sound into the stream audio (SWIRL-363): the overlay pages push, the stream's mic encoder mixes. */
    val overlayStreamMix = OverlayStreamMix()

    /**
     * The process's one stream (SWIRL-98): outlives its screen, kept in the foreground by
     * [StreamingService]. Its scope is main-thread confined and lives as long as the process
     * (session end retries included). Created on first use, on the main thread.
     */
    private val streamPipeline: CameraEncodePipeline by lazy {
        CameraEncodePipeline(appContext, overlayMix = overlayStreamMix).also { pipeline ->
            // SWIRL-358: the overlay sent with the stream follows the saved list for as long as this pipeline exists.
            val owner = StreamOverlayOwner(
                appContext,
                setWanted = { size, target -> pipeline.setStreamOverlay(size, target) },
                tell = pipeline::tellStreamOverlay,
                mix = overlayStreamMix,
            )
            streamOverlayOwner = owner
            appScope.launch(Dispatchers.Main) { overlayPrefs.state.collect(owner::onOverlays) }
            // SWIRL-515: the canvas's Refresh; the tick at start is no request.
            appScope.launch(Dispatchers.Main) { OverlayReloads.tick.drop(1).collect { owner.reload() } }
            // SWIRL-379: the cover cards in the theme's colours, titles from strings.xml.
            pipeline.video.coverCard = coverCardStyle(
                mapOf(StreamCover.Privacy to appContext.getString(R.string.cover_privacy), StreamCover.StartingSoon to appContext.getString(R.string.cover_starting_soon)),
                appContext.getString(R.string.app_name),
            )
        }
    }

    /** The stream overlay's owner, once [streamPipeline] exists (sign-out stops its page first). */
    @Volatile private var streamOverlayOwner: StreamOverlayOwner? = null

    /** Camera choice of the stream's pipeline (SWIRL-107): lens, flip, mirror, start camera. */
    val streamCamera: CameraControl get() = streamPipeline.cameraControl

    /** Picture-in-picture of the stream's pipeline (SWIRL-347). */
    val streamPip: PipControl get() = streamPipeline.pip

    /** Passive watch of Wi-Fi and cellular for the live view before going live (SWIRL-318). */
    val availableNetworks by lazy { AndroidAvailableNetworks(appContext) }

    /** The camera phone's relay link (SWIRL-72): its control client and the Wi-Fi Direct side. */
    val relayClient = RelayClient()
    val relayFinder by lazy { RelayFinder(appContext, relayClient) }

    private val streamControllerLazy = lazy {
        val settings = SharedPreferencesStreamSettings(appContext)
        StreamController(
            pipeline = streamPipeline,
            api = liveSessionApi,
            foreground = StreamingService.Starter(appContext),
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
            network = AndroidNetworkMonitor(appContext),
            links = LinkManager(RelayNetworkSource(AndroidNetworkSource(appContext), relayClient), initialLimits = settings.loadLinkLimits() ?: LinkLimits(),
                cellularOnDemand = { PipePowerSwitches.read(appContext).cellularOnDemand }),
            tokenHealth = authRepository.tokenHealth,
            settings = settings,
            regions = ingestRegions,
            cameraAvailability = CameraManagerAvailability(appContext),
            // Not once heat or memory protection stopped the recording this stream (SWIRL-124).
            onPipelineStarted = { maxVideoBps -> if (powerGuard?.allowsRecording != false) phoneRecorder.onPipelineStarted(maxVideoBps) },
            onLiveEnded = { phoneRecorder.stop() },
            audioBitrate = SharedPreferencesAudioBitrate(appContext),
            micChoices = SharedPreferencesMicChoiceSettings(appContext),
            micProcessingStore = SharedPreferencesMicProcessingStore(appContext),
            privacyStore = privacyStore,
            privacyScene = { privacyScenePrefs.state.value?.uuid },
            mainThread = OwnerThread.main(),
        ).also {
            // SWIRL-441: privacy on from before a restart is in the cover before anything can start the camera, not left to the collector below.
            streamPipeline.setStreamCover(it.state.value.cover)
            StreamEventObserver(appContext, eventLog).watch(it.state, appScope)
            // The privacy scene setting also goes to the ingest while privacy is on.
            appScope.launch(Dispatchers.Main.immediate) { privacyScenePrefs.state.collect { _ -> it.privacySceneChanged() } }
            // SWIRL-379: the stream's cover card follows the controller's state, before live too.
            appScope.launch(Dispatchers.Main.immediate) { it.state.map { s -> s.cover }.distinctUntilChanged().collect(streamPipeline::setStreamCover) }
            // SWIRL-51: the privacy cover also holds Cloud OBS on the privacy scene, with the screen locked too.
            PrivacyScene(
                cloudObsScenes, it.state.map { s -> s.cover }, privacyScenePrefs.state, flow { emitAll(obsSocket.connected) }, appScope + Dispatchers.Main.immediate,
                // The ingest's current delay (auto-grow, SWIRL-391), the session's start delay until it sent one.
                feedDelayMs = { it.state.value.takeIf { s -> s.isLive }?.let { s -> s.session?.let { ss -> (s.liveDelayMs ?: ss.latencyMs) + PRIVACY_FEED_MARGIN_MS } } ?: 0L },
                store = privacyStore,
            )
            powerGuard = PowerGuard(
                appContext, it, phoneRecorder::stop,
                pipHeat = streamPipeline.pip::onHeat,
                eventLog = eventLog::add,
            ).apply { watch() }
        }
    }
    val streamController: StreamController by streamControllerLazy

    /** Low battery, low memory and heat protection of the stream (SWIRL-124); set with [streamController]. */
    private var powerGuard: PowerGuard? = null

    /** The account's ingest keys against the key picked in Settings (SWIRL-400). */
    suspend fun ingestKeyStatus(): KeyStatus = keyStatus(liveSessionApi.keys(), ingestRegions.loadKeyId())

    /** Framing guides and touch lock (SWIRL-121), shared by the live and settings screens. */
    val liveViewPrefs: LiveViewPrefs by lazy { LiveViewPrefs.sharedPreferences(appContext) }

    /** What the built-in chat shows (SWIRL-433), shared by the live chat and the chat settings screen. */
    val chatSettingsPrefs: ChatSettingsPrefs by lazy { ChatSettingsPrefs.sharedPreferences(appContext) }

    /** Privacy on and the scene from before it, across a restart (SWIRL-441); not cleared by Reset settings. */
    private val privacyStore: PrivacyStore by lazy { SharedPreferencesPrivacyStore(appContext) }

    /** The Cloud OBS scene the privacy button switches to (SWIRL-51), shared by the settings and the hold. */
    val privacyScenePrefs: PrivacyScenePrefs by lazy { PrivacyScenePrefs.sharedPreferences(appContext) }

    /** Web overlays over the live view (SWIRL-62), shared by the live and settings screens. */
    val overlayPrefs: OverlayPrefs by lazy { OverlayPrefs.sharedPreferences(appContext) }

    /** Saved overlay layouts (SWIRL-65), in the same file. */
    val overlayLayouts: OverlayLayouts by lazy {
        // SWIRL-514: each layout keeps its own PiP look; the stream's PiP settings hold the active one's.
        OverlayLayouts.sharedPreferences(appContext, overlayPrefs, pipNow = { SharedPreferencesPipSettings(appContext).load().look }, pipApply = { streamPip.setLook(it) })
    }

    /** One HTTP client for the sockets and the emote images (SWIRL-364): one connection pool. */
    private val httpClient by lazy { OkHttpClient() }

    /** For the sockets: a ping every 10 s, so a socket that died in a network switch is noticed within 20 s. */
    private val socketClient by lazy { httpClient.newBuilder().pingInterval(10, TimeUnit.SECONDS).build() }

    /** Chat emote images (SWIRL-364); Coil's singleton, installed by [SwirlApplication]. */
    val imageLoader: ImageLoader by lazy { emoteImageLoader(appContext, httpClient, BuildConfig.DEBUG) }

    /** The socket straight to Cloud OBS (SWIRL-431); created on first use, on the main thread; only [cloudObsLink] opens and closes it. */
    private val obsSocket: ObsSocket by lazy {
        val main = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        ObsSocket(cloudObsSession::sessionUrl, AndroidNetworkMonitor(appContext), okHttpObsConnector(socketClient), main, BuildConfig.DEBUG) {
            Log.i("SwirlObs", it)
            diagnosticsRecorder.obs(it)
        }
    }

    /**
     * Keeps [obsSocket] open while the live view shows or the stream runs, and Cloud OBS runs; asks
     * the Cloud OBS state while streaming without the live view (SWIRL-50). Closes it on sign-out.
     */
    val cloudObsLink by lazy {
        CloudObsLink(
            { obsSocket },
            cloudObsScenes,
            cloudObs.view.map { it.state == CloudObsState.RUNNING },
            authRepository.authState.map { it is AuthState.SignedIn },
            cloudObs::poll,
            CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
        ).also { link ->
            // What workflows ask this phone comes in for as long as this link is in use.
            PhoneCommands({ subscriber }, link.inUse, streamPhoto, { phoneActions.run(it) }, CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate))
        }
    }

    private val phoneCues by lazy { PhonePhotoCues(appContext, CoroutineScope(SupervisorJob())) }

    /** What workflows tell the streamer, over the live view or as a notification. */
    private val phoneMessagesLazy = lazy { PhoneMessages(CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate), appContext::showPhoneNotice) }
    val phoneMessages: PhoneMessages by phoneMessagesLazy

    private val phoneVoiceLazy = lazy {
        SystemVoice(appContext) { phoneMessages.show(PhoneMessage("Your phone couldn't read a text out loud. Look for \"Text-to-speech\" in your phone's settings.", 8)) }
    }

    /** What workflows change on this phone; first used on the main thread, by a command. */
    private val phoneActions: PhoneActions by lazy {
        val stream = object : PhoneStream {
            override val state = streamController.state
            override fun setMicMuted(muted: Boolean) = streamController.setMicMuted(muted)
            override fun setMutedAfterCover(muted: Boolean) = streamController.setMutedAfterCover(muted)
            override fun setCover(cover: StreamCover) = streamController.setStreamCover(cover)
        }
        PhoneActions(stream, streamCamera, streamPip, phoneMessages, phoneCues, phoneVoiceLazy.value, CoroutineScope(SupervisorJob() + Dispatchers.Main))
    }

    private val streamPhotoApi by lazy { StreamPhotoApi(apiClient, config.restApiUrl, hasAccessToken = { authRepository.accessToken() != null }) }
    private val photoLink by lazy { PhotoLinkWatch({ if (streamControllerLazy.isInitialized()) streamController.state.value else StreamState() }, SystemClock::elapsedRealtime) }

    /** Made at the start of the app: photos that couldn't be sent before go then. */
    val photoOutbox: PhotoOutbox by lazy {
        PhotoOutbox(appContext.filesDir.resolve("photos-to-send"), photoLink::now, streamPhotoApi::piece, System::currentTimeMillis, appScope + Dispatchers.IO)
    }

    /** Photos of the stream for workflows, and the countdown before one. */
    val streamPhoto: StreamPhoto by lazy {
        val stream = PhonePhotoStream(appContext, streamPipeline, { streamController.state.value }, photoLink, { snapshots }, photoOutbox, streamPhotoApi::problem)
        StreamPhoto(stream, phoneCues, streamPhotoApi::problem)
    }

    private val subscriberLazy = lazy {
        if (chatSocketUrl(BuildConfig.WS_URL, BuildConfig.DEBUG) == null) {
            Log.w(TAG, "BuildConfig.WS_URL refused (wss:// only; debug: also ws://localhost): no chat")
            return@lazy null
        }
        val main = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        WsSubscriber({ run -> main.launch(Dispatchers.Main) { run() } }) { channels, feed ->
            chatSocketUrl(BuildConfig.WS_URL, BuildConfig.DEBUG, channels)?.let {
                ChatSocket(it, authRepository, AndroidNetworkMonitor(appContext), okHttpChatConnector(socketClient), main, feed)
            }
        }.also { subscriber ->
            // Switched off: the chat channels and lines go, so they do not come back hours later.
            main.launch { subscriber.clearWhenOff(liveViewPrefs.state.map { s -> s.chat }) }
        }
    }

    /**
     * The app's ws-server socket (SWIRL-64 chat); null when
     * [BuildConfig.WS_URL] is refused. Created on first use, on the main thread; opens nothing by itself.
     */
    val subscriber: WsSubscriber? by subscriberLazy

    init {
        // Clears a slot older builds used (SWIRL-400).
        appScope.launch { runCatching { secureStore.delete(LEGACY_STREAM_KEY_SLOT) } }
        // Every sign-out (button, revoked or expired token), not a session that only could not be read now
        // ([AccountLeft]): the next account does not send this account's key id.
        appScope.launch {
            var previous: AuthState? = null
            val account = AccountLeft()
            authRepository.authState.collect {
                val left = account.update(it, sessionStored = secureStore.has(SecureSessionManager.SLOT))
                if (left) ingestRegions.saveKeyId(null)
                // Overlay URLs are credentials of this account (SWIRL-62); WebView data goes on the main thread.
                if (left && (it is AuthState.SignedIn || signedOutNow(previous, it, overlayPrefs.state.value.isNotEmpty()))) {
                    // The stream page goes first; no pipeline or WebView engine is made for it.
                    withContext(Dispatchers.Main) { forgetOverlays(overlayPrefs, stopStreamPage = { streamOverlayOwner?.onOverlays(emptyList()) }, resetLayouts = overlayLayouts::reset) }
                }
                // The chat lines (SWIRL-64) and Cloud OBS scenes (SWIRL-419) are this account's too.
                if (it == AuthState.SignedOut) {
                    withContext(Dispatchers.Main) {
                        if (subscriberLazy.isInitialized()) subscriber?.stopAndClear()
                        cloudObsScenes.clear()
                        autoSwitcher.clear()
                        if (phoneMessagesLazy.isInitialized()) phoneMessages.clear()
                        if (phoneVoiceLazy.isInitialized()) phoneVoiceLazy.value.stop()
                    }
                }
                previous = it
            }
        }
    }

    /** In-app event log (SWIRL-126), fed from the stream state; saved in filesDir. */
    val eventLog: EventLog by lazy { EventLog(File(appContext.filesDir, EventLog.FILE_NAME)) }

    /** "Record diagnostics" (SWIRL-497): off by default. */
    val diagnosticsSettings: DiagnosticsSettings by lazy { DiagnosticsSettings.of(appContext) }

    /** App logs, cell lines, crash traces and OBS lines while "Record diagnostics" is on (SWIRL-497). */
    val diagnosticsRecorder: DiagnosticsRecorder by lazy {
        DiagnosticsRecorder(appContext, diagnosticsSettings, eventLog::add, CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate))
    }

    /** `POST /api/live/diagnostics` (SWIRL-497); only the confirm screen's Send calls it. */
    val diagnosticsApi = DiagnosticsApi(apiClient, config.restApiUrl, hasAccessToken = { authRepository.accessToken() != null })

    init {
        // Installs the crash handler at app start when "Record diagnostics" is on (declared above: lazies are set by now).
        diagnosticsRecorder
    }

    /** Phone recording of the stream: the streamer's setting (SWIRL-122) or the debug switch (SWIRL-199). */
    val phoneRecorder: PhoneStreamRecorder by lazy {
        val settings = SharedPreferencesRecordingSettings(appContext)
        PhoneStreamRecorder(appContext, streamPipeline::startStreamRecording, streamPipeline::stopStreamRecording, userEnabled = { settings.recordOnPhone }, events = eventLog::add)
    }

    /** Still pictures of the stream into the gallery (SWIRL-122). */
    val snapshots: StreamSnapshots by lazy { StreamSnapshots(appContext, streamPipeline) }

    private companion object {
        const val TAG = "AppContainer"

        /** Where builds before SWIRL-400 kept the raw stream key (encrypted). */
        const val LEGACY_STREAM_KEY_SLOT = "last_stream_key"
    }
}

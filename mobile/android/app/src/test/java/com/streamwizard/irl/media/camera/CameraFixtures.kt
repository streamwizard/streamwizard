package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.SensorTimestampSource

/** Camera shapes for the lens and switch tests (SWIRL-107). */
object CameraFixtures {
    val FULL_HD = VideoSize(1920, 1080)
    val HD = VideoSize(1280, 720)
    private val VIDEO_SIZES = listOf(VideoSize(3840, 2160), FULL_HD, HD, VideoSize(640, 480))
    private val FPS = listOf(FpsRange(15, 30), FpsRange(30, 30), FpsRange(24, 60))

    fun caps(
        id: String,
        facing: Facing,
        sizes: List<VideoSize> = VIDEO_SIZES,
        fps: List<FpsRange> = FPS,
        zoom: ZoomRange? = null,
        stabilization: Boolean = true,
        maxCropZoom: Float = 1f,
    ) = CameraCapabilities(
        maxDigitalZoom = maxCropZoom,
        activeArrayWidth = 4000,
        activeArrayHeight = 3000,
        cameraId = id,
        outputSizes = sizes,
        fpsRanges = fps,
        videoStabilizationModes = if (stabilization) setOf(0, VIDEO_STABILIZATION_ON) else setOf(0),
        afModes = setOf(0, AF_CONTINUOUS_VIDEO),
        timestampSource = SensorTimestampSource.REALTIME,
        sensorOrientation = if (facing == Facing.FRONT) 270 else 90,
        facing = facing,
        zoomRatioRange = zoom,
        focusSupport = if (facing == Facing.FRONT) FRONT_FOCUS else BACK_FOCUS,
    )

    /** S24-like (assumed): EV -2..+2 in 1/6 steps, AE lock; the front camera has fixed focus (no manual focus, SWIRL-436). */
    val BACK_FOCUS = FocusExposureSupport(1, 1, -12..12, 1f / 6, aeLockAvailable = true, afAuto = true, manualFocus = true)
    val FRONT_FOCUS = BACK_FOCUS.copy(maxAfRegions = 0, afAuto = false, manualFocus = false)

    /**
     * A Galaxy S24 Ultra-like shape (assumed, the phone logs its real one): one logical back
     * camera "0" (main ~22 mm equivalent, zoom ratio 0.6–10) over physical ultra-wide "2"
     * (~0.6x), 3x tele "3" and 5x tele "4"; the ultra-wide is also exposed as its own id "2";
     * one front camera "1" (no ultra-wide, zoom ratio 1–8).
     */
    val s24Cameras = listOf(
        CameraDescription(
            id = "0", facing = Facing.BACK, focalLengthsMm = listOf(6.3f), sensorWidthMm = 9.8f, sensorHeightMm = 7.4f,
            physicalIds = listOf("2", "3", "4"), caps = caps("0", Facing.BACK, zoom = ZoomRange(0.6f, 10f)),
        ),
        CameraDescription(
            id = "1", facing = Facing.FRONT, focalLengthsMm = listOf(3.4f), sensorWidthMm = 4.8f, sensorHeightMm = 3.6f,
            caps = caps("1", Facing.FRONT, zoom = ZoomRange(1f, 8f), stabilization = false),
        ),
        CameraDescription(
            id = "2", facing = Facing.BACK, focalLengthsMm = listOf(2.2f), sensorWidthMm = 5.6f, sensorHeightMm = 4.2f,
            caps = caps("2", Facing.BACK, zoom = ZoomRange(1f, 8f)),
        ),
    )

    val s24Physical = mapOf(
        "2" to CameraDescription("2", Facing.BACK, focalLengthsMm = listOf(2.2f), sensorWidthMm = 5.6f, sensorHeightMm = 4.2f),
        "3" to CameraDescription("3", Facing.BACK, focalLengthsMm = listOf(6.7f), sensorWidthMm = 3.6f, sensorHeightMm = 2.7f),
        "4" to CameraDescription("4", Facing.BACK, focalLengthsMm = listOf(18f), sensorWidthMm = 5.6f, sensorHeightMm = 4.2f),
    )

    val s24Lenses get() = buildLenses(s24Cameras, s24Physical)

    /**
     * An older phone (API 29 style): every lens its own id, no zoom ratio range; plus a macro
     * (another wide) and a depth camera that must not be offered.
     */
    val separateIdCameras = listOf(
        CameraDescription("0", Facing.BACK, focalLengthsMm = listOf(4.38f), sensorWidthMm = 5.6f, sensorHeightMm = 4.2f, caps = caps("0", Facing.BACK)),
        CameraDescription("1", Facing.FRONT, focalLengthsMm = listOf(3.0f), sensorWidthMm = 4.0f, sensorHeightMm = 3.0f, caps = caps("1", Facing.FRONT)),
        CameraDescription("2", Facing.BACK, focalLengthsMm = listOf(1.8f), sensorWidthMm = 4.6f, sensorHeightMm = 3.4f, caps = caps("2", Facing.BACK)),
        CameraDescription("3", Facing.BACK, focalLengthsMm = listOf(6.0f), sensorWidthMm = 3.6f, sensorHeightMm = 2.7f, caps = caps("3", Facing.BACK)),
        CameraDescription(
            "4", Facing.BACK, focalLengthsMm = listOf(2.3f), sensorWidthMm = 2.9f, sensorHeightMm = 2.2f,
            caps = caps("4", Facing.BACK, sizes = listOf(VideoSize(1600, 1200), HD)),
        ),
        CameraDescription(
            "5", Facing.BACK, backwardCompatible = false, focalLengthsMm = listOf(1.5f), sensorWidthMm = 4.6f, sensorHeightMm = 3.4f,
            caps = caps("5", Facing.BACK),
        ),
    )

    /** One back camera, nothing else reported (a cheap phone). */
    val singleCamera = listOf(CameraDescription("0", Facing.BACK, caps = caps("0", Facing.BACK)))

    /** The emulator: back and front, no focal length or sensor size. */
    val emulatorCameras = listOf(
        CameraDescription("0", Facing.BACK, caps = caps("0", Facing.BACK, sizes = listOf(HD, VideoSize(640, 480)))),
        CameraDescription("1", Facing.FRONT, caps = caps("1", Facing.FRONT, sizes = listOf(HD, VideoSize(640, 480)))),
    )
}

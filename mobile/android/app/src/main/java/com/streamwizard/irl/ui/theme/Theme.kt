package com.streamwizard.irl.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.media.gl.CoverCardStyle
import com.streamwizard.irl.media.gl.StreamCover

// Design tokens from the SWIRL-173 Penpot file (source of truth). Dark.
private val Background = Color(0xFF0A0A0A)
private val Foreground = Color(0xFFFAFAFA)
private val Card = Color(0xFF171717)
private val Primary = Color(0xFFE5E5E5)
private val Secondary = Color(0xFF262626)
private val MutedForeground = Color(0xFFA1A1A1)
private val Destructive = Color(0xFFFF6467)
private val Border = Color.White.copy(alpha = 0.10f)
private val Input = Color.White.copy(alpha = 0.15f)
private val ColorThree = Color(0xFF9E7AFF)
private val Scrim = Background.copy(alpha = 0.62f)
// Darker than Material's scrim: plates stay readable over a sunlit picture (SWIRL-366).
private val PlateScrim = Background.copy(alpha = 0.75f)

// Light (SWIRL-291): the web app's light tokens (globals.css `:root`, branding.md), as sRGB.
// Primary is the dark slate `--sidebar-primary`: the web's `--primary` equals the background,
// so a primary button would disappear.
private val LightBackground = Color(0xFFEEF0F4)
private val LightForeground = Color(0xFF1A2029) // oklch(0.24 0.02 260)
private val LightCard = Color.White
private val LightPrimary = Color(0xFF222935) // oklch(0.28 0.025 260)
private val LightSecondary = Color(0xFFE4E7ED) // --sidebar-accent
private val LightMutedForeground = Color(0xFF505966) // oklch(0.46 0.025 260)
private val LightDestructive = Color(0xFFC10007) // red-700: the web's #E7000B is 4.2:1 on the background
private val LightBorder = Color(0xFFD2D8E1) // oklch(0.88 0.014 260)
private val LightRing = Color(0xFF6B727E) // oklch(0.55 0.02 260)

/** Tokens Material 3 has no slot for. Read them with [SwTheme.colors]. */
@Immutable
data class SwColors(
    /** Wizard purple, the only accent; "LIVE" uses it. */
    val colorThree: Color = ColorThree,
    /** Only when naming Twitch (e.g. "Sign in with Twitch"). */
    val twitchPurple: Color = Color(0xFF9146FF),
    val statusGood: Color = Color(0xFF00D492),
    val statusWarn: Color = Color(0xFFFFB900),
    val statusBad: Color = Destructive,
    /** Plate behind controls that sit on the live picture. */
    val scrim: Color = PlateScrim,
    val onScrim: Color = Foreground,
    val mutedForeground: Color = MutedForeground,
    /** Light cards lift with a soft shadow instead of a background step (branding.md "Elevation"); none in dark. */
    val cardElevation: Dp = 0.dp,
    /** Tint for the white logo on a light background; [Color.Unspecified] (no tint) in dark. */
    val logoTint: Color = Color.Unspecified,
    /** Wizard purple as small text (the settings "Preview" tag): a darker violet on light. */
    val accentText: Color = ColorThree,
)

/** Status colours darker than in dark, so they read as text on the light background (Tailwind 700/800). */
private val LightSwColors = SwColors(
    statusGood = Color(0xFF007A55),
    statusWarn = Color(0xFF973C00),
    statusBad = LightDestructive,
    mutedForeground = LightMutedForeground,
    cardElevation = 2.dp,
    logoTint = LightForeground,
    accentText = Color(0xFF6D28D9), // violet-700
)

private val LocalSwColors = staticCompositionLocalOf { SwColors() }

/** Spacing scale (dp). [space12] is the minimum touch target while live. */
object Spacing {
    val space1 = 4.dp
    val space2 = 8.dp
    val space3 = 12.dp
    val space4 = 16.dp
    val space6 = 24.dp
    val space8 = 32.dp
    val space12 = 48.dp
    val space16 = 64.dp
}

/** Corner radii (dp): md for buttons/inputs, lg for cards, 2xl for dialogs. */
object Radius {
    val sm = 6.dp
    val md = 8.dp
    val lg = 10.dp
    val xl = 14.dp
    val xxl = 18.dp
}

private val SwShapes = Shapes(
    extraSmall = RoundedCornerShape(Radius.sm),
    small = RoundedCornerShape(Radius.sm),
    medium = RoundedCornerShape(Radius.md),
    large = RoundedCornerShape(Radius.lg),
    extraLarge = RoundedCornerShape(Radius.xxl),
)

private val DarkColorScheme = darkColorScheme(
    primary = Primary,
    onPrimary = Card,
    primaryContainer = Secondary,
    onPrimaryContainer = Foreground,
    inversePrimary = Card,
    secondary = Secondary,
    onSecondary = Foreground,
    secondaryContainer = Secondary,
    onSecondaryContainer = Foreground,
    tertiary = ColorThree,
    onTertiary = Background,
    tertiaryContainer = Secondary,
    onTertiaryContainer = ColorThree,
    background = Background,
    onBackground = Foreground,
    surface = Background,
    onSurface = Foreground,
    surfaceVariant = Secondary,
    onSurfaceVariant = MutedForeground,
    surfaceTint = Color.Transparent,
    inverseSurface = Foreground,
    inverseOnSurface = Card,
    error = Destructive,
    onError = Background,
    // No container token in the design: destructive tint over the background.
    errorContainer = Destructive.copy(alpha = 0.18f).compositeOver(Background),
    onErrorContainer = Foreground,
    outline = Color(0xFF737373), // ring: borders of outlined buttons and fields need 3:1
    outlineVariant = Border,
    scrim = Scrim,
    surfaceBright = Secondary,
    surfaceDim = Background,
    surfaceContainerLowest = Background,
    surfaceContainerLow = Card,
    surfaceContainer = Card,
    surfaceContainerHigh = Card,
    surfaceContainerHighest = Card,
)

private val LightColorScheme = lightColorScheme(
    primary = LightPrimary,
    onPrimary = LightCard,
    primaryContainer = LightSecondary,
    onPrimaryContainer = LightForeground,
    inversePrimary = LightBackground,
    secondary = LightSecondary,
    onSecondary = LightForeground,
    secondaryContainer = LightSecondary,
    onSecondaryContainer = LightForeground,
    tertiary = ColorThree,
    onTertiary = Background,
    tertiaryContainer = LightSecondary,
    onTertiaryContainer = Color(0xFF7C5CFF), // the docs' darker wizard purple: readable on light
    background = LightBackground,
    onBackground = LightForeground,
    surface = LightBackground,
    onSurface = LightForeground,
    surfaceVariant = LightSecondary,
    onSurfaceVariant = LightMutedForeground,
    surfaceTint = Color.Transparent,
    inverseSurface = LightForeground,
    inverseOnSurface = LightCard,
    error = LightDestructive,
    onError = LightCard,
    errorContainer = LightDestructive.copy(alpha = 0.12f).compositeOver(LightCard),
    onErrorContainer = LightForeground,
    outline = LightRing,
    outlineVariant = LightBorder,
    scrim = Scrim,
    surfaceBright = LightCard,
    surfaceDim = LightSecondary,
    surfaceContainerLowest = LightCard,
    surfaceContainerLow = LightCard,
    surfaceContainer = LightCard,
    surfaceContainerHigh = LightCard,
    surfaceContainerHighest = LightCard,
)

internal fun swColorScheme(dark: Boolean): ColorScheme = if (dark) DarkColorScheme else LightColorScheme

internal fun swColors(dark: Boolean): SwColors = if (dark) SwColors() else LightSwColors

/** The stream cover cards (SWIRL-379): the dark card and text colours as plain ARGB for the media layer. */
internal fun coverCardStyle(titles: Map<StreamCover, String>, subtitle: String) =
    CoverCardStyle(Card.toArgb(), Foreground.toArgb(), MutedForeground.toArgb(), titles, subtitle)

/**
 * The app theme: dark or light as the system is set (SWIRL-291; the app was dark only before).
 * The live view passes [darkTheme] true: it is always dark (SWIRL-173).
 */
@Composable
fun StreamWizardTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val scheme = swColorScheme(darkTheme)
    CompositionLocalProvider(LocalSwColors provides swColors(darkTheme)) {
        MaterialTheme(colorScheme = scheme, typography = SwTypography, shapes = SwShapes) {
            // Paints the background and sets onBackground as the content colour for every screen.
            Surface(Modifier.fillMaxSize(), color = scheme.background) {
                content()
            }
        }
    }
}

/** Entry point for the tokens outside Material 3. */
object SwTheme {
    val colors: SwColors
        @Composable @ReadOnlyComposable
        get() = LocalSwColors.current
    val type = SwExtraType
}

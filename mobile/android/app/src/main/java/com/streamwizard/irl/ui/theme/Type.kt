package com.streamwizard.irl.ui.theme

import androidx.compose.material3.Typography
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import com.streamwizard.irl.R

@OptIn(ExperimentalTextApi::class)
private fun geist(weight: Int, res: Int = R.font.geist) = Font(
    res,
    weight = FontWeight(weight),
    variationSettings = FontVariation.Settings(FontVariation.weight(weight)),
)

/** Geist, variable font: one instance per weight the scale uses. */
val Geist = FontFamily(geist(400), geist(500), geist(600), geist(700), geist(800))
val GeistMono = FontFamily(geist(400, R.font.geist_mono))

private fun style(
    size: Int,
    line: Int,
    weight: Int,
    tracking: TextUnit = 0.sp,
    family: FontFamily = Geist,
) = TextStyle(
    fontFamily = family,
    fontSize = size.sp,
    lineHeight = line.sp,
    fontWeight = FontWeight(weight),
    letterSpacing = tracking,
)

private val DisplayXl = style(48, 48, 800, (-1.5).sp)
private val DisplayLg = style(36, 40, 700, (-1).sp)
private val Heading = style(24, 32, 600, (-0.5).sp)
private val Title = style(20, 28, 600)
private val BodyLg = style(18, 28, 400)
private val Body = style(16, 24, 400)
private val BodySm = style(14, 20, 400)
private val Label = style(14, 20, 500)
private val Caption = style(12, 16, 500)

/** The scale has fewer steps than Material 3; slots without their own step reuse the nearest. */
val SwTypography = Typography(
    displayLarge = DisplayXl,
    displayMedium = DisplayLg,
    displaySmall = Heading,
    headlineLarge = DisplayLg,
    headlineMedium = Heading,
    headlineSmall = Heading,
    titleLarge = Title,
    titleMedium = Label,
    titleSmall = Label,
    bodyLarge = Body,
    bodyMedium = BodySm,
    bodySmall = Caption,
    labelLarge = Label,
    labelMedium = Caption,
    labelSmall = Caption,
)

/** Styles with no Material 3 slot. Read them with [SwTheme.type]. */
object SwExtraType {
    val bodyLg = BodyLg
    val eyebrow = style(11, 16, 600, 0.33.sp)
    val stat = style(14, 20, 600).copy(fontFeatureSettings = "tnum")
    val code = style(14, 20, 400, family = GeistMono)
}

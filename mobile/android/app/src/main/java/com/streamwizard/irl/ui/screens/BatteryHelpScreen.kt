package com.streamwizard.irl.ui.screens

import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit
import com.streamwizard.irl.R
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.Status
import com.streamwizard.irl.ui.theme.StatusPill
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme

/** A system settings page a battery help step opens. */
enum class SettingsPage { BATTERY_OPTIMISATION, NEVER_SLEEPING, AUTOSTART, APP_INFO }

data class BatteryHelpStep(val title: String, val body: String, val button: String, val page: SettingsPage)

/**
 * The steps that keep the phone from closing the app during a stream (SWIRL-303): battery
 * optimisation off on every phone, then the brand's own limits. No `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`
 * dialog (it needs a permission Google Play limits): the steps open the settings pages instead.
 */
fun batteryHelpSteps(manufacturer: String): List<BatteryHelpStep> {
    val optimisation = BatteryHelpStep(
        "Battery optimisation off",
        "Show all apps. Find StreamWizard Live and turn optimisation off.",
        "Open battery list",
        SettingsPage.BATTERY_OPTIMISATION,
    )
    val brand = when (manufacturer.lowercase()) {
        "samsung" -> listOf(
            BatteryHelpStep(
                "Never sleeping apps",
                "Add StreamWizard Live to Never sleeping apps (Battery, Background usage limits). It must not be in Sleeping apps or Deep sleeping apps.",
                "Open never sleeping apps",
                SettingsPage.NEVER_SLEEPING,
            ),
        )
        "xiaomi", "redmi", "poco" -> listOf(
            BatteryHelpStep("Autostart on", "Turn on Autostart for StreamWizard Live.", "Open Autostart", SettingsPage.AUTOSTART),
            BatteryHelpStep("No battery limits", "Tap Battery saver. Choose No restrictions.", "Open app info", SettingsPage.APP_INFO),
        )
        "oneplus", "oppo", "realme" -> listOf(
            BatteryHelpStep("Background activity on", "Tap Battery usage. Turn on Allow background activity.", "Open app info", SettingsPage.APP_INFO),
        )
        else -> emptyList()
    }
    return listOf(optimisation) + brand
}

/** The page first, then app info, then the settings home: brands hide or move pages. */
internal fun settingsIntents(page: SettingsPage, packageName: String): List<Intent> {
    val appInfo = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))
    val first = when (page) {
        SettingsPage.BATTERY_OPTIMISATION -> listOf(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        // Samsung's documented deeplink (developer.samsung.com/mobile/app-management.html), then the
        // system battery page (on some phones the usage graph, one tap from Background usage limits).
        SettingsPage.NEVER_SLEEPING -> listOf(
            Intent(SAMSUNG_CHECKABLE_LIST).setPackage("com.samsung.android.lool").putExtra("activity_type", SAMSUNG_NEVER_SLEEPING),
            Intent(Intent.ACTION_POWER_USAGE_SUMMARY),
        )
        SettingsPage.AUTOSTART -> listOf(Intent().setComponent(ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")))
        SettingsPage.APP_INFO -> emptyList()
    }
    return first + appInfo + Intent(Settings.ACTION_SETTINGS)
}

private const val SAMSUNG_CHECKABLE_LIST = "com.samsung.android.sm.ACTION_OPEN_CHECKABLE_LISTACTIVITY"

/** `activity_type`: 0 sleeping apps, 1 deep sleeping apps, 2 never sleeping apps. */
private const val SAMSUNG_NEVER_SLEEPING = 2

/** Opens [page], or the first fallback the phone has. */
internal fun openSettings(context: Context, page: SettingsPage) {
    for (intent in settingsIntents(page, context.packageName)) {
        try {
            context.startActivity(intent)
            return
        } catch (e: ActivityNotFoundException) {
            // Next one.
        } catch (e: SecurityException) {
            // A brand page that is not exported on this phone.
        }
    }
}

private const val PREFS = "battery_help"
private const val KEY_SEEN = "seen"

/** Whether the battery help was shown before a first stream (SWIRL-303). */
fun batteryHelpSeen(context: Context): Boolean = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_SEEN, false)

fun markBatteryHelpSeen(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit { putBoolean(KEY_SEEN, true) }

/** Every step is one Android can report, and it is done: the first-run help has nothing to ask (SWIRL-365). */
fun allStepsDone(steps: List<BatteryHelpStep>, optimisationOff: Boolean): Boolean =
    optimisationOff && steps.all { it.page == SettingsPage.BATTERY_OPTIMISATION }

/** [allStepsDone] for this phone, read again on every resume. */
@Composable
fun rememberBatteryHelpDone(): Boolean =
    allStepsDone(batteryHelpSteps(Build.MANUFACTURER), rememberBatteryOptimisationExempt(LocalContext.current))

/**
 * Battery help (SWIRL-303): before the first stream ([firstRun]: "Continue" goes on to the camera)
 * and from Settings ("Done" goes back). The optimisation step shows Done once the phone reports the app exempt.
 */
@Composable
fun BatteryHelpScreen(firstRun: Boolean, onBack: () -> Unit, onContinue: () -> Unit) {
    val context = LocalContext.current
    BatteryHelpContent(
        steps = batteryHelpSteps(Build.MANUFACTURER),
        optimisationOff = rememberBatteryOptimisationExempt(context),
        firstRun = firstRun,
        onOpen = { openSettings(context, it) },
        onBack = onBack,
        onContinue = onContinue,
    )
}

@Composable
internal fun BatteryHelpContent(
    steps: List<BatteryHelpStep>,
    optimisationOff: Boolean,
    firstRun: Boolean,
    onOpen: (SettingsPage) -> Unit,
    onBack: () -> Unit,
    onContinue: () -> Unit,
) {
    if (LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE) {
        // SWIRL-349: side by side; stacked, the button covered all but one line of the steps.
        Row(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = Spacing.space4), horizontalArrangement = Arrangement.spacedBy(Spacing.space6)) {
            Steps(steps, optimisationOff, onOpen, onBack, Modifier.weight(2f).fillMaxHeight())
            Column(Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.Center) {
                ContinueButton(firstRun, onContinue)
            }
        }
    } else {
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = Spacing.space4)) {
            Steps(steps, optimisationOff, onOpen, onBack, Modifier.weight(1f))
            ContinueButton(firstRun, onContinue)
        }
    }
}

@Composable
private fun Steps(
    steps: List<BatteryHelpStep>,
    optimisationOff: Boolean,
    onOpen: (SettingsPage) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier,
) {
    Column(modifier.verticalScroll(rememberScrollState())) {
        IconButton(onClick = onBack, modifier = Modifier.size(Spacing.space12)) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
        }
        Spacer(Modifier.height(Spacing.space2))
        Text("Keep your stream running", fontSize = 30.sp, lineHeight = 36.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(Spacing.space1))
        Text("Your phone can close apps to save battery. Do these steps once.", fontSize = 15.sp, color = SwTheme.colors.mutedForeground)
        steps.forEachIndexed { i, step ->
            Spacer(Modifier.height(Spacing.space6))
            StepCard(i + 1, step, done = step.page == SettingsPage.BATTERY_OPTIMISATION && optimisationOff, onOpen = { onOpen(step.page) })
        }
        Spacer(Modifier.height(Spacing.space6))
    }
}

@Composable
private fun ContinueButton(firstRun: Boolean, onContinue: () -> Unit) {
    Button(
        onClick = onContinue,
        shape = RoundedCornerShape(Radius.lg),
        modifier = Modifier.fillMaxWidth().heightIn(min = Spacing.space16),
    ) {
        Text(if (firstRun) "Continue" else "Done", fontSize = 18.sp, fontWeight = FontWeight.Bold)
    }
    if (firstRun) {
        Text(
            "You find this again in Settings, Account.",
            fontSize = 13.sp,
            color = SwTheme.colors.mutedForeground,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(top = Spacing.space3, bottom = Spacing.space8),
        )
    } else {
        Spacer(Modifier.height(Spacing.space8))
    }
}

@Composable
private fun StepCard(number: Int, step: BatteryHelpStep, done: Boolean, onOpen: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainer,
        shape = RoundedCornerShape(Radius.lg),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(Spacing.space4), verticalArrangement = Arrangement.spacedBy(Spacing.space2)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Step $number", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = SwTheme.colors.mutedForeground)
                if (done) {
                    Spacer(Modifier.width(Spacing.space1))
                    Icon(painterResource(R.drawable.ic_check), contentDescription = null, tint = SwTheme.colors.statusGood, modifier = Modifier.size(14.dp))
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(step.title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                if (done) StatusPill(Status.Good, "Done")
            }
            Text(step.body, fontSize = 15.sp)
            OutlinedButton(onClick = onOpen, modifier = Modifier.heightIn(min = Spacing.space12)) { Text(step.button) }
        }
    }
}

@Preview(widthDp = 412, heightDp = 915)
@Composable
private fun BatteryHelpPreview() = StreamWizardTheme {
    BatteryHelpContent(batteryHelpSteps("samsung"), optimisationOff = true, firstRun = true, onOpen = {}, onBack = {}, onContinue = {})
}

@Preview(device = "spec:width=853dp,height=384dp,orientation=landscape")
@Composable
private fun BatteryHelpLandscapePreview() = StreamWizardTheme {
    BatteryHelpContent(batteryHelpSteps("samsung"), optimisationOff = false, firstRun = true, onOpen = {}, onBack = {}, onContinue = {})
}

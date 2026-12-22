package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.isSpecified
import android.content.res.Configuration
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.R
import com.streamwizard.irl.auth.SignInStatus
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import com.streamwizard.irl.ui.theme.SwTheme
import kotlinx.coroutines.launch

private val ButtonHeight = 56.dp
private val GlowSize = 400.dp

/**
 * Sign in (SWIRL-290, Penpot board "Sign in"). [onTokenSignIn]: debug builds only (the caller
 * passes null in release), a login token (magic-link token hash) field for the rig emulator (SWIRL-299).
 */
@Composable
fun LoginScreen(
    status: SignInStatus,
    onSignIn: suspend () -> Unit,
    onTokenSignIn: (suspend (tokenHash: String) -> Unit)? = null,
) {
    if (LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE) {
        // SWIRL-343: side by side; stacked, the buttons pushed the logo and title off the top.
        Row(Modifier.fillMaxSize().safeDrawingPadding()) {
            Brand(Modifier.weight(1f).fillMaxHeight())
            Box(Modifier.weight(1f).fillMaxHeight(), contentAlignment = Alignment.Center) {
                SignInButtons(
                    status, onSignIn, onTokenSignIn,
                    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(Spacing.space6),
                )
            }
        }
    } else {
        // Scrolls on short screens or big fonts; the spacers centre the brand when there is room.
        BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding()) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight)) {
                Spacer(Modifier.weight(1f))
                Brand(Modifier.fillMaxWidth().padding(vertical = Spacing.space6))
                Spacer(Modifier.weight(1f))
                SignInButtons(
                    status, onSignIn, onTokenSignIn,
                    Modifier.fillMaxWidth().padding(start = Spacing.space6, end = Spacing.space6, bottom = 40.dp),
                )
            }
        }
    }
}

@Composable
private fun Brand(modifier: Modifier) {
    val glow = SwTheme.colors.colorThree.copy(alpha = 0.16f)
    // Drawn, not laid out: the 400dp glow must not make the brand take 400dp of a short screen.
    Box(
        modifier.drawBehind {
            val r = (GlowSize / 2).toPx()
            drawCircle(Brush.radialGradient(listOf(glow, Color.Transparent), center = center, radius = r), radius = r)
        },
        contentAlignment = Alignment.Center,
    ) {
        // Merged: logo, name and tagline are one node (read once, and one box for the layout test).
        Column(
            Modifier.semantics(mergeDescendants = true) {}.padding(horizontal = Spacing.space6),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            BrandLogo()
            Spacer(Modifier.height(Spacing.space4 + Spacing.space1))
            Text("StreamWizard", style = MaterialTheme.typography.displayMedium)
            Spacer(Modifier.height(Spacing.space2))
            Text(
                "Stream IRL to Twitch from your phone.",
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** The StreamWizard logo, also on the loading screen. */
@Composable
internal fun BrandLogo(modifier: Modifier = Modifier) {
    Image(
        painterResource(R.drawable.streamwizard_logo),
        contentDescription = null,
        modifier = modifier.size(96.dp),
        // The logo is a white silhouette: masked with the text colour on a light background (branding.md).
        colorFilter = SwTheme.colors.logoTint.takeIf { it.isSpecified }?.let { ColorFilter.tint(it) },
    )
}

@Composable
private fun SignInButtons(
    status: SignInStatus,
    onSignIn: suspend () -> Unit,
    onTokenSignIn: (suspend (tokenHash: String) -> Unit)?,
    modifier: Modifier,
) {
    val scope = rememberCoroutineScope()
    val busy = status is SignInStatus.InProgress
    Column(modifier, verticalArrangement = Arrangement.spacedBy(Spacing.space3)) {
        val message = when (status) {
            is SignInStatus.Failed -> status.message to MaterialTheme.colorScheme.error
            is SignInStatus.Notice -> status.message to MaterialTheme.colorScheme.onSurface
            else -> null
        }
        message?.let { (text, color) ->
            Text(
                text,
                color = color,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (onTokenSignIn != null) DebugTokenSignIn(busy, onTokenSignIn)
        Button(
            onClick = { scope.launch { onSignIn() } },
            enabled = !busy,
            shape = RoundedCornerShape(Radius.md),
            modifier = Modifier.fillMaxWidth().heightIn(min = ButtonHeight),
            colors = ButtonDefaults.buttonColors(
                containerColor = SwTheme.colors.twitchPurple,
                contentColor = Color.White, // 4.6:1 on twitch purple; #FAFAFA is just under AA
                disabledContainerColor = SwTheme.colors.twitchPurple.copy(alpha = 0.6f),
                disabledContentColor = Color.White.copy(alpha = 0.8f),
            ),
        ) {
            if (busy) {
                CircularProgressIndicator(Modifier.size(22.dp), color = Color.White, strokeWidth = 2.dp)
            } else {
                Icon(painterResource(R.drawable.ic_twitch), contentDescription = null, modifier = Modifier.size(22.dp))
            }
            Spacer(Modifier.width(Spacing.space3))
            Text("Continue with Twitch", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
        }
        // Guest mode is not built yet: shown, but disabled.
        OutlinedButton(
            onClick = {},
            enabled = false,
            shape = RoundedCornerShape(Radius.md),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth().heightIn(min = ButtonHeight),
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text("Continue without logging in", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
                Text("Coming soon", style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

@Composable
private fun DebugTokenSignIn(busy: Boolean, onTokenSignIn: suspend (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var token by remember { mutableStateOf("") }
    // Masked: the token is a one-use credential and UI dumps show the field text.
    OutlinedTextField(
        value = token,
        onValueChange = { token = it },
        label = { Text("Login token (debug)") },
        singleLine = true,
        enabled = !busy,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth(),
    )
    OutlinedButton(
        onClick = { scope.launch { onTokenSignIn(token) } },
        enabled = !busy && token.isNotBlank(),
        shape = RoundedCornerShape(Radius.md),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text("Sign in with token (debug)")
    }
}

@Preview(widthDp = 412, heightDp = 915)
@Preview(device = "spec:width=412dp,height=915dp,orientation=landscape")
@Composable
private fun LoginScreenPreview() = StreamWizardTheme { LoginScreen(SignInStatus.Idle, onSignIn = {}) }

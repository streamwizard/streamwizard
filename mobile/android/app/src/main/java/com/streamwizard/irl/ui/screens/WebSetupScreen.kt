package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import com.streamwizard.irl.ui.DeleteAccountDialog
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.Spacing
import com.streamwizard.irl.ui.theme.StreamWizardTheme

/**
 * Signed in, but the account was not set up on the website yet (SWIRL-429). Blocks the app;
 * plain text, no link (store rules on sign-up outside the app). The app login already made the
 * account, so it can be deleted here too (Play: accounts made in an app are deletable in it).
 * [onDeleteAccount]: true when handled (it signs out), false to say "try again".
 */
@Composable
fun WebSetupScreen(
    checking: Boolean,
    onCheckAgain: () -> Unit,
    onSignOut: () -> Unit,
    onDeleteAccount: suspend () -> Boolean,
) {
    var confirmDelete by rememberSaveable { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var deleteFailed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(Spacing.space6),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        BrandLogo()
        Spacer(Modifier.height(Spacing.space6))
        Text(
            "Create your account on streamwizard.org first",
            style = MaterialTheme.typography.headlineSmall,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Spacing.space2))
        Text(
            "The app works with an account made on the website.",
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Spacing.space8))
        Button(
            onClick = onCheckAgain,
            enabled = !checking,
            shape = RoundedCornerShape(Radius.md),
            modifier = Modifier.fillMaxWidth().heightIn(min = ButtonHeight),
        ) {
            if (checking) {
                CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
            } else {
                Text("Check again", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
            }
        }
        Spacer(Modifier.height(Spacing.space3))
        OutlinedButton(
            onClick = onSignOut,
            shape = RoundedCornerShape(Radius.md),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth().heightIn(min = ButtonHeight),
        ) {
            Text("Sign out", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(Spacing.space3))
        TextButton(onClick = { confirmDelete = true }, enabled = !deleting) {
            Text(if (deleting) "Deleting…" else "Delete account", color = MaterialTheme.colorScheme.error)
        }
        if (deleteFailed) {
            Text(
                "Could not delete your account. Try again.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
                textAlign = TextAlign.Center,
            )
        }
    }
    if (confirmDelete) {
        DeleteAccountDialog(
            onConfirm = {
                if (!deleting) {
                    confirmDelete = false
                    deleting = true
                    deleteFailed = false
                    scope.launch {
                        val deleted = try {
                            onDeleteAccount()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            false
                        } finally {
                            deleting = false
                        }
                        deleteFailed = !deleted
                    }
                }
            },
            onDismiss = { confirmDelete = false },
        )
    }
}

private val ButtonHeight = 56.dp

@Preview(widthDp = 412, heightDp = 915)
@Composable
private fun WebSetupScreenPreview() = StreamWizardTheme { WebSetupScreen(checking = false, onCheckAgain = {}, onSignOut = {}, onDeleteAccount = { false }) }

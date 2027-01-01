# StreamWizard Live for Android

An app for streaming outside with your phone. Written in Kotlin and Jetpack Compose, with the network part in Rust.

It is in development and not in the Play Store yet.

## Build it

You need JDK 21, the Android SDK, the NDK and Rust. [Development setup](../../docs/live/README.md#development-setup) says which versions and how to install them.

Then make `mobile/android/local.properties` (git ignores it) with these three lines. The build and the tests stop without them:

```properties
swirl.supabaseUrl=http://localhost:54321
swirl.supabaseKey=<publishable key from `supabase status`>
swirl.restApiUrl=http://localhost:8080
```

The key can be any text if you only want to build and run the tests.

```bash
cd mobile/android
./gradlew assembleDebug
```

Put it on a phone that is connected to your computer:

```bash
./gradlew installDebug
```

## Test it

```bash
./gradlew :app:testDebugUnitTest :app:lintDebug
```

## Sign-in link

After signing in with Twitch the browser goes to `https://streamwizard.org/auth/callback/app`. Android opens the app for that address, and only our app: it compares the app's certificate with [`/.well-known/assetlinks.json`](../../apps/web-streamwizard/src/lib/live-app.ts) on the website when the app is installed. A phone that hasn't checked it shows the page itself, with a button that opens the app. So signing in works either way.

A debug build without `swirl.signInHost` skips the website and comes back on `com.streamwizard.irl://login-callback`. A release doesn't build without it.

Do this once, in this order, before you build with the link:

1. In Supabase, under **Authentication → URL Configuration → Redirect URLs**, add `https://streamwizard.org/auth/callback/app`. Keep `com.streamwizard.irl://login-callback`: builds that testers already have use it.
2. Get the SHA-256 fingerprint of the certificate the app is signed with. For a build from your own computer:

   ```bash
   keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android
   ```

   For the Play Store it is in the Play Console, under **App integrity → App signing**.
3. Give web-streamwizard `ANDROID_APP_CERT_SHA256` with that fingerprint. More than one certificate: put commas in between. Deploy, and check that `https://streamwizard.org/.well-known/assetlinks.json` shows it.
4. Add `swirl.signInHost=streamwizard.org` to `local.properties`, build and install.
5. Ask the phone whether it checked the link. It should say `streamwizard.org: verified`:

   ```bash
   adb shell pm get-app-links com.streamwizard.irl
   ```

   If it doesn't, run `adb shell pm verify-app-links --re-verify com.streamwizard.irl` and look again after a minute.

When no tester has an older build any more, remove `com.streamwizard.irl://login-callback` from the redirect URLs of the live project. The button on the page keeps working without it.

The staging website is behind a login of its own, so a phone can't check the link there. Leave `swirl.signInHost` out for a build against staging.

## Build a release

```bash
./gradlew :app:assembleRelease
```

This makes an APK without a signature. It stops when the Rust sender or the crash reporting is missing, so `local.properties` needs two lines more:

```properties
swirl.signInHost=streamwizard.org
swirl.sentryDsn=<DSN of the Android project in Sentry>
```

Do the steps under [Sign-in link](#sign-in-link) before you use the first one. Then send the function names of the Rust part to Sentry, or a crash in it can't be read. Do it after every release build, with a token from Sentry (**Settings > Organization Tokens**):

```bash
SENTRY_AUTH_TOKEN=<token> ../../scripts/android/upload-symbols.sh
```

CI builds a release for every pull request that touches the app, with made-up values.

## Good to know

- The app signs in with Twitch through Supabase. To sign in with your local database, follow [these steps](../../docs/live/README.md#login-local-supabase).
- The network part is in [`crates/sender`](../../crates/sender). The bridge to Kotlin is [`crates/phone-ffi`](../../crates/phone-ffi/README.md).
- Licenses of other people's code are in [NOTICE.md](./NOTICE.md).

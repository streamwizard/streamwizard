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

## Good to know

- The app signs in with Twitch through Supabase. To sign in with your local database, follow [these steps](../../docs/live/README.md#login-local-supabase).
- The network part is in [`crates/sender`](../../crates/sender). The bridge to Kotlin is [`crates/phone-ffi`](../../crates/phone-ffi/README.md).
- Licenses of other people's code are in [NOTICE.md](./NOTICE.md).

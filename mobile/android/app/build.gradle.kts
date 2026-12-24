import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.variant.BuildConfigField
import java.io.File
import java.net.URI
import java.util.Base64
import java.util.Properties
import javax.inject.Inject
import org.gradle.process.ExecOperations
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// Supabase client config comes from mobile/android/local.properties (gitignored):
//   swirl.supabaseUrl=http://localhost:54321
//   swirl.supabaseKey=<publishable key>
//   swirl.restApiUrl=http://localhost:8080
// Only the public (publishable/anon) key belongs here, never the service/secret key.
val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) file.inputStream().use(::load)
}

fun requiredLocalProperty(key: String): String =
    localProperties.getProperty(key)?.trim()?.takeIf { it.isNotEmpty() }
        ?: throw GradleException(
            "Missing '$key' in mobile/android/local.properties. Add:\n" +
                "  swirl.supabaseUrl=http://localhost:54321\n" +
                "  swirl.supabaseKey=<Supabase publishable key>\n" +
                "  swirl.restApiUrl=http://localhost:8080\n" +
                "Optional:\n" +
                "  swirl.overlayUrl=<web overlay pages; default: debug http://localhost:3001, release https://overlay.streamwizard.org>\n" +
                "  swirl.wsUrl=<ws-server origin for the chat; default: debug ws://localhost:8000, release wss://ws.streamwizard.org>",
        )

fun publishableSupabaseKey(): String {
    val key = requiredLocalProperty("swirl.supabaseKey")
    val isSecretKey = key.startsWith("sb_secret_") || runCatching {
        // Legacy JWT keys: refuse the service_role key.
        val payload = key.split(".").takeIf { it.size == 3 }?.get(1) ?: return@runCatching false
        String(Base64.getUrlDecoder().decode(payload)).contains("\"service_role\"")
    }.getOrDefault(false)
    if (isSecretKey) {
        throw GradleException(
            "swirl.supabaseKey in local.properties is a secret/service key. " +
                "Use the publishable (anon) key; secret keys must never ship in the APK.",
        )
    }
    return key
}

fun quoted(value: String) = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

// Crash reports (SWIRL-125): `swirl.sentryDsn=https://<public key>@<host>/<project>` in
// local.properties. A DSN is public (it only allows sending events); empty or missing turns crash
// reporting off in a debug build and stops a release. A legacy DSN with a secret part
// (`public:secret@`) is refused.
fun sentryDsn(buildType: String?): String {
    val dsn = localProperties.getProperty("swirl.sentryDsn")?.trim().orEmpty()
    if (dsn.isEmpty() && buildType == "release") {
        throw GradleException("Missing 'swirl.sentryDsn' in mobile/android/local.properties: a release reports its crashes. See \"Build a release\" in mobile/android/README.md.")
    }
    if (dsn.isEmpty()) return ""
    val userInfo = dsn.substringAfter("://", "").substringBefore('@', "")
    if (!dsn.startsWith("https://") || userInfo.isEmpty() || ':' in userInfo) {
        throw GradleException("swirl.sentryDsn must be https://<public key>@<host>/<project>, without a secret key.")
    }
    return dsn
}

// The website that takes the user back to the app after signing in with Twitch (SignInLink), e.g.
// `swirl.signInHost=streamwizard.org`. "Sign-in link" in README.md says what must be ready before a
// build gets it. A debug build without it uses the app's own scheme; a release can't go without.
fun signInHost(buildType: String?): String {
    val host = localProperties.getProperty("swirl.signInHost")?.trim().orEmpty()
    if (host.isEmpty() && buildType == "release") {
        throw GradleException(
            "Missing 'swirl.signInHost' in mobile/android/local.properties: a release signs in through our website. " +
                "Do the steps under \"Sign-in link\" in mobile/android/README.md first.",
        )
    }
    if (host.isNotEmpty() && !Regex("[a-z0-9-]+(\\.[a-z0-9-]+)+").matches(host)) {
        throw GradleException("swirl.signInHost must be a host name in lowercase, like streamwizard.org.")
    }
    return host
}

// --- Rust sender (crates/phone-ffi, SWIRL-18) -------------------------------------------------
//
// `buildRustJni` runs scripts/android/build-native.sh (cargo-ndk, release, arm64-v8a + x86_64)
// into build/generated/jniLibs/buildRustJni/<abi>/libphone_ffi.so (AGP picks that directory), which
// every variant packages as a generated jniLibs directory, so it runs before
// merge*JniLibFolders. Nothing is written to src/main/jniLibs. Cargo is incremental; Gradle
// skips the task when crates/, Cargo.toml/.lock, rust-toolchain.toml and the script are unchanged.
//
// Without cargo/cargo-ndk the build fails. `-Pswirl.allowMissingRust=true` (or the same line in
// gradle.properties / local.properties) skips the Rust build with a warning instead; the debug APK
// then has no libphone_ffi.so and the Stream test screen fails when it loads the library. A release
// stops (checkReleaseLibs).
val repoRoot: File = rootProject.projectDir.resolve("../..").canonicalFile

abstract class CargoNdkTask @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val script: RegularFileProperty

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val rustSources: ConfigurableFileCollection

    @get:Input
    abstract val abis: ListProperty<String>

    @get:Input
    abstract val allowMissingToolchain: Property<Boolean>

    @get:Internal
    abstract val sdkDirectory: DirectoryProperty

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun build() {
        val out = outputDir.get().asFile
        out.deleteRecursively()
        out.mkdirs()
        // The Gradle daemon may not have ~/.cargo/bin on PATH (IDE, non-login shell).
        val cargoBin = File(System.getProperty("user.home"), ".cargo/bin")
        val path = listOf(System.getenv("PATH").orEmpty(), cargoBin.path).filter { it.isNotEmpty() }
            .joinToString(File.pathSeparator)
        val missing = listOf("cargo", "cargo-ndk").filter { tool ->
            path.split(File.pathSeparator).none { File(it, tool).canExecute() }
        }
        if (missing.isNotEmpty()) {
            val help = "Missing ${missing.joinToString(" and ")} for the Rust sender (crates/phone-ffi). Install Rust " +
                "(https://rustup.rs) and `cargo install cargo-ndk`, or build without it with " +
                "-Pswirl.allowMissingRust=true (the APK then has no libphone_ffi.so)."
            if (allowMissingToolchain.get()) {
                logger.warn("WARNING: $help Skipping the Rust build.")
                return
            }
            throw GradleException(help)
        }
        exec.exec {
            commandLine(listOf("bash", script.get().asFile.path) + abis.get())
            environment("PATH", path)
            environment("SWIRL_JNILIBS_DIR", out.path)
            if (System.getenv("ANDROID_NDK_HOME").isNullOrEmpty() && sdkDirectory.isPresent) {
                environment("ANDROID_HOME", sdkDirectory.get().asFile.path)
            }
        }
    }
}

// The phones and the emulator the app is for.
val appAbis = listOf("arm64-v8a", "x86_64")

val buildRustJni = tasks.register<CargoNdkTask>("buildRustJni") {
    description = "Builds libphone_ffi.so (Rust sender + JNI bridge) for arm64-v8a and x86_64 with cargo-ndk."
    script.set(repoRoot.resolve("scripts/android/build-native.sh"))
    rustSources.from(
        repoRoot.resolve("Cargo.toml"),
        repoRoot.resolve("Cargo.lock"),
        repoRoot.resolve("rust-toolchain.toml"),
        fileTree(repoRoot.resolve("crates")) { exclude("**/target/**") },
    )
    abis.set(appAbis)
    allowMissingToolchain.set(
        providers.gradleProperty("swirl.allowMissingRust")
            .orElse(providers.provider { localProperties.getProperty("swirl.allowMissingRust") ?: "false" })
            .map { it.trim().toBoolean() },
    )
    sdkDirectory.set(androidComponents.sdkComponents.sdkDirectory)
}

// A release without the sender can't stream, and without Sentry's libraries a crash in it stays
// unknown. Both builds go through without a word, so this stops them before the APK or bundle is made.
abstract class ReleaseLibsTask : DefaultTask() {
    /** `lib/<abi>/<name>.so`, as they go into the app. */
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val nativeLibs: DirectoryProperty

    @get:Input
    abstract val required: ListProperty<String>

    @TaskAction
    fun check() {
        val missing = required.get().filterNot { nativeLibs.get().file(it).asFile.isFile }
        if (missing.isNotEmpty()) throw GradleException("This release misses ${missing.joinToString()}.")
    }
}

// Debug network security config: cleartext only to localhost plus the hosts of the swirl.*Url
// entries in local.properties (e.g. the PC's LAN address for a phone without adb reverse).
// Generated so no LAN address lands in git. Release has no config: platform default, no cleartext.
abstract class DebugNetworkConfigTask : DefaultTask() {
    @get:Input
    abstract val hosts: ListProperty<String>

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun write() {
        val domains = hosts.get().distinct().joinToString("\n") {
            require(Regex("[A-Za-z0-9.\\-]+").matches(it)) { "Bad host in local.properties URL: $it" }
            "        <domain includeSubdomains=\"false\">$it</domain>"
        }
        val file = outputDir.get().asFile.resolve("xml/network_security_config.xml")
        file.parentFile.mkdirs()
        file.writeText(
            """
            |<?xml version="1.0" encoding="utf-8"?>
            |<network-security-config>
            |    <base-config cleartextTrafficPermitted="false" />
            |    <domain-config cleartextTrafficPermitted="true">
            |$domains
            |    </domain-config>
            |</network-security-config>
            |""".trimMargin(),
        )
    }
}

val debugNetworkConfig = tasks.register<DebugNetworkConfigTask>("debugNetworkConfig") {
    val urlHosts = listOf("swirl.supabaseUrl", "swirl.restApiUrl", "swirl.overlayUrl", "swirl.wsUrl").mapNotNull { key ->
        localProperties.getProperty(key)?.trim()?.takeIf { it.isNotEmpty() }?.let { URI(it).host }
    }
    hosts.set(listOf("localhost", "127.0.0.1") + urlHosts)
    outputDir.set(layout.buildDirectory.dir("generated/res/debugNetworkConfig"))
}

android {
    namespace = "com.streamwizard.irl"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.streamwizard.irl"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // The ABIs libphone_ffi.so is built for (buildRustJni); Sentry's native libs come in more.
        ndk { abiFilters += appAbis }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Not minified yet; the rules (JNI names, proguard-rules.pro) apply once it is.
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions {
        // Without escape analysis the JIT cannot hide allocations from the no-allocation tests
        // (AudioCapturePumpTest); ART on the phone does not remove them either.
        // Robolectric needs the merged manifest and resources for the Compose layout tests.
        unitTests.isIncludeAndroidResources = true
        unitTests.all {
            it.jvmArgs("-XX:-DoEscapeAnalysis")
            // The CI log shows the whole exception, causes and suppressed ones too.
            it.testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

// Resolved lazily so tasks that don't generate BuildConfig (clean, tasks, ...) work without the
// properties; any build that needs them fails with the message above.
androidComponents {
    onVariants { variant ->
        variant.sources.jniLibs?.addGeneratedSourceDirectory(buildRustJni, CargoNdkTask::outputDir)
        if (variant.buildType == "debug") {
            variant.sources.res?.addGeneratedSourceDirectory(debugNetworkConfig, DebugNetworkConfigTask::outputDir)
        }
        if (variant.buildType == "release") {
            val releaseLibs = tasks.register<ReleaseLibsTask>("checkReleaseLibs") {
                description = "Stops a release without the Rust sender or the crash reporting libraries."
                nativeLibs.set(variant.artifacts.get(SingleArtifact.MERGED_NATIVE_LIBS))
                required.set(
                    appAbis.flatMap { abi -> listOf("phone_ffi", "sentry", "sentry-android").map { "lib/$abi/lib$it.so" } },
                )
            }
            tasks.matching { it.name == "packageRelease" || it.name == "packageReleaseBundle" }.configureEach { dependsOn(releaseLibs) }
        }
        // Never empty in the manifest: a host that can't exist keeps the filter valid and unused.
        variant.manifestPlaceholders.put(
            "signInHost",
            providers.provider { signInHost(variant.buildType).ifEmpty { "sign-in.invalid" } },
        )
        val fields = variant.buildConfigFields ?: return@onVariants
        fields.put(
            "SUPABASE_URL",
            providers.provider {
                BuildConfigField("String", quoted(requiredLocalProperty("swirl.supabaseUrl")), "Supabase URL")
            },
        )
        fields.put(
            "SUPABASE_PUBLISHABLE_KEY",
            providers.provider {
                BuildConfigField("String", quoted(publishableSupabaseKey()), "Supabase publishable key")
            },
        )
        fields.put(
            "REST_API_URL",
            providers.provider {
                BuildConfigField("String", quoted(requiredLocalProperty("swirl.restApiUrl")), "StreamWizard rest-api URL")
            },
        )
        fields.put(
            "OVERLAY_URL",
            providers.provider {
                // Debug never falls back to production (local only): the local web-overlay app over adb reverse.
                val fallback = if (variant.buildType == "release") "https://overlay.streamwizard.org" else "http://localhost:3001"
                val url = localProperties.getProperty("swirl.overlayUrl")?.trim()?.takeIf { it.isNotEmpty() } ?: fallback
                BuildConfigField("String", quoted(url), "StreamWizard overlay pages (SWIRL-62)")
            },
        )
        fields.put(
            "WS_URL",
            providers.provider {
                // Same rules as OVERLAY_URL: debug never falls back to production; the app refuses anything
                // but wss:// (debug: also ws://localhost) at run time (chatSocketUrl).
                val fallback = if (variant.buildType == "release") "wss://ws.streamwizard.org" else "ws://localhost:8000"
                val url = localProperties.getProperty("swirl.wsUrl")?.trim()?.takeIf { it.isNotEmpty() } ?: fallback
                BuildConfigField("String", quoted(url), "ws-server origin for the built-in chat (SWIRL-64)")
            },
        )
        fields.put(
            "SIGN_IN_HOST",
            providers.provider {
                BuildConfigField("String", quoted(signInHost(variant.buildType)), "Website of the sign-in link; empty: the app's own scheme")
            },
        )
        fields.put(
            "SENTRY_DSN",
            providers.provider { BuildConfigField("String", quoted(sentryDsn(variant.buildType)), "Sentry DSN (SWIRL-125); empty: off") },
        )
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.ui.tooling.preview)
    debugImplementation(libs.androidx.ui.tooling)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.webkit)

    implementation(platform(libs.supabase.bom))
    implementation(libs.supabase.auth)
    implementation(libs.ktor.client.core)
    implementation(libs.ktor.client.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.sentry.android.core)
    implementation(libs.sentry.android.ndk)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)
    implementation(libs.coil.gif)

    testImplementation(libs.junit)
    testImplementation(libs.ktor.client.mock)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.robolectric)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.ui.test.junit4)
    // Registers ComponentActivity in the debug manifest, which createComposeRule needs under Robolectric.
    debugImplementation(libs.androidx.ui.test.manifest)

    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
}

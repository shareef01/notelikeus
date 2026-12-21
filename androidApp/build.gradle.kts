// Imported rather than fully qualified: inside a Kotlin DSL script `java.` resolves to Gradle's
// `java` extension, not the JDK package.
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.compose.multiplatform)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.ksp)
}

/**
 * Release signing credentials, from either of two places:
 *
 *  - a gitignored `signing.properties` at the repo root (see signing.properties.example), which is
 *    how a local release build gets signed, or
 *  - environment variables, which is how CI supplies the same four values out of GitHub secrets:
 *    ANDROID_SIGNING_KEYSTORE_PATH, ANDROID_SIGNING_STORE_PASSWORD, ANDROID_SIGNING_KEY_ALIAS,
 *    ANDROID_SIGNING_KEY_PASSWORD.
 *
 * Absent entirely, release builds stay unsigned — the historical behaviour, and what every pull
 * request and local build without credentials gets. Supplying some but not all of them is a hard
 * failure rather than a silent fall back to unsigned: a half-configured release that quietly ships
 * an unsigned artifact is the failure mode this exists to prevent.
 */
val signingProps: Properties? = rootProject.file("signing.properties")
    .takeIf { it.exists() }
    ?.let { file -> Properties().apply { file.inputStream().use { load(it) } } }

val signingValues: List<Pair<String, String?>> = listOf(
    "storeFile" to (signingProps?.getProperty("storeFile") ?: System.getenv("ANDROID_SIGNING_KEYSTORE_PATH")),
    "storePassword" to (signingProps?.getProperty("storePassword") ?: System.getenv("ANDROID_SIGNING_STORE_PASSWORD")),
    "keyAlias" to (signingProps?.getProperty("keyAlias") ?: System.getenv("ANDROID_SIGNING_KEY_ALIAS")),
    "keyPassword" to (signingProps?.getProperty("keyPassword") ?: System.getenv("ANDROID_SIGNING_KEY_PASSWORD")),
)
val signingSupplied = signingValues.filter { !it.second.isNullOrBlank() }
val signingConfigured = signingSupplied.size == signingValues.size

require(signingSupplied.isEmpty() || signingConfigured) {
    "Incomplete release signing configuration: " +
        signingSupplied.joinToString { it.first } +
        " set, but " +
        signingValues.filter { it.second.isNullOrBlank() }.joinToString { it.first } +
        " missing. Provide all four (signing.properties or the ANDROID_SIGNING_* environment " +
        "variables) or none at all."
}

android {
    namespace = "com.aus.notelikeus"
    compileSdk = 37
    // Compose 1.13 needs the 37.1 platform APIs to compile against; targetSdk stays 37.
    compileSdkMinor = 1

    defaultConfig {
        applicationId = "com.aus.notelikeus"
        minSdk = 26
        targetSdk = 37
        versionCode = 26
        // Android channel version: `notelikeus.androidVersionName` may carry a beta suffix
        // (2.10.2-beta.1) while `notelikeus.versionName` stays the numeric release line shared by
        // the web and Rust apps. composeApp compiles the same property into AppConfig.versionName
        // on Android. android.yml refuses a v* tag that does not equal this value
        // (scripts/ops/require-release-version.mjs), so bump it and versionCode before tagging.
        versionName = providers.gradleProperty("notelikeus.androidVersionName")
            .orElse(providers.gradleProperty("notelikeus.versionName"))
            .get()
        // Required for the androidTest source set below; :composeApp sets its own.
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }

    // MainActivity's share-lifecycle tests are Robolectric tests, and Robolectric needs the merged
    // Android resources (theme, strings, R class) to launch the Activity. :composeApp sets this for
    // its own Robolectric suites; the app module never did, which is why a Robolectric test placed
    // here could not compile or run at all.
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }

    signingConfigs {
        if (signingConfigured) {
            create("release") {
                storeFile = rootProject.file(signingValues.first { it.first == "storeFile" }.second!!)
                storePassword = signingValues.first { it.first == "storePassword" }.second
                keyAlias = signingValues.first { it.first == "keyAlias" }.second
                keyPassword = signingValues.first { it.first == "keyPassword" }.second
            }
        }
    }

    buildTypes {
        getByName("release") {
            // Enabled with conservative keeps (proguard-rules.pro) and verified on an emulator:
            // launch, sign-in gate, editor, note persistence and a cold restart of the encrypted
            // database. Re-verify those paths after any rule change.
            isMinifyEnabled = true
            // Verified the same way R8 was: a release APK built, debug-signed, installed on the
            // emulator and driven through launch, the notes list, the filters sheet, the editor
            // and a cold restart of the encrypted database. Shrinking is the step that
            // historically breaks Compose resource lookups, so it does not go in on lint's word.
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = signingConfigs.findByName("release")
        }
        // For timing on an emulator or device (docs/audits/PERFORMANCE.md): the release build's code
        // and R8 output, signed with the debug key, profileable from the shell, and installed beside
        // the normal app under its own id so measuring never touches that app's data.
        create("benchmark") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            applicationIdSuffix = ".benchmark"
            isProfileable = true
            matchingFallbacks += listOf("release")
        }
    }
    
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

dependencies {
    implementation(project(":composeApp"))
    implementation(libs.androidx.activity.compose)
    implementation(libs.koin.android)
    implementation(libs.koin.core)
    implementation(libs.koin.compose)
    implementation(libs.koin.compose.viewmodel)

    // Only so NotelikeusDatabase's supertype resolves: the startup warm-up call in
    // NotelikeusApp touches the database type directly, and composeApp carries Room as
    // implementation, not api.
    implementation(libs.room.runtime)
    // MainActivity hands the picked backup bundle to MainViewModel as an okio Path; composeApp
    // carries okio as implementation, not api.
    implementation(libs.okio)

    implementation(libs.androidx.appfunctions)
    implementation(libs.androidx.appfunctions.service)
    ksp(libs.androidx.appfunctions.compiler)
    constraints {
        implementation("com.google.guava:guava:33.7.2-jre") {
            because("Resolves GHSA-xxph-c9ww-hj94 / CVE-2026-102554 on transitive Guava from appfunctions (selects 33.7.2-android variant via Gradle module metadata)")
        }
    }
    
    // UI dependencies for MainActivity
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.core.splashscreen)
    implementation(libs.androidx.biometric)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.fragment.ktx)
    implementation(libs.androidx.work.runtime.ktx)
    
    // Explicitly add Compose Material3 and WindowSizeClass for Android
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material3.windowSizeClass)

    // This module has its own unit tests (NoteAppFunctionsTest); without these they do not
    // compile, and CI ran only :composeApp:testDebugUnitTest so the breakage stayed invisible.
    testImplementation(libs.junit)
    testImplementation(libs.mockk)
    testImplementation(libs.kotlinx.coroutines.test)

    // MainActivity's share-lifecycle suite runs under Robolectric, the same way :composeApp's
    // androidUnitTest suites do. Kept test-only: nothing here ships in the APK.
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.ext.junit)

    // On-device only. The predictive-back opt-in in AndroidManifest.xml is an API 33+ runtime
    // behaviour: nothing about it is visible to a unit test, and it is declared here rather than
    // in :composeApp, so the test that checks it has to live beside it.
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
}

tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
    // `compileDebugKotlin` -> `debug`, `compileDebugUnitTestKotlin` -> `debugUnitTest`.
    val variant = name.removePrefix("compile").removeSuffix("Kotlin").replaceFirstChar { it.lowercase() }
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_11)
        // Pinned to the name Kotlin 2.1 gave this module. Under Kotlin 2.4 the default reaching KSP
        // has a colon in it, and the appfunctions processor puts the module name into a generated
        // file name (`$Notelikeus:androidappDebug_FunctionComponentRegistry.kt`). Windows refuses
        // that path, so kspDebugKotlin failed there with "Illegal char <:>".
        moduleName.set("androidApp_$variant")
    }
}

ksp {
    arg("appfunctions:aggregateAppFunctions", "true")
}

// The App Bundle is attached to the GitHub release next to the APK (the app is not on Google Play):
// it must carry the hosted backend, or the release ships with sign-in and sync switched off (composeApp's verifyReleaseBackendConfig).
tasks.matching { it.name == "bundleRelease" }.configureEach {
    dependsOn(":composeApp:verifyReleaseBackendConfig")
}

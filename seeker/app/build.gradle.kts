import java.net.URI

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
}

// Only write a reconstructed origin to generated Java. Credentials, paths,
// query strings and fragments must never become part of the application.
val triggerOrigin = providers.gradleProperty("triggerOrigin").map { input ->
    val uri = runCatching { URI(input.trim()) }.getOrNull()
    require(uri != null && uri.scheme == "https" && !uri.host.isNullOrBlank() &&
        uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null &&
        uri.rawPath in listOf("", "/") && !uri.rawAuthority.endsWith(":") &&
        uri.port in -1..65535 && uri.port != 0 && '%' !in uri.host
    ) { "triggerOrigin must be an HTTPS origin without credentials, path, query or fragment." }
    val port = if (uri.port == -1 || uri.port == 443) "" else ":${uri.port}"
    "https://${uri.host.lowercase()}$port"
}.orElse("")

android {
    namespace = "app.trigger.seeker"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.trigger.seeker"
        minSdk = 26
        targetSdk = 36
        versionCode = 15
        versionName = "1.11.0"
        buildConfigField("String", "TRIGGER_ORIGIN", "\"${triggerOrigin.get()}\"")

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            // The bundled Room runtime reflectively constructs WorkDatabase_Impl.
            // R8 removed its constructor during clean installs on this toolchain.
            isMinifyEnabled = false
            isShrinkResources = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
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
}

dependencies {
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.work)
    testImplementation(libs.json)
    // Only the standalone Ed25519 verifier is used, without Tink keysets or serialization.
    implementation("com.google.crypto.tink:tink:1.7.0") { isTransitive = false }
    implementation(libs.mwa.common)
    implementation(libs.seeker.connect)
    implementation(libs.seeker.connect.compose)
    testImplementation(libs.junit)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
    debugImplementation(libs.androidx.compose.ui.tooling)
}

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
android {
    namespace = "cn.yusheng.autograding"
    compileSdk = 35
    defaultConfig {
        applicationId = "cn.yusheng.autograding"
        minSdk = 28
        targetSdk = 35
        versionName = providers.gradleProperty("appVersion").orElse("3.5.2").get()
        versionCode = providers.environmentVariable("GITHUB_RUN_NUMBER").orElse("1").get().toInt()
        ndk { abiFilters += "arm64-v8a" }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    // npm packages can contain files and directories starting with underscores.
    androidResources { ignoreAssetsPattern = "!.git:!.svn:!.DS_Store" }
    packaging { jniLibs { useLegacyPackaging = true } }
}
dependencies {
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
}

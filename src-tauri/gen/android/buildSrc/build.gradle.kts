plugins {
    `kotlin-dsl`
}

gradlePlugin {
    plugins {
        create("pluginsForCoolKids") {
            id = "rust"
            implementationClass = "RustPlugin"
        }
    }
}

repositories {
    // Google's mirror of Maven Central first: Maven Central sometimes refuses GitHub's build machines (403).
    maven("https://maven-central.storage-download.googleapis.com/maven2/")
    google()
    mavenCentral()
}

dependencies {
    compileOnly(gradleApi())
    implementation("com.android.tools.build:gradle:9.5.2")
}


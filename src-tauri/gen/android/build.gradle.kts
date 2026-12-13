buildscript {
    repositories {
        // Google's mirror of Maven Central first: Maven Central sometimes refuses GitHub's build machines (403).
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.5.2")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.10")
    }
}

allprojects {
    repositories {
        // Google's mirror of Maven Central first: Maven Central sometimes refuses GitHub's build machines (403).
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        google()
        mavenCentral()
    }
}

tasks.register("clean").configure {
    delete("build")
}


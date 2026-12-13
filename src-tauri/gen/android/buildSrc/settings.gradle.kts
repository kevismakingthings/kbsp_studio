// Where buildSrc's own plugins (kotlin-dsl) come from. Google's mirror of Maven Central first:
// the plugin portal sends Kotlin downloads to Maven Central, which sometimes refuses GitHub's build machines (403).
pluginManagement {
    repositories {
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        gradlePluginPortal()
    }
}

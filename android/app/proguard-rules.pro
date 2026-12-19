# Targeted R8 rules for ParkiSthlm release builds

# Keep Capacitor core, plugins, reflection-invoked methods, and permission callbacks
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class * extends com.getcapacitor.Plugin {
    public <init>();
}
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.capacitorjs.plugins.geolocation.** { *; }

# Keep Ionic Geolocation library & Play Services Location used by @capacitor/geolocation v8
-keep class io.ionic.libs.iongeolocationlib.** { *; }
-keep class com.google.android.gms.location.** { *; }

# Keep Kotlin metadata and coroutines used by Capacitor GeolocationPlugin
-keep class kotlin.Metadata { *; }
-keep class kotlinx.coroutines.** { *; }

# Suppress optional Play Core warnings without blocking shrinking
-dontwarn com.google.android.play.core.**

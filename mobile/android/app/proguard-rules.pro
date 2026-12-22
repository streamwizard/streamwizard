# StreamWizard Live. Release is not minified yet (isMinifyEnabled = false); these rules apply once
# it is.

# Rust sender JNI bridge (crates/phone-ffi, SWIRL-18). The native library binds the exports by name
# (Java_com_streamwizard_irl_net_NativeSender_<method>) and looks the callback methods up by name
# and signature, so neither may be renamed or removed. See crates/phone-ffi/README.md.
-keepclasseswithmembernames class com.streamwizard.irl.net.NativeSender { native <methods>; }
-keep interface com.streamwizard.irl.net.NativeSender$Callbacks { *; }
-keepclassmembers class * implements com.streamwizard.irl.net.NativeSender$Callbacks { *; }
# The Rust panic hook calls NativeSender.onRustPanic(String) by name (SWIRL-125).
-keepclassmembers class com.streamwizard.irl.net.NativeSender { public static void onRustPanic(java.lang.String); }

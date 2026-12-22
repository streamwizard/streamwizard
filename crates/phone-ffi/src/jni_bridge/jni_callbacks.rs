use super::*;

// ---------------------------------------------------------------------------
// Callbacks into Kotlin

/// `NativeSender.Callbacks`, called on the sender thread. The thread is
/// attached to the JVM as a daemon on the first callback and detached
/// automatically when it ends (`nativeDestroy` joins it); the global ref is
/// deleted on that thread just before.
pub(super) struct JniCallbacks {
    vm: JavaVM,
    target: GlobalRef,
    on_keyframe_request: JMethodID,
    on_bitrate_target: JMethodID,
    on_stats: JMethodID,
    on_link_stats: JMethodID,
    on_state: JMethodID,
    /// The Java name of the attached thread is set (once).
    named: bool,
}

impl JniCallbacks {
    pub(super) fn new(env: &mut JNIEnv<'_>, callbacks: &JObject<'_>) -> jni::errors::Result<Self> {
        let class = env.get_object_class(callbacks)?;
        let on_keyframe_request = env.get_method_id(&class, "onKeyframeRequest", "()V")?;
        let on_bitrate_target = env.get_method_id(&class, "onBitrateTarget", "(I)V")?;
        let on_stats = env.get_method_id(&class, "onStats", "([J)V")?;
        let on_link_stats = env.get_method_id(&class, "onLinkStats", "([J)V")?;
        let on_state = env.get_method_id(&class, "onState", "(I)V")?;
        env.delete_local_ref(class)?;
        Ok(Self {
            vm: env.get_java_vm()?,
            target: env.new_global_ref(callbacks)?,
            on_keyframe_request,
            on_bitrate_target,
            on_stats,
            on_link_stats,
            on_state,
            named: false,
        })
    }

    /// Calls a `void` method. A Kotlin exception is logged and cleared so
    /// it cannot break the next call.
    /// The sender thread's `JNIEnv`, attaching it as a daemon on the first
    /// call (later calls find it attached). JNI attaches without a name, so
    /// the Java thread is renamed once to show up as `swl-sender` in traces.
    fn env(&mut self) -> Option<JNIEnv<'_>> {
        let Ok(mut env) = self.vm.attach_current_thread_as_daemon() else {
            log::warn("cannot attach the sender thread to the JVM");
            return None;
        };
        if !self.named {
            self.named = true;
            let named = env.with_local_frame(4, |env| -> jni::errors::Result<()> {
                let thread = env
                    .call_static_method(
                        "java/lang/Thread",
                        "currentThread",
                        "()Ljava/lang/Thread;",
                        &[],
                    )?
                    .l()?;
                let name = env.new_string("swl-sender")?;
                env.call_method(
                    &thread,
                    "setName",
                    "(Ljava/lang/String;)V",
                    &[(&name).into()],
                )?;
                Ok(())
            });
            if named.is_err() {
                let _ = env.exception_clear();
            }
        }
        Some(env)
    }

    fn call(&mut self, method: JMethodID, args: &[jvalue], name: &str) {
        let target = self.target.clone();
        let Some(mut env) = self.env() else {
            return;
        };
        // The thread stays attached and never returns to Java, so local
        // refs must be freed here: the frame frees them after each call.
        let _ = env.with_local_frame(4, |env| -> jni::errors::Result<()> {
            // SAFETY: `method` was looked up on the class of `target` with
            // the signature these `args` match (see `new`: `()V`, `(I)V`
            // with one `i`, `([J)V` with one `l` holding a `long[]`), and
            // its return type is void.
            let _ = unsafe {
                env.call_method_unchecked(
                    &target,
                    method,
                    ReturnType::Primitive(Primitive::Void),
                    args,
                )
            };
            if env.exception_check().unwrap_or(false) {
                log::warn(&format!("NativeSender.Callbacks.{name} threw"));
                let _ = env.exception_describe();
                let _ = env.exception_clear();
            }
            Ok(())
        });
    }

    /// Calls `onStats` or `onLinkStats` (both `([J)V`) with `values`.
    fn call_longs(&mut self, method: JMethodID, values: &[jlong], name: &str) {
        let target = self.target.clone();
        let Some(mut env) = self.env() else {
            return;
        };
        let done = env.with_local_frame(4, |env| -> jni::errors::Result<()> {
            let array = env.new_long_array(values.len() as jint)?;
            env.set_long_array_region(&array, 0, values)?;
            let arg = jvalue { l: array.as_raw() };
            // SAFETY: as in `call`: `onStats` and `onLinkStats` have the
            // signature `([J)V` and `arg` holds a live `long[]` local ref.
            let _ = unsafe {
                env.call_method_unchecked(
                    &target,
                    method,
                    ReturnType::Primitive(Primitive::Void),
                    &[arg],
                )
            };
            if env.exception_check().unwrap_or(false) {
                log::warn(&format!("NativeSender.Callbacks.{name} threw"));
                let _ = env.exception_describe();
                let _ = env.exception_clear();
            }
            Ok(())
        });
        if done.is_err() {
            // E.g. OutOfMemoryError from new_long_array.
            let _ = env.exception_clear();
        }
    }
}

impl Callbacks for JniCallbacks {
    fn on_state(&mut self, state: State) {
        self.call(self.on_state, &[jvalue { i: state as jint }], "onState");
    }

    fn on_keyframe_request(&mut self) {
        self.call(self.on_keyframe_request, &[], "onKeyframeRequest");
    }

    fn on_bitrate_target(&mut self, kbps: u32) {
        let kbps = jint::try_from(kbps).unwrap_or(jint::MAX);
        self.call(
            self.on_bitrate_target,
            &[jvalue { i: kbps }],
            "onBitrateTarget",
        );
    }

    fn on_stats(&mut self, stats: &Stats) {
        self.call_longs(self.on_stats, &stats_values(stats), "onStats");
    }

    fn on_link_stats(&mut self, stats: &[LinkStats]) {
        let values = links::link_stats_values(stats);
        self.call_longs(self.on_link_stats, &values, "onLinkStats");
    }
}

/// [`Stats::to_array`] as Java longs (saturating).
pub fn stats_values(stats: &Stats) -> Vec<jlong> {
    stats
        .to_array()
        .iter()
        .map(|&v| jlong::try_from(v).unwrap_or(jlong::MAX))
        .collect()
}

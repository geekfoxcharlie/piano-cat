use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};

static GLOBAL_HOOK_ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn is_global_hook_active() -> bool {
    GLOBAL_HOOK_ACTIVE.load(Ordering::Relaxed)
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PianoInputEvent {
    KeyDown {
        key: String,
        code: String,
        repeat: bool,
    },
    MouseDown {
        button: String,
    },
    MouseMove {
        nx: f64,
        ny: f64,
    },
}

fn emit_if_unfocused(app: &AppHandle, event: PianoInputEvent) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_focused().unwrap_or(false) {
            return;
        }
    }
    let _ = app.emit("piano-cat-input", event);
}

pub fn start(app: AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let cursor_app = app.clone();
        std::thread::Builder::new()
            .name("piano-cat-cursor-tracker".into())
            .spawn(move || macos::run_cursor_tracker(cursor_app))
            .ok();

        let hid_app = app.clone();
        std::thread::Builder::new()
            .name("piano-cat-hid-keyboard".into())
            .spawn(move || macos::run_hid_loop(hid_app))
            .ok();
    }

    std::thread::Builder::new()
        .name("piano-cat-input-hook".into())
        .spawn(move || {
            #[cfg(target_os = "macos")]
            macos::run(app);

            #[cfg(windows)]
            windows::run(app);

            #[cfg(not(any(target_os = "macos", windows)))]
            let _ = app;
        })
        .ok();
}

#[cfg(target_os = "macos")]
pub fn request_permissions() {
    macos::prompt_permissions();
}

#[cfg(target_os = "macos")]
pub fn reset_and_request_permissions() {
    macos::reset_and_request_macos_permissions();
}

#[cfg(not(target_os = "macos"))]
pub fn request_permissions() {}

#[cfg(not(target_os = "macos"))]
pub fn reset_and_request_permissions() {}

#[cfg(target_os = "macos")]
mod macos {
    use super::{emit_if_unfocused, PianoInputEvent, GLOBAL_HOOK_ACTIVE};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::OnceLock;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use tauri::AppHandle;

    type CFRunLoopRef = *mut c_void;
    type CFRunLoopSourceRef = *mut c_void;
    type CFMachPortRef = *mut c_void;
    type CFAllocatorRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFDictionaryRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFTypeRef = *const c_void;
    type CGEventTapProxy = *mut c_void;
    type CGEventRef = *mut c_void;
    type IOHIDManagerRef = *mut c_void;
    type IOHIDValueRef = *mut c_void;
    type IOHIDElementRef = *mut c_void;
    type IOReturn = i32;
    type IOOptionBits = u32;
    type IOHIDValueCallback = extern "C" fn(*mut c_void, IOReturn, *mut c_void, IOHIDValueRef);

    #[repr(C)]
    #[derive(Copy, Clone)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Copy, Clone)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    #[repr(C)]
    #[derive(Copy, Clone)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    const K_CG_SESSION_EVENT_TAP: u32 = 1;
    const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
    const K_CG_EVENT_TAP_OPTION_DEFAULT: u32 = 0;
    const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;
    const MACOS_BUNDLE_ID: &str = "com.pianocat.app";
    const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
    const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
    const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
    const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
    const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
    const K_CG_EVENT_KEY_DOWN: u32 = 10;
    const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFFFFFE;
    const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFFFFFF;
    const K_CG_KEYBOARD_EVENT_AUTOREPEAT: u32 = 8;
    const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;
    const K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE: u32 = 0;
    const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
    const K_CG_MOUSE_BUTTON_RIGHT: u32 = 1;
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x08000100;
    const K_CF_NUMBER_SINT32_TYPE: isize = 3;
    const K_CF_RUN_LOOP_RUN_FINISHED: i32 = 1;
    const K_IO_HID_OPTIONS_TYPE_NONE: IOOptionBits = 0;
    const K_IO_RETURN_SUCCESS: IOReturn = 0;
    const K_HID_PAGE_GENERIC_DESKTOP: i32 = 0x01;
    const K_HID_USAGE_GD_KEYBOARD: i32 = 0x06;
    const K_HID_USAGE_GD_KEYPAD: i32 = 0x07;
    const K_HID_PAGE_KEYBOARD_OR_KEYPAD: u32 = 0x07;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventTapCreate(
            tap: u32,
            place: u32,
            options: u32,
            events_of_interest: u64,
            callback: extern "C" fn(CGEventTapProxy, u32, CGEventRef, *mut c_void) -> CGEventRef,
            user_info: *mut c_void,
        ) -> CFMachPortRef;
        fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        fn CGEventCreate(source: *const c_void) -> CGEventRef;
        fn CGEventSourceButtonState(state_id: u32, button: u32) -> bool;
        fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
        fn CGMainDisplayID() -> u32;
        fn CGDisplayBounds(display: u32) -> CGRect;
        fn CGPreflightListenEventAccess() -> bool;
        fn CGRequestListenEventAccess() -> bool;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFRunLoopCommonModes: CFStringRef;
        static kCFRunLoopDefaultMode: CFStringRef;
        static kCFBooleanTrue: CFTypeRef;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        static kCFTypeArrayCallBacks: c_void;
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: isize,
            encoding: u32,
            is_external_representation: u8,
        ) -> CFStringRef;
        fn CFNumberCreate(
            allocator: CFAllocatorRef,
            the_type: isize,
            value_ptr: *const c_void,
        ) -> *const c_void;
        fn CFArrayCreate(
            allocator: CFAllocatorRef,
            values: *const *const c_void,
            num_values: isize,
            call_backs: *const c_void,
        ) -> CFArrayRef;
        fn CFDictionaryCreate(
            allocator: CFAllocatorRef,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFDictionaryRef;
        fn CFRelease(cf: CFTypeRef);
        fn CFMachPortCreateRunLoopSource(
            allocator: CFAllocatorRef,
            port: CFMachPortRef,
            order: isize,
        ) -> CFRunLoopSourceRef;
        fn CFRunLoopGetCurrent() -> CFRunLoopRef;
        fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
        fn CFRunLoopRun();
        fn CFRunLoopRunInMode(mode: CFStringRef, seconds: f64, return_after_source: u8) -> i32;
    }

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOHIDManagerCreate(allocator: CFAllocatorRef, options: IOOptionBits) -> IOHIDManagerRef;
        fn IOHIDManagerSetDeviceMatchingMultiple(manager: IOHIDManagerRef, multiple: CFArrayRef);
        fn IOHIDManagerRegisterInputValueCallback(
            manager: IOHIDManagerRef,
            callback: Option<IOHIDValueCallback>,
            context: *mut c_void,
        );
        fn IOHIDManagerScheduleWithRunLoop(
            manager: IOHIDManagerRef,
            run_loop: CFRunLoopRef,
            run_loop_mode: CFStringRef,
        );
        fn IOHIDManagerUnscheduleFromRunLoop(
            manager: IOHIDManagerRef,
            run_loop: CFRunLoopRef,
            run_loop_mode: CFStringRef,
        );
        fn IOHIDManagerOpen(manager: IOHIDManagerRef, options: IOOptionBits) -> IOReturn;
        fn IOHIDManagerClose(manager: IOHIDManagerRef, options: IOOptionBits) -> IOReturn;
        fn IOHIDValueGetElement(value: IOHIDValueRef) -> IOHIDElementRef;
        fn IOHIDValueGetIntegerValue(value: IOHIDValueRef) -> isize;
        fn IOHIDElementGetUsagePage(element: IOHIDElementRef) -> u32;
        fn IOHIDElementGetUsage(element: IOHIDElementRef) -> u32;
    }

    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static HID_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static mut TAP_PORT: CFMachPortRef = std::ptr::null_mut();
    static TAP_HAS_KEYBOARD: AtomicBool = AtomicBool::new(false);
    static HID_ACTIVE: AtomicBool = AtomicBool::new(false);
    static LAST_KEY_MS: AtomicU64 = AtomicU64::new(0);

    fn now_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn emit_keydown_dedup(app: &AppHandle, key: String, code: String) {
        let now = now_ms();
        let prev = LAST_KEY_MS.load(Ordering::Relaxed);
        if now.saturating_sub(prev) < 35 {
            return;
        }
        LAST_KEY_MS.store(now, Ordering::Relaxed);
        emit_if_unfocused(
            app,
            PianoInputEvent::KeyDown {
                key,
                code,
                repeat: false,
            },
        );
    }

    fn update_hook_status(app: &AppHandle) {
        let kb_ok = TAP_HAS_KEYBOARD.load(Ordering::Relaxed) || HID_ACTIVE.load(Ordering::Relaxed);
        GLOBAL_HOOK_ACTIVE.store(kb_ok, Ordering::Relaxed);
        let _ = tauri::Emitter::emit(app, "piano-cat-hook-status", kb_ok);
    }

    fn read_current_adhoc_cdhash() -> Option<String> {
        let exe = std::env::current_exe().ok()?;
        let out = std::process::Command::new("/usr/bin/codesign")
            .args(["-dvv"])
            .arg(&exe)
            .output()
            .ok()?;
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        for line in combined.lines() {
            if let Some(rest) = line.strip_prefix("CDHash=") {
                let hash = rest.trim();
                if !hash.is_empty() {
                    return Some(hash.to_string());
                }
            }
        }
        None
    }

    fn run_tccutil_reset_all() {
        for service in ["Accessibility", "ListenEvent"] {
            let _ = std::process::Command::new("/usr/bin/tccutil")
                .args(["reset", service, MACOS_BUNDLE_ID])
                .status();
        }
        std::thread::sleep(Duration::from_millis(200));
    }

    fn cleanup_stale_tcc_on_adhoc_upgrade() {
        let Some(curr_sig) = read_current_adhoc_cdhash() else {
            return;
        };
        let home = std::env::var("HOME").unwrap_or_default();
        if home.is_empty() {
            return;
        }
        let marker_dir = std::path::PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join(MACOS_BUNDLE_ID);
        let marker_path = marker_dir.join("macos-adhoc-sig.txt");
        let prev_sig = std::fs::read_to_string(&marker_path).ok();
        let (ax_trusted, listen_trusted) =
            unsafe { (AXIsProcessTrusted(), CGPreflightListenEventAccess()) };

        if prev_sig.as_deref().map(str::trim) != Some(curr_sig.as_str())
            && !ax_trusted
            && !listen_trusted
        {
            run_tccutil_reset_all();
        }

        if prev_sig.as_deref().map(str::trim) != Some(curr_sig.as_str()) {
            let _ = std::fs::create_dir_all(&marker_dir);
            let _ = std::fs::write(&marker_path, curr_sig);
        }
    }

    pub fn reset_and_request_macos_permissions() {
        std::thread::spawn(|| {
            run_tccutil_reset_all();
            prompt_permissions();
            let _ = std::process::Command::new("open")
                .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent")
                .spawn();
        });
    }

    pub fn prompt_permissions() {
        unsafe {
            if !AXIsProcessTrusted() {
                let keys = [kAXTrustedCheckOptionPrompt as *const c_void];
                let values = [kCFBooleanTrue];
                let dict = CFDictionaryCreate(
                    std::ptr::null(),
                    keys.as_ptr(),
                    values.as_ptr(),
                    1,
                    &kCFTypeDictionaryKeyCallBacks,
                    &kCFTypeDictionaryValueCallBacks,
                );
                let _trusted = AXIsProcessTrustedWithOptions(dict);
                if !dict.is_null() {
                    CFRelease(dict as CFTypeRef);
                }
            }
            if !CGPreflightListenEventAccess() {
                let _ = CGRequestListenEventAccess();
            }
        }
    }

    fn normalize_point(pt: CGPoint) -> (f64, f64) {
        let bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
        let w = bounds.size.width.max(1.0);
        let h = bounds.size.height.max(1.0);
        (
            ((pt.x - bounds.origin.x) / w).clamp(0.0, 1.0),
            ((pt.y - bounds.origin.y) / h).clamp(0.0, 1.0),
        )
    }

    /// Polls global cursor position & mouse button state so eye tracking and mouse clicks work
    /// even before Input Monitoring permission is granted.
    pub fn run_cursor_tracker(app: AppHandle) {
        let mut last_x = -1.0_f64;
        let mut last_y = -1.0_f64;
        let mut prev_left = false;
        let mut prev_right = false;
        loop {
            std::thread::sleep(Duration::from_millis(16));
            let event = unsafe { CGEventCreate(std::ptr::null()) };
            if !event.is_null() {
                let pt = unsafe { CGEventGetLocation(event) };
                unsafe { CFRelease(event as CFTypeRef) };
                let (nx, ny) = normalize_point(pt);
                if (nx - last_x).abs() > 0.002 || (ny - last_y).abs() > 0.002 {
                    last_x = nx;
                    last_y = ny;
                    emit_if_unfocused(&app, PianoInputEvent::MouseMove { nx, ny });
                }
            }

            if !super::is_global_hook_active() {
                let left = unsafe {
                    CGEventSourceButtonState(
                        K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE,
                        K_CG_MOUSE_BUTTON_LEFT,
                    )
                };
                let right = unsafe {
                    CGEventSourceButtonState(
                        K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE,
                        K_CG_MOUSE_BUTTON_RIGHT,
                    )
                };
                if left && !prev_left {
                    emit_if_unfocused(&app, PianoInputEvent::MouseDown { button: "left".into() });
                }
                if right && !prev_right {
                    emit_if_unfocused(&app, PianoInputEvent::MouseDown { button: "right".into() });
                }
                prev_left = left;
                prev_right = right;
            }
        }
    }

    extern "C" fn callback(
        _proxy: CGEventTapProxy,
        event_type: u32,
        event: CGEventRef,
        _user_info: *mut c_void,
    ) -> CGEventRef {
        if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
            || event_type == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
        {
            unsafe {
                if !TAP_PORT.is_null() {
                    CGEventTapEnable(TAP_PORT, true);
                }
            }
            return event;
        }

        if let Some(app) = APP_HANDLE.get() {
            match event_type {
                K_CG_EVENT_KEY_DOWN => {
                    let repeat = unsafe {
                        CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_AUTOREPEAT) != 0
                    };
                    if !repeat {
                        let keycode = unsafe {
                            CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE)
                        };
                        emit_keydown_dedup(
                            app,
                            format!("Key{}", keycode),
                            format!("MacKey{}", keycode),
                        );
                    }
                }
                K_CG_EVENT_LEFT_MOUSE_DOWN => {
                    emit_if_unfocused(
                        app,
                        PianoInputEvent::MouseDown {
                            button: "left".into(),
                        },
                    );
                }
                K_CG_EVENT_RIGHT_MOUSE_DOWN => {
                    emit_if_unfocused(
                        app,
                        PianoInputEvent::MouseDown {
                            button: "right".into(),
                        },
                    );
                }
                K_CG_EVENT_MOUSE_MOVED
                | K_CG_EVENT_LEFT_MOUSE_DRAGGED
                | K_CG_EVENT_RIGHT_MOUSE_DRAGGED => {
                    let pt = unsafe { CGEventGetLocation(event) };
                    let (nx, ny) = normalize_point(pt);
                    emit_if_unfocused(app, PianoInputEvent::MouseMove { nx, ny });
                }
                _ => {}
            }
        }
        event
    }

    extern "C" fn hid_input_callback(
        _context: *mut c_void,
        _result: IOReturn,
        _sender: *mut c_void,
        value: IOHIDValueRef,
    ) {
        if value.is_null() {
            return;
        }
        unsafe {
            let elem = IOHIDValueGetElement(value);
            if elem.is_null() {
                return;
            }
            if IOHIDElementGetUsagePage(elem) != K_HID_PAGE_KEYBOARD_OR_KEYPAD {
                return;
            }
            let usage = IOHIDElementGetUsage(elem);
            if !(0x04..=0xE7).contains(&usage) {
                return;
            }
            if IOHIDValueGetIntegerValue(value) != 0 {
                if let Some(app) = HID_APP_HANDLE.get() {
                    emit_keydown_dedup(
                        app,
                        format!("Hid{}", usage),
                        format!("HidUsage{}", usage),
                    );
                }
            }
        }
    }

    unsafe fn cf_string_from_str(s: &str) -> CFStringRef {
        CFStringCreateWithBytes(
            std::ptr::null(),
            s.as_ptr(),
            s.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
            0,
        )
    }

    unsafe fn make_hid_matching_dict(usage_page: i32, usage: i32) -> CFDictionaryRef {
        let k_page = cf_string_from_str("DeviceUsagePage");
        let k_usage = cf_string_from_str("DeviceUsage");
        let v_page = CFNumberCreate(
            std::ptr::null(),
            K_CF_NUMBER_SINT32_TYPE,
            &usage_page as *const i32 as *const c_void,
        );
        let v_usage = CFNumberCreate(
            std::ptr::null(),
            K_CF_NUMBER_SINT32_TYPE,
            &usage as *const i32 as *const c_void,
        );
        let keys = [k_page as *const c_void, k_usage as *const c_void];
        let vals = [v_page, v_usage];
        let dict = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            vals.as_ptr(),
            2,
            &kCFTypeDictionaryKeyCallBacks as *const c_void,
            &kCFTypeDictionaryValueCallBacks as *const c_void,
        );
        if !k_page.is_null() {
            CFRelease(k_page);
        }
        if !k_usage.is_null() {
            CFRelease(k_usage);
        }
        if !v_page.is_null() {
            CFRelease(v_page);
        }
        if !v_usage.is_null() {
            CFRelease(v_usage);
        }
        dict
    }

    unsafe fn start_hid_keyboard_listener(rl: CFRunLoopRef) -> IOHIDManagerRef {
        let mgr = IOHIDManagerCreate(std::ptr::null(), K_IO_HID_OPTIONS_TYPE_NONE);
        if mgr.is_null() {
            return std::ptr::null_mut();
        }
        let d_kb = make_hid_matching_dict(K_HID_PAGE_GENERIC_DESKTOP, K_HID_USAGE_GD_KEYBOARD);
        let d_kp = make_hid_matching_dict(K_HID_PAGE_GENERIC_DESKTOP, K_HID_USAGE_GD_KEYPAD);
        if !d_kb.is_null() && !d_kp.is_null() {
            let dicts = [d_kb as *const c_void, d_kp as *const c_void];
            let arr = CFArrayCreate(
                std::ptr::null(),
                dicts.as_ptr(),
                2,
                &kCFTypeArrayCallBacks as *const c_void,
            );
            if !arr.is_null() {
                IOHIDManagerSetDeviceMatchingMultiple(mgr, arr);
                CFRelease(arr);
            }
        }
        if !d_kb.is_null() {
            CFRelease(d_kb);
        }
        if !d_kp.is_null() {
            CFRelease(d_kp);
        }
        IOHIDManagerRegisterInputValueCallback(mgr, Some(hid_input_callback), std::ptr::null_mut());
        IOHIDManagerScheduleWithRunLoop(mgr, rl, kCFRunLoopCommonModes);
        let ret = IOHIDManagerOpen(mgr, K_IO_HID_OPTIONS_TYPE_NONE);
        if ret != K_IO_RETURN_SUCCESS {
            IOHIDManagerRegisterInputValueCallback(mgr, None, std::ptr::null_mut());
            IOHIDManagerUnscheduleFromRunLoop(mgr, rl, kCFRunLoopCommonModes);
            CFRelease(mgr as *const c_void);
            return std::ptr::null_mut();
        }
        mgr
    }

    pub fn run_hid_loop(app: AppHandle) {
        let _ = HID_APP_HANDLE.set(app.clone());
        unsafe {
            let rl = CFRunLoopGetCurrent();
            loop {
                if !CGPreflightListenEventAccess() {
                    HID_ACTIVE.store(false, Ordering::Relaxed);
                    update_hook_status(&app);
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }
                let mgr = start_hid_keyboard_listener(rl);
                if mgr.is_null() {
                    HID_ACTIVE.store(false, Ordering::Relaxed);
                    update_hook_status(&app);
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }
                HID_ACTIVE.store(true, Ordering::Relaxed);
                update_hook_status(&app);
                while CGPreflightListenEventAccess() {
                    if CFRunLoopRunInMode(kCFRunLoopDefaultMode, 2.0, 0)
                        == K_CF_RUN_LOOP_RUN_FINISHED
                    {
                        break;
                    }
                }
                HID_ACTIVE.store(false, Ordering::Relaxed);
                update_hook_status(&app);
                IOHIDManagerRegisterInputValueCallback(mgr, None, std::ptr::null_mut());
                IOHIDManagerUnscheduleFromRunLoop(mgr, rl, kCFRunLoopCommonModes);
                IOHIDManagerClose(mgr, K_IO_HID_OPTIONS_TYPE_NONE);
                CFRelease(mgr);
                std::thread::sleep(Duration::from_millis(500));
            }
        }
    }

    pub fn run(app: AppHandle) {
        let _ = APP_HANDLE.set(app.clone());
        cleanup_stale_tcc_on_adhoc_upgrade();
        prompt_permissions();

        let mouse_mask: u64 = (1 << K_CG_EVENT_LEFT_MOUSE_DOWN)
            | (1 << K_CG_EVENT_RIGHT_MOUSE_DOWN)
            | (1 << K_CG_EVENT_MOUSE_MOVED)
            | (1 << K_CG_EVENT_LEFT_MOUSE_DRAGGED)
            | (1 << K_CG_EVENT_RIGHT_MOUSE_DRAGGED);

        let full_mask: u64 = mouse_mask | (1 << K_CG_EVENT_KEY_DOWN);

        loop {
            unsafe {
                let ax_ok = AXIsProcessTrusted();
                let listen_ok = CGPreflightListenEventAccess();
                if !ax_ok && !listen_ok {
                    GLOBAL_HOOK_ACTIVE.store(false, Ordering::Relaxed);
                    let _ = tauri::Emitter::emit(&app, "piano-cat-hook-status", false);
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }

                let mut tap_has_kb = true;
                let mut tap = CGEventTapCreate(
                    K_CG_SESSION_EVENT_TAP,
                    K_CG_HEAD_INSERT_EVENT_TAP,
                    K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                    full_mask,
                    callback,
                    std::ptr::null_mut(),
                );
                if tap.is_null() {
                    tap = CGEventTapCreate(
                        K_CG_SESSION_EVENT_TAP,
                        K_CG_HEAD_INSERT_EVENT_TAP,
                        K_CG_EVENT_TAP_OPTION_DEFAULT,
                        full_mask,
                        callback,
                        std::ptr::null_mut(),
                    );
                }
                if tap.is_null() {
                    tap_has_kb = false;
                    tap = CGEventTapCreate(
                        K_CG_SESSION_EVENT_TAP,
                        K_CG_HEAD_INSERT_EVENT_TAP,
                        K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                        mouse_mask,
                        callback,
                        std::ptr::null_mut(),
                    );
                }
                if tap.is_null() {
                    TAP_HAS_KEYBOARD.store(false, Ordering::Relaxed);
                    update_hook_status(&app);
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }
                let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
                if source.is_null() {
                    CFRelease(tap as CFTypeRef);
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }
                TAP_PORT = tap;
                TAP_HAS_KEYBOARD.store(tap_has_kb, Ordering::Relaxed);
                update_hook_status(&app);
                let rl = CFRunLoopGetCurrent();
                CFRunLoopAddSource(rl, source, kCFRunLoopCommonModes);
                CGEventTapEnable(tap, true);
                CFRunLoopRun();
                TAP_HAS_KEYBOARD.store(false, Ordering::Relaxed);
                update_hook_status(&app);
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    }
}

#[cfg(windows)]
mod windows {
    use super::{emit_if_unfocused, PianoInputEvent, GLOBAL_HOOK_ACTIVE};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::OnceLock;
    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, GetSystemMetrics, SetWindowsHookExW, KBDLLHOOKSTRUCT, MSG,
        MSLLHOOKSTRUCT, SM_CXSCREEN, SM_CYSCREEN, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN,
        WM_LBUTTONDOWN, WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_SYSKEYDOWN,
    };

    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static LAST_VK: AtomicU32 = AtomicU32::new(0);

    unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 && (wparam as u32 == WM_KEYDOWN || wparam as u32 == WM_SYSKEYDOWN) {
            let kb = &*(lparam as *const KBDLLHOOKSTRUCT);
            let prev = LAST_VK.swap(kb.vkCode, Ordering::Relaxed);
            if prev != kb.vkCode {
                if let Some(app) = APP_HANDLE.get() {
                    emit_if_unfocused(
                        app,
                        PianoInputEvent::KeyDown {
                            key: format!("VK_{}", kb.vkCode),
                            code: format!("WinVK{}", kb.vkCode),
                            repeat: false,
                        },
                    );
                }
            }
        } else if code >= 0 {
            LAST_VK.store(0, Ordering::Relaxed);
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            if let Some(app) = APP_HANDLE.get() {
                let msg = wparam as u32;
                match msg {
                    WM_LBUTTONDOWN => {
                        emit_if_unfocused(
                            app,
                            PianoInputEvent::MouseDown {
                                button: "left".into(),
                            },
                        );
                    }
                    WM_RBUTTONDOWN => {
                        emit_if_unfocused(
                            app,
                            PianoInputEvent::MouseDown {
                                button: "right".into(),
                            },
                        );
                    }
                    WM_MOUSEMOVE => {
                        let ms = &*(lparam as *const MSLLHOOKSTRUCT);
                        let sw = (GetSystemMetrics(SM_CXSCREEN) as f64).max(1.0);
                        let sh = (GetSystemMetrics(SM_CYSCREEN) as f64).max(1.0);
                        emit_if_unfocused(
                            app,
                            PianoInputEvent::MouseMove {
                                nx: (ms.pt.x as f64 / sw).clamp(0.0, 1.0),
                                ny: (ms.pt.y as f64 / sh).clamp(0.0, 1.0),
                            },
                        );
                    }
                    _ => {}
                }
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    pub fn run(app: AppHandle) {
        let _ = APP_HANDLE.set(app);
        unsafe {
            let _kb = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), std::ptr::null_mut(), 0);
            let _ms = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), std::ptr::null_mut(), 0);
            GLOBAL_HOOK_ACTIVE.store(true, Ordering::Relaxed);
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {}
        }
    }
}

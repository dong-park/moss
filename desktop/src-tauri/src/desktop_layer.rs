#[cfg(not(target_os = "macos"))]
use tauri::WebviewWindow;

pub const HIT_RECT_PADDING_PX: f64 = 10.0;

pub fn debug_hit_test_enabled() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| {
        std::env::var("MOSS_DEBUG_HIT_TEST").is_ok_and(|v| v == "1")
    })
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize)]
pub struct HitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopHitRegionsPayload {
    pub rects: Vec<HitRect>,
    pub capture_all: bool,
}

impl Default for DesktopHitRegionsPayload {
    fn default() -> Self {
        Self {
            rects: Vec::new(),
            capture_all: true,
        }
    }
}

/// Converts a global AppKit cursor point (bottom-left origin) into DOM client coordinates
/// (top-left origin) relative to `frame`. Returns `None` if outside the window frame.
pub fn appkit_point_to_dom(
    mouse_x: f64,
    mouse_y: f64,
    frame_x: f64,
    frame_y: f64,
    frame_w: f64,
    frame_h: f64,
) -> Option<(f64, f64)> {
    if frame_w <= 0.0 || frame_h <= 0.0 {
        return None;
    }
    let dom_x = mouse_x - frame_x;
    let dom_y = (frame_y + frame_h) - mouse_y;
    if (0.0..=frame_w).contains(&dom_x) && (0.0..=frame_h).contains(&dom_y) {
        Some((dom_x, dom_y))
    } else {
        None
    }
}

/// Returns `true` if `(x, y)` lands inside any positive-area rect expanded by `padding`.
pub fn point_hits_any_rect(x: f64, y: f64, rects: &[HitRect], padding: f64) -> bool {
    rects.iter().any(|r| {
        r.width > 0.0
            && r.height > 0.0
            && x >= r.x - padding
            && x <= r.x + r.width + padding
            && y >= r.y - padding
            && y <= r.y + r.height + padding
    })
}

/// Decides whether the transparent desktop overlay should capture mouse events (`ignoresMouseEvents = false`)
/// or pass them through to Finder / Desktop underneath (`ignoresMouseEvents = true`).
pub fn should_capture_pointer(
    cursor_in_window: Option<(f64, f64)>,
    payload: &DesktopHitRegionsPayload,
    option_pressed: bool,
    mouse_button_down: bool,
    currently_capturing: bool,
) -> bool {
    if payload.capture_all {
        return true;
    }
    if mouse_button_down {
        return currently_capturing;
    }
    let Some((cx, cy)) = cursor_in_window else {
        return false;
    };
    if option_pressed {
        return true;
    }
    point_hits_any_rect(cx, cy, &payload.rects, HIT_RECT_PADDING_PX)
}

/// Returns the macOS window level for the desktop sticky-note overlay.
///
/// Sits immediately above Finder's desktop icon window (`kCGDesktopIconWindowLevel`,
/// empirically `-2147483603`) so sticky notes receive clicks and right-clicks on the
/// desktop without requiring Accessibility permissions, while remaining strictly below
/// all normal application windows (`kCGNormalWindowLevel` = `0`).
#[cfg(target_os = "macos")]
pub fn desktop_window_level() -> i32 {
    use objc2_core_graphics::{CGWindowLevelForKey, CGWindowLevelKey};
    CGWindowLevelForKey(CGWindowLevelKey::DesktopIconWindowLevelKey) + 1
}

#[cfg(not(target_os = "macos"))]
pub fn desktop_window_level() -> i32 {
    0
}

#[cfg(target_os = "macos")]
mod macos {
    use super::{
        appkit_point_to_dom, desktop_window_level, should_capture_pointer, DesktopHitRegionsPayload,
    };
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSApplicationDidChangeScreenParametersNotification, NSColor, NSEvent, NSEventMask,
        NSScreen, NSWindow, NSWindowCollectionBehavior, NSWindowLevel,
    };
    use objc2_core_graphics::{CGEventFlags, CGEventSource, CGEventSourceStateID};
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue, NSRect};
    use std::ptr::NonNull;
    use std::sync::Arc;
    use std::time::Duration;
    use tauri::WebviewWindow;

    pub fn desktop_collection_behavior() -> NSWindowCollectionBehavior {
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle
    }

    fn primary_visible_frame(mtm: MainThreadMarker) -> Option<NSRect> {
        NSScreen::screens(mtm)
            .firstObject()
            .or_else(|| NSScreen::mainScreen(mtm))
            .map(|screen| screen.visibleFrame())
    }

    fn with_ns_window<F>(window: &WebviewWindow, f: F) -> tauri::Result<()>
    where
        F: FnOnce(&NSWindow, MainThreadMarker) + Send + 'static,
    {
        if let Some(mtm) = MainThreadMarker::new() {
            let raw = window.ns_window()? as *mut NSWindow;
            if !raw.is_null() {
                // SAFETY: `raw` is a valid `NSWindow` pointer owned by Tauri on the main thread.
                let ns_window = unsafe { &*raw };
                f(ns_window, mtm);
            }
            return Ok(());
        }

        let win_clone = window.clone();
        window.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            if let Ok(ptr) = win_clone.ns_window() {
                let raw = ptr as *mut NSWindow;
                if !raw.is_null() {
                    // SAFETY: `raw` is a valid `NSWindow` pointer owned by Tauri on the main thread.
                    let ns_window = unsafe { &*raw };
                    f(ns_window, mtm);
                }
            }
        })
    }

    pub fn configure_desktop_window(window: &WebviewWindow) -> tauri::Result<()> {
        with_ns_window(window, |ns_window, mtm| {
            ns_window.setLevel(desktop_window_level() as NSWindowLevel);
            ns_window.setCollectionBehavior(desktop_collection_behavior());
            ns_window.setOpaque(false);
            ns_window.setBackgroundColor(Some(&NSColor::clearColor()));
            ns_window.setHasShadow(false);
            ns_window.invalidateShadow();
            ns_window.setHidesOnDeactivate(false);
            if let Some(frame) = primary_visible_frame(mtm) {
                ns_window.setFrame_display(frame, true);
            }
            ns_window.orderBack(None);
        })
    }

    pub fn sync_desktop_window_frame(window: &WebviewWindow) -> tauri::Result<()> {
        with_ns_window(window, |ns_window, mtm| {
            ns_window.setLevel(desktop_window_level() as NSWindowLevel);
            if let Some(frame) = primary_visible_frame(mtm) {
                ns_window.setFrame_display(frame, true);
            }
        })
    }

    pub fn focus_desktop_window(window: &WebviewWindow) -> tauri::Result<()> {
        let _ = window.set_focus();
        with_ns_window(window, |ns_window, _mtm| {
            ns_window.setLevel(desktop_window_level() as NSWindowLevel);
            ns_window.makeKeyWindow();
        })
    }

    pub fn apply_desktop_pointer_policy(
        window: &WebviewWindow,
        payload: DesktopHitRegionsPayload,
    ) -> tauri::Result<()> {
        with_ns_window(window, move |ns_window, _mtm| {
            let frame = ns_window.frame();
            let mouse = NSEvent::mouseLocation();
            let cursor_in_window = appkit_point_to_dom(
                mouse.x,
                mouse.y,
                frame.origin.x,
                frame.origin.y,
                frame.size.width,
                frame.size.height,
            );
            let option_pressed =
                CGEventSource::flags_state(CGEventSourceStateID::CombinedSessionState)
                    .contains(CGEventFlags::MaskAlternate);
            let mouse_button_down = NSEvent::pressedMouseButtons() != 0;
            let currently_capturing = !ns_window.ignoresMouseEvents();
            let want_capture = should_capture_pointer(
                cursor_in_window,
                &payload,
                option_pressed,
                mouse_button_down,
                currently_capturing,
            );
            let want_ignore = !want_capture;
            if ns_window.ignoresMouseEvents() != want_ignore {
                ns_window.setIgnoresMouseEvents(want_ignore);
                if super::debug_hit_test_enabled() {
                    eprintln!(
                        "[moss-hit] setIgnoresMouseEvents({want_ignore}) cursor={cursor_in_window:?} option={option_pressed} rects={} capture_all={}",
                        payload.rects.len(),
                        payload.capture_all
                    );
                }
            }
        })
    }

    pub fn register_pointer_monitors<F>(on_change: F)
    where
        F: Fn() + Send + Sync + 'static,
    {
        let cb = Arc::new(on_change);
        let mask = NSEventMask::MouseMoved
            | NSEventMask::FlagsChanged
            | NSEventMask::LeftMouseUp
            | NSEventMask::RightMouseUp;

        let global_cb = Arc::clone(&cb);
        let global_block = RcBlock::new(move |_event: NonNull<NSEvent>| {
            global_cb();
        });
        if let Some(monitor) =
            NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global_block)
        {
            std::mem::forget(monitor);
        }

        let local_cb = Arc::clone(&cb);
        let local_block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            local_cb();
            event.as_ptr()
        });
        // SAFETY: `local_block` returns the untouched non-null `event` pointer back to AppKit.
        if let Some(monitor) =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local_block) }
        {
            std::mem::forget(monitor);
        }

        // Low-overhead 30Hz fallback poll to recover from missed global events or focus switches.
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(33));
            cb();
        });
    }

    pub fn register_screen_change_observer<F>(on_change: F)
    where
        F: Fn() + 'static,
    {
        let center = NSNotificationCenter::defaultCenter();
        let queue = NSOperationQueue::mainQueue();
        let block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
            on_change();
        });

        // SAFETY: Passing a static notification name, `None` object filter, main queue, and
        // a valid `RcBlock` retained by the returned observer token.
        let observer = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSApplicationDidChangeScreenParametersNotification),
                None,
                Some(&queue),
                &block,
            )
        };
        // Keep observer registered for the lifetime of the application process.
        std::mem::forget(observer);
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use objc2_core_graphics::{
            kCGDesktopIconWindowLevel, kCGDesktopWindowLevel, kCGNormalWindowLevel,
        };

        #[test]
        fn desktop_window_level_sits_above_finder_desktop_and_below_normal_windows() {
            let level = desktop_window_level();
            assert_eq!(level, kCGDesktopIconWindowLevel + 1);
            assert!(level > kCGDesktopWindowLevel);
            assert!(level > kCGDesktopIconWindowLevel);
            assert!(level < kCGNormalWindowLevel);
        }

        #[test]
        fn desktop_collection_behavior_has_required_flags() {
            let behavior = desktop_collection_behavior();
            assert!(behavior.contains(NSWindowCollectionBehavior::CanJoinAllSpaces));
            assert!(behavior.contains(NSWindowCollectionBehavior::Stationary));
            assert!(behavior.contains(NSWindowCollectionBehavior::IgnoresCycle));
            assert!(!behavior.contains(NSWindowCollectionBehavior::MoveToActiveSpace));
        }
    }
}

#[cfg(target_os = "macos")]
pub use macos::{
    apply_desktop_pointer_policy, configure_desktop_window, focus_desktop_window,
    register_pointer_monitors, register_screen_change_observer, sync_desktop_window_frame,
};

#[cfg(not(target_os = "macos"))]
pub fn configure_desktop_window(window: &WebviewWindow) -> tauri::Result<()> {
    window.show()
}

#[cfg(not(target_os = "macos"))]
pub fn sync_desktop_window_frame(_window: &WebviewWindow) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn focus_desktop_window(window: &WebviewWindow) -> tauri::Result<()> {
    window.set_focus()
}

#[cfg(not(target_os = "macos"))]
pub fn apply_desktop_pointer_policy(
    _window: &WebviewWindow,
    _payload: DesktopHitRegionsPayload,
) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn register_pointer_monitors<F>(_on_change: F)
where
    F: Fn() + Send + Sync + 'static,
{
}

#[cfg(not(target_os = "macos"))]
pub fn register_screen_change_observer<F>(_on_change: F)
where
    F: Fn() + 'static,
{
}

#[cfg(test)]
mod hit_tests {
    use super::*;

    fn sample_payload(capture_all: bool) -> DesktopHitRegionsPayload {
        DesktopHitRegionsPayload {
            rects: vec![HitRect {
                x: 100.0,
                y: 200.0,
                width: 240.0,
                height: 180.0,
            }],
            capture_all,
        }
    }

    #[test]
    fn appkit_point_to_dom_converts_top_left_and_handles_offsets_and_bounds() {
        // Primary monitor visibleFrame: origin=(0, 31), size=(1920, 1049)
        // Top-left of visibleFrame in AppKit is (0, 1080) -> DOM (0, 0)
        assert_eq!(
            appkit_point_to_dom(0.0, 1080.0, 0.0, 31.0, 1920.0, 1049.0),
            Some((0.0, 0.0))
        );
        // Bottom-right of visibleFrame in AppKit is (1920, 31) -> DOM (1920, 1049)
        assert_eq!(
            appkit_point_to_dom(1920.0, 31.0, 0.0, 31.0, 1920.0, 1049.0),
            Some((1920.0, 1049.0))
        );
        // Outside (e.g. menu bar or secondary monitor)
        assert_eq!(
            appkit_point_to_dom(500.0, 1090.0, 0.0, 31.0, 1920.0, 1049.0),
            None
        );
        assert_eq!(
            appkit_point_to_dom(-10.0, 500.0, 0.0, 31.0, 1920.0, 1049.0),
            None
        );
        // Shifted multi-monitor frame
        assert_eq!(
            appkit_point_to_dom(2020.0, 700.0, 1920.0, 0.0, 1280.0, 800.0),
            Some((100.0, 100.0))
        );
    }

    #[test]
    fn point_hits_any_rect_respects_padding_and_ignores_empty_rects() {
        let rects = vec![
            HitRect {
                x: 100.0,
                y: 200.0,
                width: 240.0,
                height: 180.0,
            },
            HitRect {
                x: 500.0,
                y: 500.0,
                width: 0.0,
                height: 100.0,
            },
        ];

        assert!(point_hits_any_rect(150.0, 250.0, &rects, 10.0));
        assert!(point_hits_any_rect(90.0, 190.0, &rects, 10.0));
        assert!(!point_hits_any_rect(89.9, 190.0, &rects, 10.0));
        // Zero-width rect never matches
        assert!(!point_hits_any_rect(500.0, 520.0, &rects, 10.0));
    }

    #[test]
    fn should_capture_pointer_balances_finder_coexistence_and_option_override() {
        let payload = sample_payload(false);

        // Hovering over empty desktop passes through to Finder
        assert!(!should_capture_pointer(
            Some((50.0, 50.0)),
            &payload,
            false,
            false,
            false
        ));

        // Hovering over a sticky note captures immediately
        assert!(should_capture_pointer(
            Some((150.0, 250.0)),
            &payload,
            false,
            false,
            false
        ));

        // Holding Option on empty desktop captures so Option+RightClick opens palette
        assert!(should_capture_pointer(
            Some((50.0, 50.0)),
            &payload,
            true,
            false,
            false
        ));

        // Cursor outside desktop overlay never captures even with Option held
        assert!(!should_capture_pointer(None, &payload, true, false, false));

        // Finder drag passing over a sticky note keeps passing through
        assert!(!should_capture_pointer(
            Some((150.0, 250.0)),
            &payload,
            false,
            true,
            false
        ));

        // Moss sticky drag moving outside rect keeps capturing until mouse up
        assert!(should_capture_pointer(
            Some((50.0, 50.0)),
            &payload,
            false,
            true,
            true
        ));

        // Explicit capture_all (palette/modal open) captures everywhere
        let capture_all_payload = sample_payload(true);
        assert!(should_capture_pointer(
            Some((50.0, 50.0)),
            &capture_all_payload,
            false,
            false,
            false
        ));
    }
}

#[cfg(not(target_os = "macos"))]
use tauri::WebviewWindow;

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
    use super::desktop_window_level;
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSApplicationDidChangeScreenParametersNotification, NSColor, NSScreen, NSWindow,
        NSWindowCollectionBehavior, NSWindowLevel,
    };
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue, NSRect};
    use std::ptr::NonNull;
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
    configure_desktop_window, focus_desktop_window, register_screen_change_observer,
    sync_desktop_window_frame,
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
pub fn register_screen_change_observer<F>(_on_change: F)
where
    F: Fn() + 'static,
{
}

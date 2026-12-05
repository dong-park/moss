mod auth_loopback;
mod desktop_layer;
mod prefs;

use prefs::{DesktopPrefs, DesktopPrefsPatch};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::image::Image;
use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuBuilder, MenuItem, MenuItemBuilder,
    PredefinedMenuItem, SubmenuBuilder,
};
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_opener::OpenerExt;
use url::Url;

pub const DEFAULT_APP_URL: &str = "https://moss.dongpark.dev";
const APP_WINDOW_LABEL: &str = "app";
const DESKTOP_WINDOW_LABEL: &str = "desktop";

const APP_MENU_OPEN_SETTINGS: &str = "app_open_settings";
const APP_MENU_OPEN_APP: &str = "app_open_app";
const APP_MENU_NEW_NOTE: &str = "app_new_note";
const APP_MENU_DESKTOP_OVERLAY: &str = "app_desktop_overlay";
const APP_MENU_OPEN_PALETTE: &str = "app_open_palette";
const APP_MENU_ALWAYS_ON_TOP: &str = "app_always_on_top";
const APP_MENU_RELOAD: &str = "app_reload";
const APP_MENU_OPEN_IN_BROWSER: &str = "app_open_in_browser";

const TRAY_MENU_OPEN_APP: &str = "tray_open_app";
const TRAY_MENU_OPEN_SETTINGS: &str = "tray_open_settings";
const TRAY_MENU_DESKTOP_OVERLAY: &str = "tray_desktop_overlay";
const TRAY_MENU_OPEN_PALETTE: &str = "tray_open_palette";
const TRAY_MENU_NEW_NOTE: &str = "tray_new_note";
const TRAY_MENU_RELOAD: &str = "tray_reload";
const TRAY_MENU_OPEN_IN_BROWSER: &str = "tray_open_in_browser";
const TRAY_MENU_QUIT: &str = "tray_quit";

/// Pre-paint helper injected only in the Desktop overlay window.
///
/// Strictly checks `desktop=1` in the current URL so external pages (such as Google OAuth)
/// stay opaque and readable. Never overrides `--color-bg`, preserving opaque context menus,
/// dialogs, toasts, and resize handles in the Moss web app.
const DESKTOP_INIT_SCRIPT: &str = r#"
(function () {
  try {
    var params = new URLSearchParams(window.location.search);
    if (params.get("desktop") !== "1") {
      return;
    }
    document.documentElement.dataset.desktop = "1";
    document.documentElement.style.background = "transparent";
    var applyBody = function () {
      if (document.body) {
        document.body.style.background = "transparent";
      }
    };
    if (document.body) {
      applyBody();
    } else {
      document.addEventListener("DOMContentLoaded", applyBody, { once: true });
    }
  } catch (_) {}
})();
"#;

const APP_HOST_INIT_SCRIPT: &str = r#"
(function () {
  try {
    window.__MOSS_DESKTOP_HOST__ = true;
  } catch (_) {}
})();
"#;

const APP_HOST_OPEN_SETTINGS_INIT_SCRIPT: &str = r#"
(function () {
  try {
    window.__MOSS_DESKTOP_HOST__ = true;
    window.__MOSS_OPEN_DESKTOP_SETTINGS__ = true;
  } catch (_) {}
})();
"#;

const CREATE_NOTE_SCRIPT: &str = r#"
(function () {
  try {
    if (window.__mossDesktop && typeof window.__mossDesktop.createNote === "function") {
      window.__mossDesktop.createNote();
      return;
    }
    window.dispatchEvent(new CustomEvent("moss:create-note"));
  } catch (_) {}
})();
"#;

const OPEN_PALETTE_SCRIPT: &str = r#"
(function () {
  try {
    if (window.__mossDesktop && typeof window.__mossDesktop.openPalette === "function") {
      window.__mossDesktop.openPalette();
      return;
    }
    window.dispatchEvent(new CustomEvent("moss:open-palette"));
  } catch (_) {}
})();
"#;

const OPEN_DESKTOP_SETTINGS_SCRIPT: &str = r#"
(function () {
  try {
    window.dispatchEvent(new CustomEvent("moss:open-desktop-settings"));
  } catch (_) {}
})();
"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupMode {
    Both,
    WindowOnly,
    DesktopOnly,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupConfig {
    pub base_url: Url,
    pub mode: StartupMode,
}

struct MenuControls {
    app_desktop_overlay: CheckMenuItem<Wry>,
    tray_desktop_overlay: CheckMenuItem<Wry>,
    app_open_palette: MenuItem<Wry>,
    tray_open_palette: MenuItem<Wry>,
    app_always_on_top: CheckMenuItem<Wry>,
}

struct AppState {
    base_url: Url,
    configured_host: Option<String>,
    prefs_path: Mutex<Option<PathBuf>>,
    prefs: Mutex<DesktopPrefs>,
    hit_regions: Mutex<desktop_layer::DesktopHitRegionsPayload>,
    is_quitting: AtomicBool,
    auth_flow_gen: Arc<AtomicU64>,
    menu_controls: Mutex<Option<MenuControls>>,
}

/// Normalize `url` for the desktop overlay window (`simple=1&desktop=1`),
/// preserving existing path and unrelated query parameters.
pub fn url_for_desktop_window(mut url: Url) -> Url {
    let mut pairs: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| k != "desktop" && k != "simple")
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    pairs.push(("simple".to_string(), "1".to_string()));
    pairs.push(("desktop".to_string(), "1".to_string()));

    url.set_query(None);
    let mut serializer = url.query_pairs_mut();
    for (k, v) in pairs {
        serializer.append_pair(&k, &v);
    }
    drop(serializer);
    url
}

/// Normalize `url` for the normal Moss application window by stripping `desktop` and `simple`
/// query params while preserving existing path and unrelated query parameters.
pub fn url_for_app_window(mut url: Url) -> Url {
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| k != "desktop" && k != "simple")
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    url.set_query(None);
    if !pairs.is_empty() {
        let mut serializer = url.query_pairs_mut();
        for (k, v) in pairs {
            serializer.append_pair(&k, &v);
        }
    }
    url
}

/// Strip the `desktop` query parameter so URLs opened in an external browser do not
/// activate transparent desktop-overlay styling or hide browser chrome/toggles.
pub fn url_for_external_browser(mut url: Url) -> Url {
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| k != "desktop")
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    url.set_query(None);
    if !pairs.is_empty() {
        let mut serializer = url.query_pairs_mut();
        for (k, v) in pairs {
            serializer.append_pair(&k, &v);
        }
    }
    url
}

/// Parse `--url <URL>` or `--url=<URL>` from CLI arguments.
pub fn extract_cli_url<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut iter = args.into_iter().skip(1);
    while let Some(arg) = iter.next() {
        let s = arg.as_ref();
        if let Some(val) = s.strip_prefix("--url=") {
            if !val.trim().is_empty() {
                return Some(val.trim().to_string());
            }
        } else if s == "--url" {
            if let Some(next) = iter.next() {
                let val = next.as_ref().trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

/// Parse optional `--window`, `--desktop`, or `--mode=<both|desktop|window>` CLI override.
pub fn extract_cli_mode<I, S>(args: I) -> Option<StartupMode>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut iter = args.into_iter().skip(1);
    let mut resolved = None;
    while let Some(arg) = iter.next() {
        let s = arg.as_ref();
        match s {
            "--window" | "--mode=window" => resolved = Some(StartupMode::WindowOnly),
            "--desktop" | "--mode=desktop" => resolved = Some(StartupMode::DesktopOnly),
            "--mode=both" => resolved = Some(StartupMode::Both),
            "--mode" => {
                if let Some(next) = iter.next() {
                    match next.as_ref().trim() {
                        "window" => resolved = Some(StartupMode::WindowOnly),
                        "desktop" => resolved = Some(StartupMode::DesktopOnly),
                        "both" => resolved = Some(StartupMode::Both),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    resolved
}

fn infer_mode_from_url(url: &Url) -> StartupMode {
    let explicit_desktop_off = url
        .query_pairs()
        .any(|(k, v)| k == "desktop" && (v == "0" || v.eq_ignore_ascii_case("false")));
    if explicit_desktop_off {
        StartupMode::WindowOnly
    } else {
        StartupMode::Both
    }
}

/// Resolve base URL and initial [`StartupMode`] from CLI args and `MOSS_APP_URL`.
pub fn resolve_startup_config<I, S>(args: I, env_url: Option<&str>) -> StartupConfig
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let collected: Vec<String> = args.into_iter().map(|s| s.as_ref().to_string()).collect();

    let candidate = extract_cli_url(&collected)
        .or_else(|| {
            env_url
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(ToOwned::to_owned)
        })
        .unwrap_or_else(|| DEFAULT_APP_URL.to_string());

    let parsed = Url::parse(&candidate)
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https"))
        .unwrap_or_else(|| Url::parse(DEFAULT_APP_URL).expect("valid default URL"));

    let mode = extract_cli_mode(&collected).unwrap_or_else(|| infer_mode_from_url(&parsed));
    let base_url = url_for_app_window(parsed);

    StartupConfig { base_url, mode }
}

/// Resolve the base app URL with priority: CLI `--url` -> env `MOSS_APP_URL` -> default.
pub fn resolve_app_url<I, S>(args: I, env_url: Option<&str>) -> Url
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    resolve_startup_config(args, env_url).base_url
}

fn is_google_auth_host(host: &str) -> bool {
    host == "accounts.google.com"
        || host == "google.com"
        || host.ends_with(".google.com")
        || host.ends_with(".gstatic.com")
        || host.ends_with(".googleusercontent.com")
}

/// Returns true if navigation should stay inside the Moss webview window.
/// External http/https hosts (like link cards) return false so they open in the system browser.
pub fn should_stay_in_webview(url: &Url, configured_host: Option<&str>) -> bool {
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return true;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if let Some(app_host) = configured_host {
        if host.eq_ignore_ascii_case(app_host) {
            return true;
        }
    }
    host.eq_ignore_ascii_case("moss.dongpark.dev")
        || host.eq_ignore_ascii_case("localhost")
        || host == "127.0.0.1"
        || is_google_auth_host(&host.to_ascii_lowercase())
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn is_moss_origin(url: &Url, configured_host: Option<&str>) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    if is_google_auth_host(&host.to_ascii_lowercase()) {
        return false;
    }
    should_stay_in_webview(url, configured_host)
}

fn open_externally(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn app_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(APP_WINDOW_LABEL)
}

fn desktop_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(DESKTOP_WINDOW_LABEL)
}

fn refresh_desktop_pointer_policy(app: &AppHandle) {
    let Some(win) = desktop_window(app) else {
        return;
    };
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let payload = state
        .hit_regions
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let _ = desktop_layer::apply_desktop_pointer_policy(&win, payload);
}

#[tauri::command]
fn update_desktop_hit_regions(
    window: WebviewWindow,
    app: AppHandle,
    payload: desktop_layer::DesktopHitRegionsPayload,
) {
    if window.label() != DESKTOP_WINDOW_LABEL {
        return;
    }
    if desktop_layer::debug_hit_test_enabled() {
        eprintln!(
            "[moss-hit] update_desktop_hit_regions rects={} capture_all={}",
            payload.rects.len(),
            payload.capture_all
        );
    }
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut guard) = state.hit_regions.lock() {
            *guard = payload.clone();
        }
    }
    if let Some(win) = desktop_window(&app) {
        let _ = desktop_layer::apply_desktop_pointer_policy(&win, payload);
    }
}

#[tauri::command]
fn get_desktop_prefs(app: AppHandle) -> DesktopPrefs {
    app.try_state::<AppState>()
        .and_then(|s| s.prefs.lock().ok().map(|p| p.clone()))
        .unwrap_or_default()
}

#[tauri::command]
fn update_desktop_prefs(app: AppHandle, patch: DesktopPrefsPatch) -> Result<DesktopPrefs, String> {
    apply_prefs_update(&app, patch)
}

#[tauri::command]
fn open_desktop_palette(app: AppHandle) {
    trigger_open_palette(&app);
}

#[tauri::command]
async fn start_browser_google_auth(app: AppHandle, origin: String) -> Result<String, String> {
    let parsed = Url::parse(&origin).map_err(|_| "invalid origin".to_string())?;
    let (configured_host, cancel_gen) = {
        let state = app
            .try_state::<AppState>()
            .ok_or_else(|| "application state unavailable".to_string())?;
        (state.configured_host.clone(), Arc::clone(&state.auth_flow_gen))
    };
    if !is_moss_origin(&parsed, configured_host.as_deref()) {
        return Err("origin not allowed".to_string());
    }
    let app_for_task = app.clone();
    let token = tauri::async_runtime::spawn_blocking(move || {
        auth_loopback::start_browser_google_auth_blocking(app_for_task, parsed, cancel_gen)
    })
    .await
    .map_err(|e| format!("auth task failed: {e}"))??;
    let _ = open_app_window(&app, false);
    Ok(token)
}

fn sync_menu_controls(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let prefs = state.prefs.lock().map(|v| v.clone()).unwrap_or_default();
    let overlay_on = prefs.desktop_overlay_enabled || desktop_window(app).is_some();

    if let Ok(guard) = state.menu_controls.lock() {
        if let Some(controls) = guard.as_ref() {
            let _ = controls.app_desktop_overlay.set_checked(overlay_on);
            let _ = controls.tray_desktop_overlay.set_checked(overlay_on);
            let _ = controls.app_open_palette.set_enabled(overlay_on);
            let _ = controls.tray_open_palette.set_enabled(overlay_on);
            let _ = controls.app_always_on_top.set_checked(prefs.always_on_top);
        }
    };
}

fn notify_app_prefs_changed(app: &AppHandle, prefs: &DesktopPrefs) {
    let Some(win) = app_window(app) else {
        return;
    };
    if let Ok(json) = serde_json::to_string(prefs) {
        let script = format!(
            "try {{ window.dispatchEvent(new CustomEvent('moss:desktop-prefs-changed', {{ detail: {json} }})); }} catch (_) {{}}"
        );
        let _ = win.eval(&script);
    }
}

fn attach_navigation_handlers<'a, R: tauri::Runtime>(
    builder: WebviewWindowBuilder<'a, R, AppHandle<R>>,
    app: &AppHandle<R>,
    configured_host: Option<String>,
) -> WebviewWindowBuilder<'a, R, AppHandle<R>> {
    let nav_app = app.clone();
    let nav_host = configured_host;
    let new_win_app = app.clone();

    builder
        .on_navigation(move |target| {
            if should_stay_in_webview(target, nav_host.as_deref()) {
                true
            } else {
                if matches!(target.scheme(), "http" | "https") {
                    let _ = nav_app.opener().open_url(target.as_str(), None::<&str>);
                }
                false
            }
        })
        .on_new_window(move |target, _features| {
            if matches!(target.scheme(), "http" | "https") {
                let _ = new_win_app.opener().open_url(target.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
}

fn ensure_desktop_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(existing) = desktop_window(app) {
        let _ = existing.show();
        let _ = desktop_layer::sync_desktop_window_frame(&existing);
        refresh_desktop_pointer_policy(app);
        return Ok(existing);
    }

    let state = app.state::<AppState>();
    let target = url_for_desktop_window(state.base_url.clone());

    if let Ok(mut guard) = state.hit_regions.lock() {
        *guard = desktop_layer::DesktopHitRegionsPayload::default();
    }

    let builder = WebviewWindowBuilder::new(app, DESKTOP_WINDOW_LABEL, WebviewUrl::External(target))
        .title("Moss Desktop")
        .visible(false)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .accept_first_mouse(true)
        .initialization_script(DESKTOP_INIT_SCRIPT);

    let win = attach_navigation_handlers(builder, app, state.configured_host.clone()).build()?;

    let app_handle = app.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let quitting = app_handle
                .try_state::<AppState>()
                .is_some_and(|s| s.is_quitting.load(Ordering::Relaxed));
            if !quitting {
                api.prevent_close();
            }
        }
    });

    desktop_layer::configure_desktop_window(&win)?;
    let _ = desktop_layer::apply_desktop_pointer_policy(
        &win,
        desktop_layer::DesktopHitRegionsPayload::default(),
    );
    Ok(win)
}

fn destroy_desktop_window(app: &AppHandle) {
    if let Some(win) = desktop_window(app) {
        let _ = win.destroy();
    }
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut guard) = state.hit_regions.lock() {
            *guard = desktop_layer::DesktopHitRegionsPayload::default();
        }
    }
}

fn open_app_window(app: &AppHandle, open_settings_on_mount: bool) -> tauri::Result<WebviewWindow> {
    let state = app.state::<AppState>();
    let always_on_top = state
        .prefs
        .lock()
        .map(|p| p.always_on_top)
        .unwrap_or(false);

    if let Some(existing) = app_window(app) {
        let _ = existing.set_always_on_top(always_on_top);
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        if open_settings_on_mount {
            let _ = existing.eval(OPEN_DESKTOP_SETTINGS_SCRIPT);
        }
        return Ok(existing);
    }

    let target = url_for_app_window(state.base_url.clone());
    let init_script = if open_settings_on_mount {
        APP_HOST_OPEN_SETTINGS_INIT_SCRIPT
    } else {
        APP_HOST_INIT_SCRIPT
    };

    let builder = WebviewWindowBuilder::new(app, APP_WINDOW_LABEL, WebviewUrl::External(target))
        .title("Moss")
        .inner_size(1120.0, 760.0)
        .min_inner_size(640.0, 480.0)
        .resizable(true)
        .decorations(true)
        .transparent(false)
        .shadow(true)
        .always_on_top(always_on_top)
        .center()
        .initialization_script(init_script);

    let win = attach_navigation_handlers(builder, app, state.configured_host.clone()).build()?;

    let app_handle = app.clone();
    let win_clone = win.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let quitting = app_handle
                .try_state::<AppState>()
                .is_some_and(|s| s.is_quitting.load(Ordering::Relaxed));
            if !quitting {
                api.prevent_close();
                let _ = win_clone.hide();
            }
        }
    });

    let _ = win.show();
    let _ = win.set_focus();
    Ok(win)
}

fn apply_prefs_update(app: &AppHandle, patch: DesktopPrefsPatch) -> Result<DesktopPrefs, String> {
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| "application state unavailable".to_string())?;

    let (prev, next) = {
        let guard = state
            .prefs
            .lock()
            .map_err(|_| "failed to lock preferences".to_string())?;
        let mut updated = guard.clone();
        updated.apply_patch(&patch);
        (guard.clone(), updated)
    };

    if patch.launch_at_login.is_some() && next.launch_at_login != prev.launch_at_login {
        prefs::sync_launch_at_login(next.launch_at_login)?;
    }

    {
        let mut guard = state
            .prefs
            .lock()
            .map_err(|_| "failed to lock preferences".to_string())?;
        *guard = next.clone();
    }

    let saved_path = state
        .prefs_path
        .lock()
        .ok()
        .and_then(|g| g.clone());
    if let Some(path) = saved_path.as_ref() {
        prefs::save_prefs(path, &next)?;
    }

    if next.desktop_overlay_enabled {
        let _ = ensure_desktop_window(app);
    } else {
        destroy_desktop_window(app);
    }

    if let Some(app_win) = app_window(app) {
        let _ = app_win.set_always_on_top(next.always_on_top);
    }

    sync_menu_controls(app);
    notify_app_prefs_changed(app, &next);
    Ok(next)
}

fn trigger_new_note(app: &AppHandle) {
    if let Some(app_win) = app_window(app) {
        let focused = app_win.is_focused().unwrap_or(false);
        let visible = app_win.is_visible().unwrap_or(false);
        if focused || (visible && desktop_window(app).is_none()) {
            let _ = app_win.show();
            let _ = app_win.set_focus();
            let _ = app_win.eval(CREATE_NOTE_SCRIPT);
            return;
        }
    }

    if let Some(desk_win) = desktop_window(app) {
        let _ = desk_win.set_ignore_cursor_events(false);
        let _ = desk_win.show();
        let _ = desktop_layer::focus_desktop_window(&desk_win);
        let _ = desk_win.eval(CREATE_NOTE_SCRIPT);
        return;
    }

    if let Ok(app_win) = open_app_window(app, false) {
        let _ = app_win.eval(CREATE_NOTE_SCRIPT);
    }
}

fn trigger_open_palette(app: &AppHandle) {
    if desktop_window(app).is_none() {
        let _ = apply_prefs_update(
            app,
            DesktopPrefsPatch {
                desktop_overlay_enabled: Some(true),
                ..Default::default()
            },
        );
    }

    let Some(desk_win) = desktop_window(app) else {
        return;
    };

    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut guard) = state.hit_regions.lock() {
            guard.capture_all = true;
        }
    }
    let _ = desk_win.set_ignore_cursor_events(false);
    let _ = desk_win.show();
    let _ = desktop_layer::focus_desktop_window(&desk_win);
    let _ = desk_win.eval(OPEN_PALETTE_SCRIPT);
}

fn reload_from_app_menu(app: &AppHandle) {
    if let Some(app_win) = app_window(app) {
        if app_win.is_focused().unwrap_or(false) {
            let _ = app_win.eval("window.location.reload()");
            return;
        }
    }
    if let Some(desk_win) = desktop_window(app) {
        if desk_win.is_focused().unwrap_or(false) {
            let _ = desk_win.eval("window.location.reload()");
            return;
        }
    }
    if let Some(win) = app_window(app).or_else(|| desktop_window(app)) {
        let _ = win.eval("window.location.reload()");
    }
}

fn reload_all_from_tray(app: &AppHandle) {
    if let Some(app_win) = app_window(app) {
        let _ = app_win.eval("window.location.reload()");
    }
    if let Some(desk_win) = desktop_window(app) {
        let _ = desk_win.eval("window.location.reload()");
    }
}

fn open_current_in_browser(app: &AppHandle) {
    let url = app_window(app)
        .and_then(|w| w.url().ok())
        .or_else(|| desktop_window(app).and_then(|w| w.url().ok()))
        .unwrap_or_else(|| app.state::<AppState>().base_url.clone());
    let browser_url = url_for_external_browser(url);
    open_externally(app, &browser_url);
}

fn build_menus(
    app: &AppHandle,
    initial_prefs: &DesktopPrefs,
) -> tauri::Result<(Menu<Wry>, Menu<Wry>, MenuControls)> {
    let overlay_on = initial_prefs.desktop_overlay_enabled;

    let app_settings = MenuItemBuilder::with_id(APP_MENU_OPEN_SETTINGS, "설정…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;

    let app_submenu = SubmenuBuilder::new(app, "Moss")
        .about(None)
        .separator()
        .item(&app_settings)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let app_open_app = MenuItemBuilder::with_id(APP_MENU_OPEN_APP, "Moss 창 열기").build(app)?;
    let app_new_note = MenuItemBuilder::with_id(APP_MENU_NEW_NOTE, "새 메모 추가")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;

    let file_submenu = SubmenuBuilder::new(app, "파일")
        .item(&app_open_app)
        .item(&app_new_note)
        .build()?;

    // Edit menu is required on macOS so Cmd+C/V/X/A/Z work inside WKWebView.
    let edit_submenu = SubmenuBuilder::new(app, "편집")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let app_desktop_overlay =
        CheckMenuItemBuilder::with_id(APP_MENU_DESKTOP_OVERLAY, "바탕화면 메모 표시")
            .checked(overlay_on)
            .build(app)?;
    let app_open_palette =
        MenuItemBuilder::with_id(APP_MENU_OPEN_PALETTE, "메모 팔레트 열기 (⌥+우클릭)")
            .enabled(overlay_on)
            .build(app)?;
    let app_always_on_top =
        CheckMenuItemBuilder::with_id(APP_MENU_ALWAYS_ON_TOP, "창 항상 위에 고정")
            .checked(initial_prefs.always_on_top)
            .accelerator("CmdOrCtrl+Shift+T")
            .build(app)?;
    let app_reload = MenuItemBuilder::with_id(APP_MENU_RELOAD, "새로고침")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let app_open_browser =
        MenuItemBuilder::with_id(APP_MENU_OPEN_IN_BROWSER, "브라우저에서 열기").build(app)?;

    let view_submenu = SubmenuBuilder::new(app, "보기")
        .item(&app_desktop_overlay)
        .item(&app_open_palette)
        .item(&app_always_on_top)
        .separator()
        .item(&app_reload)
        .item(&app_open_browser)
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, "창")
        .minimize()
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .separator()
        .close_window()
        .build()?;

    let app_menu = MenuBuilder::new(app)
        .items(&[
            &app_submenu,
            &file_submenu,
            &edit_submenu,
            &view_submenu,
            &window_submenu,
        ])
        .build()?;

    let tray_open_app = MenuItemBuilder::with_id(TRAY_MENU_OPEN_APP, "Moss 열기").build(app)?;
    let tray_open_settings =
        MenuItemBuilder::with_id(TRAY_MENU_OPEN_SETTINGS, "설정…").build(app)?;
    let tray_desktop_overlay =
        CheckMenuItemBuilder::with_id(TRAY_MENU_DESKTOP_OVERLAY, "바탕화면 메모 표시")
            .checked(overlay_on)
            .build(app)?;
    let tray_open_palette =
        MenuItemBuilder::with_id(TRAY_MENU_OPEN_PALETTE, "메모 팔레트 열기 (⌥+우클릭)")
            .enabled(overlay_on)
            .build(app)?;
    let tray_new_note = MenuItemBuilder::with_id(TRAY_MENU_NEW_NOTE, "새 메모 추가").build(app)?;
    let tray_reload = MenuItemBuilder::with_id(TRAY_MENU_RELOAD, "새로고침").build(app)?;
    let tray_open_browser =
        MenuItemBuilder::with_id(TRAY_MENU_OPEN_IN_BROWSER, "브라우저에서 열기").build(app)?;
    let tray_quit = MenuItemBuilder::with_id(TRAY_MENU_QUIT, "종료").build(app)?;

    let tray_menu = MenuBuilder::new(app)
        .item(&tray_open_app)
        .item(&tray_open_settings)
        .separator()
        .item(&tray_desktop_overlay)
        .item(&tray_open_palette)
        .item(&tray_new_note)
        .separator()
        .item(&tray_reload)
        .item(&tray_open_browser)
        .separator()
        .item(&tray_quit)
        .build()?;

    let controls = MenuControls {
        app_desktop_overlay,
        tray_desktop_overlay,
        app_open_palette,
        tray_open_palette,
        app_always_on_top,
    };

    Ok((app_menu, tray_menu, controls))
}

pub fn resolve_windows_for_startup(mode: StartupMode, prefs: &DesktopPrefs) -> (bool, bool) {
    match mode {
        StartupMode::Both => {
            let spawn_desktop = prefs.desktop_overlay_enabled;
            let spawn_app = prefs.open_app_on_launch || !spawn_desktop;
            (spawn_app, spawn_desktop)
        }
        StartupMode::WindowOnly => (true, false),
        StartupMode::DesktopOnly => (false, true),
    }
}

pub fn run() {
    let startup = resolve_startup_config(
        std::env::args(),
        std::env::var("MOSS_APP_URL").ok().as_deref(),
    );
    let configured_host = startup.base_url.host_str().map(ToOwned::to_owned);
    let base_url = startup.base_url.clone();
    let startup_mode = startup.mode;

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            update_desktop_hit_regions,
            get_desktop_prefs,
            update_desktop_prefs,
            open_desktop_palette,
            start_browser_google_auth
        ])
        .manage(AppState {
            base_url,
            configured_host,
            prefs_path: Mutex::new(None),
            prefs: Mutex::new(DesktopPrefs::default()),
            hit_regions: Mutex::new(desktop_layer::DesktopHitRegionsPayload::default()),
            is_quitting: AtomicBool::new(false),
            auth_flow_gen: Arc::new(AtomicU64::new(0)),
            menu_controls: Mutex::new(None),
        })
        .setup(move |app| {
            let resolved_prefs_path = prefs::prefs_file_path(app.handle());
            let mut runtime_prefs = resolved_prefs_path
                .as_ref()
                .map(|p| prefs::load_prefs(p))
                .unwrap_or_default();

            let (spawn_app, spawn_desktop) =
                resolve_windows_for_startup(startup_mode, &runtime_prefs);
            if startup_mode == StartupMode::WindowOnly {
                runtime_prefs.desktop_overlay_enabled = false;
            } else if startup_mode == StartupMode::DesktopOnly {
                runtime_prefs.desktop_overlay_enabled = true;
            }

            {
                let state = app.state::<AppState>();
                if let Ok(mut guard) = state.prefs_path.lock() {
                    *guard = resolved_prefs_path;
                }
                if let Ok(mut guard) = state.prefs.lock() {
                    *guard = runtime_prefs.clone();
                };
            }

            let (app_menu, tray_menu, controls) = build_menus(app.handle(), &runtime_prefs)?;
            app.set_menu(app_menu)?;

            if let Ok(mut guard) = app.state::<AppState>().menu_controls.lock() {
                *guard = Some(controls);
            }

            let tray_icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
            TrayIconBuilder::with_id("moss-tray")
                .icon(tray_icon)
                .tooltip("Moss")
                .menu(&tray_menu)
                .show_menu_on_left_click(true)
                .build(app)?;

            if spawn_desktop {
                ensure_desktop_window(app.handle())?;
            }
            if spawn_app {
                open_app_window(app.handle(), false)?;
            }

            let observer_handle = app.handle().clone();
            desktop_layer::register_screen_change_observer(move || {
                if let Some(win) = desktop_window(&observer_handle) {
                    let _ = desktop_layer::sync_desktop_window_frame(&win);
                    refresh_desktop_pointer_policy(&observer_handle);
                }
            });

            let pointer_handle = app.handle().clone();
            desktop_layer::register_pointer_monitors(move || {
                refresh_desktop_pointer_policy(&pointer_handle);
            });

            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            APP_MENU_OPEN_APP | TRAY_MENU_OPEN_APP => {
                let _ = open_app_window(app, false);
            }
            APP_MENU_OPEN_SETTINGS | TRAY_MENU_OPEN_SETTINGS => {
                let _ = open_app_window(app, true);
            }
            APP_MENU_DESKTOP_OVERLAY | TRAY_MENU_DESKTOP_OVERLAY => {
                let currently_on = app
                    .try_state::<AppState>()
                    .and_then(|s| s.prefs.lock().ok().map(|p| p.desktop_overlay_enabled))
                    .unwrap_or_else(|| desktop_window(app).is_some());
                let _ = apply_prefs_update(
                    app,
                    DesktopPrefsPatch {
                        desktop_overlay_enabled: Some(!currently_on),
                        ..Default::default()
                    },
                );
            }
            APP_MENU_ALWAYS_ON_TOP => {
                let currently_on = app
                    .try_state::<AppState>()
                    .and_then(|s| s.prefs.lock().ok().map(|p| p.always_on_top))
                    .unwrap_or(false);
                let _ = apply_prefs_update(
                    app,
                    DesktopPrefsPatch {
                        always_on_top: Some(!currently_on),
                        ..Default::default()
                    },
                );
            }
            APP_MENU_NEW_NOTE | TRAY_MENU_NEW_NOTE => {
                trigger_new_note(app);
            }
            APP_MENU_OPEN_PALETTE | TRAY_MENU_OPEN_PALETTE => {
                trigger_open_palette(app);
            }
            APP_MENU_RELOAD => {
                reload_from_app_menu(app);
            }
            TRAY_MENU_RELOAD => {
                reload_all_from_tray(app);
            }
            APP_MENU_OPEN_IN_BROWSER | TRAY_MENU_OPEN_IN_BROWSER => {
                open_current_in_browser(app);
            }
            TRAY_MENU_QUIT => {
                if let Some(state) = app.try_state::<AppState>() {
                    state.is_quitting.store(true, Ordering::SeqCst);
                }
                app.exit(0);
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Moss desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.is_quitting.store(true, Ordering::SeqCst);
            }
        }
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            let _ = open_app_window(app_handle, false);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_url_starts_in_both_mode_with_clean_base_url() {
        let cfg = resolve_startup_config(["moss-desktop"], None);
        assert_eq!(cfg.mode, StartupMode::Both);
        assert_eq!(cfg.base_url.as_str(), "https://moss.dongpark.dev/");
    }

    #[test]
    fn env_url_sets_base_url_and_strips_desktop_and_simple_params() {
        let cfg = resolve_startup_config(
            ["moss-desktop"],
            Some("http://localhost:3099/b/board-1?simple=1&desktop=1&foo=bar"),
        );
        assert_eq!(cfg.mode, StartupMode::Both);
        assert_eq!(
            cfg.base_url.as_str(),
            "http://localhost:3099/b/board-1?foo=bar"
        );
    }

    #[test]
    fn url_for_app_and_desktop_window_preserve_path_and_unrelated_params() {
        let base = Url::parse("https://moss.dongpark.dev/b/abc?foo=bar&simple=1&desktop=1").unwrap();
        let app_url = url_for_app_window(base.clone());
        assert_eq!(app_url.as_str(), "https://moss.dongpark.dev/b/abc?foo=bar");

        let desktop_url = url_for_desktop_window(app_url);
        assert_eq!(
            desktop_url.as_str(),
            "https://moss.dongpark.dev/b/abc?foo=bar&simple=1&desktop=1"
        );
    }

    #[test]
    fn explicit_desktop_zero_in_url_starts_in_window_only_mode() {
        let cfg = resolve_startup_config(
            ["moss-desktop", "--url=http://localhost:3099/b/xyz?simple=1&desktop=0"],
            None,
        );
        assert_eq!(cfg.mode, StartupMode::WindowOnly);
        assert_eq!(cfg.base_url.as_str(), "http://localhost:3099/b/xyz");
    }

    #[test]
    fn cli_flags_select_window_only_desktop_only_or_both() {
        let win_cfg = resolve_startup_config(
            ["moss-desktop", "--window", "--url=https://moss.dongpark.dev/b/test-board"],
            None,
        );
        assert_eq!(win_cfg.mode, StartupMode::WindowOnly);

        let desk_cfg = resolve_startup_config(
            [
                "moss-desktop",
                "--mode=desktop",
                "--url=http://localhost:3099/b/test?desktop=0",
            ],
            None,
        );
        assert_eq!(desk_cfg.mode, StartupMode::DesktopOnly);

        let both_cfg = resolve_startup_config(["moss-desktop", "--mode", "both"], None);
        assert_eq!(both_cfg.mode, StartupMode::Both);
    }

    #[test]
    fn resolve_windows_for_startup_respects_mode_and_never_starts_with_zero_windows() {
        let both_on = DesktopPrefs {
            desktop_overlay_enabled: true,
            open_app_on_launch: true,
            ..Default::default()
        };
        assert_eq!(
            resolve_windows_for_startup(StartupMode::Both, &both_on),
            (true, true)
        );

        let quiet_desktop = DesktopPrefs {
            desktop_overlay_enabled: true,
            open_app_on_launch: false,
            ..Default::default()
        };
        assert_eq!(
            resolve_windows_for_startup(StartupMode::Both, &quiet_desktop),
            (false, true)
        );

        let both_off = DesktopPrefs {
            desktop_overlay_enabled: false,
            open_app_on_launch: false,
            ..Default::default()
        };
        assert_eq!(
            resolve_windows_for_startup(StartupMode::Both, &both_off),
            (true, false)
        );

        assert_eq!(
            resolve_windows_for_startup(StartupMode::WindowOnly, &both_on),
            (true, false)
        );
        assert_eq!(
            resolve_windows_for_startup(StartupMode::DesktopOnly, &both_on),
            (false, true)
        );
    }

    #[test]
    fn invalid_override_falls_back_to_default() {
        let resolved = resolve_app_url(["moss-desktop"], Some("not-a-valid-url"));
        assert_eq!(resolved.as_str(), "https://moss.dongpark.dev/");
    }

    #[test]
    fn external_links_open_outside_webview_while_moss_and_google_auth_stay() {
        assert!(should_stay_in_webview(
            &Url::parse("https://moss.dongpark.dev/b/123?simple=1&desktop=1").unwrap(),
            Some("moss.dongpark.dev")
        ));
        assert!(should_stay_in_webview(
            &Url::parse("http://localhost:3099/b/123").unwrap(),
            Some("localhost")
        ));
        assert!(should_stay_in_webview(
            &Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap(),
            Some("moss.dongpark.dev")
        ));
        assert!(!should_stay_in_webview(
            &Url::parse("https://example.com/article").unwrap(),
            Some("moss.dongpark.dev")
        ));
    }

    #[test]
    fn external_browser_url_strips_desktop_param_only() {
        let stripped = url_for_external_browser(
            Url::parse("https://moss.dongpark.dev/b/abc?simple=1&desktop=1&tab=notes").unwrap(),
        );
        assert_eq!(
            stripped.as_str(),
            "https://moss.dongpark.dev/b/abc?simple=1&tab=notes"
        );

        let only_desktop =
            url_for_external_browser(Url::parse("https://moss.dongpark.dev/?desktop=1").unwrap());
        assert_eq!(only_desktop.as_str(), "https://moss.dongpark.dev/");
    }

    #[test]
    fn google_auth_is_not_treated_as_moss_origin_for_mode_switch_url_preservation() {
        assert!(!is_moss_origin(
            &Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap(),
            Some("moss.dongpark.dev")
        ));
        assert!(is_moss_origin(
            &Url::parse("https://moss.dongpark.dev/b/board-1?simple=1&desktop=1").unwrap(),
            Some("moss.dongpark.dev")
        ));
    }
}

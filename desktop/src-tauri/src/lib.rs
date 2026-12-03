mod desktop_layer;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem,
    SubmenuBuilder,
};
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use tauri_plugin_opener::OpenerExt;
use url::Url;

pub const DEFAULT_APP_URL: &str = "https://moss.dongpark.dev/?simple=1&desktop=1";

const APP_MENU_NEW_NOTE: &str = "app_new_note";
const APP_MENU_DESKTOP_MODE: &str = "app_desktop_mode";
const APP_MENU_CLICK_THROUGH: &str = "app_click_through";
const APP_MENU_RELOAD: &str = "app_reload";
const APP_MENU_ALWAYS_ON_TOP: &str = "app_always_on_top";
const APP_MENU_OPEN_IN_BROWSER: &str = "app_open_in_browser";

const TRAY_MENU_NEW_NOTE: &str = "tray_new_note";
const TRAY_MENU_DESKTOP_MODE: &str = "tray_desktop_mode";
const TRAY_MENU_CLICK_THROUGH: &str = "tray_click_through";
const TRAY_MENU_RELOAD: &str = "tray_reload";
const TRAY_MENU_OPEN_IN_BROWSER: &str = "tray_open_in_browser";
const TRAY_MENU_QUIT: &str = "tray_quit";

/// Pre-paint helper injected only in Desktop mode.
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowMode {
    Desktop,
    Normal,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupConfig {
    pub url: Url,
    pub mode: WindowMode,
}

struct MenuControls {
    app_desktop_mode: CheckMenuItem<Wry>,
    tray_desktop_mode: CheckMenuItem<Wry>,
    app_click_through: CheckMenuItem<Wry>,
    tray_click_through: CheckMenuItem<Wry>,
    app_always_on_top: CheckMenuItem<Wry>,
}

struct AppState {
    base_url: Url,
    configured_host: Option<String>,
    mode: Mutex<WindowMode>,
    click_through: Mutex<bool>,
    always_on_top: Mutex<bool>,
    active_window_label: Mutex<String>,
    window_seq: AtomicU64,
    menu_controls: Mutex<Option<MenuControls>>,
}

/// If `url` does not already contain a `simple` query parameter, append `simple=1`.
/// Honors explicit `?simple=0` or `?simple=1` values if already present.
pub fn ensure_simple_param(mut url: Url) -> Url {
    let has_simple = url.query_pairs().any(|(k, _)| k == "simple");
    if !has_simple {
        url.query_pairs_mut().append_pair("simple", "1");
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

/// Normalize `url` for the requested [`WindowMode`].
///
/// - Preserves existing path and unrelated query parameters.
/// - Preserves explicit `simple` values (appends `simple=1` if missing).
/// - In [`WindowMode::Desktop`], sets `desktop=1`.
/// - In [`WindowMode::Normal`], removes any `desktop` parameter.
pub fn url_for_mode(url: Url, mode: WindowMode) -> Url {
    let mut url = ensure_simple_param(url);
    let mut pairs: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| k != "desktop")
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    if mode == WindowMode::Desktop {
        pairs.push(("desktop".to_string(), "1".to_string()));
    }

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

/// Parse optional `--window`, `--desktop`, or `--mode=<desktop|window>` CLI override.
pub fn extract_cli_mode<I, S>(args: I) -> Option<WindowMode>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut iter = args.into_iter().skip(1);
    let mut resolved = None;
    while let Some(arg) = iter.next() {
        let s = arg.as_ref();
        match s {
            "--window" | "--mode=window" => resolved = Some(WindowMode::Normal),
            "--desktop" | "--mode=desktop" => resolved = Some(WindowMode::Desktop),
            "--mode" => {
                if let Some(next) = iter.next() {
                    match next.as_ref().trim() {
                        "window" => resolved = Some(WindowMode::Normal),
                        "desktop" => resolved = Some(WindowMode::Desktop),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    resolved
}

fn infer_mode_from_url(url: &Url) -> WindowMode {
    let explicit_desktop_off = url
        .query_pairs()
        .any(|(k, v)| k == "desktop" && (v == "0" || v.eq_ignore_ascii_case("false")));
    if explicit_desktop_off {
        WindowMode::Normal
    } else {
        WindowMode::Desktop
    }
}

/// Resolve startup URL and initial [`WindowMode`] from CLI args and `MOSS_APP_URL`.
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
    let url = url_for_mode(parsed, mode);

    StartupConfig { url, mode }
}

/// Resolve the startup URL with priority: CLI `--url` -> env `MOSS_APP_URL` -> default.
pub fn resolve_app_url<I, S>(args: I, env_url: Option<&str>) -> Url
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    resolve_startup_config(args, env_url).url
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

fn is_moss_origin(url: &Url, configured_host: Option<&str>) -> bool {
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

fn active_window(app: &AppHandle) -> Option<WebviewWindow> {
    let label = app
        .try_state::<AppState>()
        .and_then(|s| s.active_window_label.lock().ok().map(|v| v.clone()))
        .unwrap_or_else(|| "main".to_string());
    app.get_webview_window(&label)
}

fn current_mode(app: &AppHandle) -> WindowMode {
    app.try_state::<AppState>()
        .and_then(|s| s.mode.lock().ok().map(|v| *v))
        .unwrap_or(WindowMode::Desktop)
}

fn sync_menu_controls(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let mode = state.mode.lock().map(|v| *v).unwrap_or(WindowMode::Desktop);
    let click_through = state.click_through.lock().map(|v| *v).unwrap_or(false);
    let always_on_top = state.always_on_top.lock().map(|v| *v).unwrap_or(false);

    let is_desktop = mode == WindowMode::Desktop;
    if let Ok(guard) = state.menu_controls.lock() {
        if let Some(controls) = guard.as_ref() {
            let _ = controls.app_desktop_mode.set_checked(is_desktop);
            let _ = controls.tray_desktop_mode.set_checked(is_desktop);

            let _ = controls
                .app_click_through
                .set_checked(is_desktop && click_through);
            let _ = controls
                .tray_click_through
                .set_checked(is_desktop && click_through);
            let _ = controls.app_click_through.set_enabled(is_desktop);
            let _ = controls.tray_click_through.set_enabled(is_desktop);

            let _ = controls
                .app_always_on_top
                .set_checked(!is_desktop && always_on_top);
            let _ = controls.app_always_on_top.set_enabled(!is_desktop);
        }
    };
}

fn build_webview_window(
    app: &AppHandle,
    label: &str,
    url: Url,
    mode: WindowMode,
) -> tauri::Result<WebviewWindow> {
    let configured_host = app
        .try_state::<AppState>()
        .and_then(|s| s.configured_host.clone())
        .or_else(|| url.host_str().map(ToOwned::to_owned));

    let nav_app = app.clone();
    let nav_host = configured_host.clone();
    let new_win_app = app.clone();

    let always_on_top = app
        .try_state::<AppState>()
        .and_then(|s| s.always_on_top.lock().ok().map(|v| *v))
        .unwrap_or(false);

    let click_through = app
        .try_state::<AppState>()
        .and_then(|s| s.click_through.lock().ok().map(|v| *v))
        .unwrap_or(false);

    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title("Moss")
        .on_navigation(move |target| {
            if should_stay_in_webview(target, nav_host.as_deref()) {
                true
            } else {
                open_externally(&nav_app, target);
                false
            }
        })
        .on_new_window(move |target, _features| {
            open_externally(&new_win_app, &target);
            NewWindowResponse::Deny
        });

    let win = match mode {
        WindowMode::Desktop => {
            let win = builder
                .visible(false)
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .resizable(false)
                .accept_first_mouse(true)
                .initialization_script(DESKTOP_INIT_SCRIPT)
                .build()?;
            desktop_layer::configure_desktop_window(&win)?;
            let _ = win.set_ignore_cursor_events(click_through);
            win
        }
        WindowMode::Normal => builder
            .inner_size(960.0, 680.0)
            .min_inner_size(360.0, 320.0)
            .resizable(true)
            .decorations(true)
            .transparent(false)
            .shadow(true)
            .always_on_top(always_on_top)
            .center()
            .build()?,
    };

    Ok(win)
}

pub fn create_main_window(app: &AppHandle, url: Url, mode: WindowMode) -> tauri::Result<()> {
    if let Some(existing) = active_window(app) {
        let _ = existing.show();
        match mode {
            WindowMode::Desktop => {
                let _ = desktop_layer::sync_desktop_window_frame(&existing);
            }
            WindowMode::Normal => {
                let _ = existing.set_focus();
            }
        }
        return Ok(());
    }

    let state = app.state::<AppState>();
    let seq = state.window_seq.fetch_add(1, Ordering::Relaxed);
    let label = if seq == 0 {
        "main".to_string()
    } else {
        format!("main-{seq}")
    };

    let target = url_for_mode(url, mode);
    build_webview_window(app, &label, target, mode)?;

    if let Ok(mut guard) = state.active_window_label.lock() {
        *guard = label;
    }
    sync_menu_controls(app);
    Ok(())
}

fn switch_window_mode(app: &AppHandle, next_mode: WindowMode) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    let prev_win = active_window(app);

    let current_url = prev_win
        .as_ref()
        .and_then(|w| w.url().ok())
        .filter(|u| is_moss_origin(u, state.configured_host.as_deref()))
        .unwrap_or_else(|| state.base_url.clone());

    let next_url = url_for_mode(current_url, next_mode);

    if let Ok(mut guard) = state.mode.lock() {
        *guard = next_mode;
    }
    // Always reset click-through when changing modes so Normal windows are never stuck click-through.
    if let Ok(mut guard) = state.click_through.lock() {
        *guard = false;
    }

    let seq = state.window_seq.fetch_add(1, Ordering::Relaxed);
    let next_label = format!("main-{seq}");
    build_webview_window(app, &next_label, next_url, next_mode)?;

    if let Ok(mut guard) = state.active_window_label.lock() {
        *guard = next_label;
    }

    if let Some(old) = prev_win {
        let _ = old.destroy();
    }

    sync_menu_controls(app);
    Ok(())
}

fn trigger_new_note(app: &AppHandle) {
    let mode = current_mode(app);

    if active_window(app).is_none() {
        let base_url = app.state::<AppState>().base_url.clone();
        let _ = create_main_window(app, base_url, mode);
    }

    let Some(win) = active_window(app) else {
        return;
    };

    if mode == WindowMode::Desktop {
        let state = app.state::<AppState>();
        let was_click_through = state
            .click_through
            .lock()
            .map(|mut guard| {
                let prev = *guard;
                *guard = false;
                prev
            })
            .unwrap_or(false);
        if was_click_through {
            let _ = win.set_ignore_cursor_events(false);
            sync_menu_controls(app);
        }
        let _ = win.show();
        let _ = desktop_layer::focus_desktop_window(&win);
    } else {
        let _ = win.show();
        let _ = win.set_focus();
    }

    let _ = win.eval(CREATE_NOTE_SCRIPT);
}

fn toggle_click_through(app: &AppHandle) {
    if current_mode(app) != WindowMode::Desktop {
        sync_menu_controls(app);
        return;
    }

    let state = app.state::<AppState>();
    let next = {
        let mut guard = state.click_through.lock().expect("click_through mutex");
        *guard = !*guard;
        *guard
    };

    if let Some(win) = active_window(app) {
        let _ = win.set_ignore_cursor_events(next);
    }
    sync_menu_controls(app);
}

fn toggle_always_on_top(app: &AppHandle) {
    // Guard against mutating the desktop overlay's window level.
    if current_mode(app) != WindowMode::Normal {
        sync_menu_controls(app);
        return;
    }

    let state = app.state::<AppState>();
    let next = {
        let mut guard = state.always_on_top.lock().expect("always_on_top mutex");
        *guard = !*guard;
        *guard
    };

    if let Some(win) = active_window(app) {
        let _ = win.set_always_on_top(next);
    }
    sync_menu_controls(app);
}

fn build_menus(
    app: &AppHandle,
    initial_mode: WindowMode,
) -> tauri::Result<(Menu<Wry>, Menu<Wry>, MenuControls)> {
    let is_desktop = initial_mode == WindowMode::Desktop;

    let app_submenu = SubmenuBuilder::new(app, "Moss")
        .about(None)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let app_new_note = MenuItemBuilder::with_id(APP_MENU_NEW_NOTE, "새 메모 추가")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;

    let file_submenu = SubmenuBuilder::new(app, "파일")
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

    let app_desktop_mode = CheckMenuItemBuilder::with_id(APP_MENU_DESKTOP_MODE, "바탕화면 모드")
        .checked(is_desktop)
        .build(app)?;
    let app_click_through =
        CheckMenuItemBuilder::with_id(APP_MENU_CLICK_THROUGH, "클릭 통과 (Finder 아이콘 조작)")
            .checked(false)
            .enabled(is_desktop)
            .build(app)?;
    let app_always_on_top =
        CheckMenuItemBuilder::with_id(APP_MENU_ALWAYS_ON_TOP, "항상 위에 고정")
            .checked(false)
            .enabled(!is_desktop)
            .accelerator("CmdOrCtrl+Shift+T")
            .build(app)?;
    let app_reload = MenuItemBuilder::with_id(APP_MENU_RELOAD, "새로고침")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let app_open_browser =
        MenuItemBuilder::with_id(APP_MENU_OPEN_IN_BROWSER, "브라우저에서 열기").build(app)?;

    let view_submenu = SubmenuBuilder::new(app, "보기")
        .item(&app_desktop_mode)
        .item(&app_click_through)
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

    let tray_new_note = MenuItemBuilder::with_id(TRAY_MENU_NEW_NOTE, "새 메모 추가").build(app)?;
    let tray_desktop_mode =
        CheckMenuItemBuilder::with_id(TRAY_MENU_DESKTOP_MODE, "바탕화면 모드")
            .checked(is_desktop)
            .build(app)?;
    let tray_click_through = CheckMenuItemBuilder::with_id(
        TRAY_MENU_CLICK_THROUGH,
        "클릭 통과 (Finder 아이콘 조작)",
    )
    .checked(false)
    .enabled(is_desktop)
    .build(app)?;
    let tray_reload = MenuItemBuilder::with_id(TRAY_MENU_RELOAD, "새로고침").build(app)?;
    let tray_open_browser =
        MenuItemBuilder::with_id(TRAY_MENU_OPEN_IN_BROWSER, "브라우저에서 열기").build(app)?;
    let tray_quit = MenuItemBuilder::with_id(TRAY_MENU_QUIT, "종료").build(app)?;

    let tray_menu = MenuBuilder::new(app)
        .item(&tray_new_note)
        .separator()
        .item(&tray_desktop_mode)
        .item(&tray_click_through)
        .separator()
        .item(&tray_reload)
        .item(&tray_open_browser)
        .separator()
        .item(&tray_quit)
        .build()?;

    let controls = MenuControls {
        app_desktop_mode,
        tray_desktop_mode,
        app_click_through,
        tray_click_through,
        app_always_on_top,
    };

    Ok((app_menu, tray_menu, controls))
}

pub fn run() {
    let startup = resolve_startup_config(
        std::env::args(),
        std::env::var("MOSS_APP_URL").ok().as_deref(),
    );
    let configured_host = startup.url.host_str().map(ToOwned::to_owned);
    let initial_url = startup.url.clone();
    let initial_mode = startup.mode;

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            base_url: initial_url.clone(),
            configured_host,
            mode: Mutex::new(initial_mode),
            click_through: Mutex::new(false),
            always_on_top: Mutex::new(false),
            active_window_label: Mutex::new("main".to_string()),
            window_seq: AtomicU64::new(0),
            menu_controls: Mutex::new(None),
        })
        .setup(move |app| {
            let (app_menu, tray_menu, controls) = build_menus(app.handle(), initial_mode)?;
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

            create_main_window(app.handle(), initial_url.clone(), initial_mode)?;

            let observer_handle = app.handle().clone();
            desktop_layer::register_screen_change_observer(move || {
                if current_mode(&observer_handle) == WindowMode::Desktop {
                    if let Some(win) = active_window(&observer_handle) {
                        let _ = desktop_layer::sync_desktop_window_frame(&win);
                    }
                }
            });

            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            APP_MENU_NEW_NOTE | TRAY_MENU_NEW_NOTE => {
                trigger_new_note(app);
            }
            APP_MENU_DESKTOP_MODE | TRAY_MENU_DESKTOP_MODE => {
                let next_mode = match current_mode(app) {
                    WindowMode::Desktop => WindowMode::Normal,
                    WindowMode::Normal => WindowMode::Desktop,
                };
                let _ = switch_window_mode(app, next_mode);
            }
            APP_MENU_CLICK_THROUGH | TRAY_MENU_CLICK_THROUGH => {
                toggle_click_through(app);
            }
            APP_MENU_ALWAYS_ON_TOP => {
                toggle_always_on_top(app);
            }
            APP_MENU_RELOAD | TRAY_MENU_RELOAD => {
                if let Some(win) = active_window(app) {
                    let _ = win.eval("window.location.reload()");
                }
            }
            APP_MENU_OPEN_IN_BROWSER | TRAY_MENU_OPEN_IN_BROWSER => {
                let url = active_window(app)
                    .and_then(|win| win.url().ok())
                    .unwrap_or_else(|| app.state::<AppState>().base_url.clone());
                let browser_url = url_for_external_browser(url);
                open_externally(app, &browser_url);
            }
            TRAY_MENU_QUIT => {
                app.exit(0);
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Moss desktop application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            let mode = current_mode(app_handle);
            let base = app_handle.state::<AppState>().base_url.clone();
            let _ = create_main_window(app_handle, base, mode);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_url_uses_production_simple_desktop_mode() {
        let cfg = resolve_startup_config(["moss-desktop"], None);
        assert_eq!(cfg.mode, WindowMode::Desktop);
        assert_eq!(
            cfg.url.as_str(),
            "https://moss.dongpark.dev/?simple=1&desktop=1"
        );
    }

    #[test]
    fn env_url_appends_simple_and_desktop_params_when_missing() {
        let cfg = resolve_startup_config(["moss-desktop"], Some("http://localhost:3099"));
        assert_eq!(cfg.mode, WindowMode::Desktop);
        assert_eq!(cfg.url.as_str(), "http://localhost:3099/?simple=1&desktop=1");
    }

    #[test]
    fn cli_url_overrides_env_url_and_preserves_explicit_simple_param() {
        let cfg = resolve_startup_config(
            ["moss-desktop", "--url", "http://localhost:3000/b/abc?simple=0"],
            Some("http://localhost:3099"),
        );
        assert_eq!(cfg.mode, WindowMode::Desktop);
        assert_eq!(
            cfg.url.as_str(),
            "http://localhost:3000/b/abc?simple=0&desktop=1"
        );
    }

    #[test]
    fn explicit_desktop_zero_in_url_starts_in_normal_window_mode() {
        let cfg = resolve_startup_config(
            ["moss-desktop", "--url=http://localhost:3099/b/xyz?simple=1&desktop=0"],
            None,
        );
        assert_eq!(cfg.mode, WindowMode::Normal);
        assert_eq!(cfg.url.as_str(), "http://localhost:3099/b/xyz?simple=1");
    }

    #[test]
    fn cli_window_flag_starts_in_normal_window_mode_and_strips_desktop_param() {
        let cfg = resolve_startup_config(
            [
                "moss-desktop",
                "--window",
                "--url=https://moss.dongpark.dev/b/test-board?simple=1&desktop=1",
            ],
            None,
        );
        assert_eq!(cfg.mode, WindowMode::Normal);
        assert_eq!(
            cfg.url.as_str(),
            "https://moss.dongpark.dev/b/test-board?simple=1"
        );
    }

    #[test]
    fn cli_desktop_flag_overrides_desktop_zero_query_param() {
        let cfg = resolve_startup_config(
            [
                "moss-desktop",
                "--mode=desktop",
                "--url=http://localhost:3099/b/test?desktop=0",
            ],
            None,
        );
        assert_eq!(cfg.mode, WindowMode::Desktop);
        assert_eq!(
            cfg.url.as_str(),
            "http://localhost:3099/b/test?simple=1&desktop=1"
        );
    }

    #[test]
    fn url_for_mode_toggles_desktop_param_without_dropping_other_params() {
        let desktop_url = Url::parse("https://moss.dongpark.dev/b/abc?foo=bar&simple=1&desktop=1")
            .unwrap();
        let normal = url_for_mode(desktop_url.clone(), WindowMode::Normal);
        assert_eq!(
            normal.as_str(),
            "https://moss.dongpark.dev/b/abc?foo=bar&simple=1"
        );

        let back_to_desktop = url_for_mode(normal, WindowMode::Desktop);
        assert_eq!(
            back_to_desktop.as_str(),
            "https://moss.dongpark.dev/b/abc?foo=bar&simple=1&desktop=1"
        );
    }

    #[test]
    fn invalid_override_falls_back_to_default() {
        let resolved = resolve_app_url(["moss-desktop"], Some("not-a-valid-url"));
        assert_eq!(
            resolved.as_str(),
            "https://moss.dongpark.dev/?simple=1&desktop=1"
        );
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

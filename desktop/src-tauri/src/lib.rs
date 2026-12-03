use std::sync::Mutex;
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use url::Url;

pub const DEFAULT_APP_URL: &str = "https://moss.dongpark.dev/?simple=1";

const MENU_RELOAD: &str = "view_reload";
const MENU_ALWAYS_ON_TOP: &str = "view_always_on_top";
const MENU_OPEN_IN_BROWSER: &str = "view_open_in_browser";

struct AppState {
    target_url: Url,
    always_on_top: Mutex<bool>,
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

/// Resolve the startup URL with priority: CLI `--url` -> env `MOSS_APP_URL` -> default.
pub fn resolve_app_url<I, S>(args: I, env_url: Option<&str>) -> Url
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let candidate = extract_cli_url(args)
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

    ensure_simple_param(parsed)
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

fn open_externally(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

pub fn create_main_window(app: &AppHandle, url: Url) -> tauri::Result<()> {
    if let Some(existing) = app.get_webview_window("main") {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let configured_host = url.host_str().map(ToOwned::to_owned);
    let nav_app = app.clone();
    let nav_host = configured_host.clone();
    let new_win_app = app.clone();

    let always_on_top = app
        .try_state::<AppState>()
        .and_then(|s| s.always_on_top.lock().ok().map(|v| *v))
        .unwrap_or(false);

    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Moss")
        .inner_size(960.0, 680.0)
        .min_inner_size(360.0, 320.0)
        .resizable(true)
        .decorations(true)
        .always_on_top(always_on_top)
        .center()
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
        })
        .build()?;

    Ok(())
}

fn build_app_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let app_submenu = SubmenuBuilder::new(app, "Moss")
        .about(None)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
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

    let reload_item = MenuItemBuilder::with_id(MENU_RELOAD, "새로고침")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let always_on_top_item = CheckMenuItemBuilder::with_id(MENU_ALWAYS_ON_TOP, "항상 위에 고정")
        .checked(false)
        .accelerator("CmdOrCtrl+Shift+T")
        .build(app)?;
    let open_browser_item =
        MenuItemBuilder::with_id(MENU_OPEN_IN_BROWSER, "브라우저에서 열기").build(app)?;

    let view_submenu = SubmenuBuilder::new(app, "보기")
        .item(&reload_item)
        .item(&always_on_top_item)
        .separator()
        .item(&open_browser_item)
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, "창")
        .minimize()
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .separator()
        .close_window()
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_submenu, &edit_submenu, &view_submenu, &window_submenu])
        .build()
}

pub fn run() {
    let target_url = resolve_app_url(
        std::env::args(),
        std::env::var("MOSS_APP_URL").ok().as_deref(),
    );

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            target_url: target_url.clone(),
            always_on_top: Mutex::new(false),
        })
        .setup(move |app| {
            let menu = build_app_menu(app.handle())?;
            app.set_menu(menu)?;
            create_main_window(app.handle(), target_url.clone())?;
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_RELOAD => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.eval("window.location.reload()");
                }
            }
            MENU_ALWAYS_ON_TOP => {
                let state = app.state::<AppState>();
                let next = {
                    let mut guard = state.always_on_top.lock().expect("always_on_top mutex");
                    *guard = !*guard;
                    *guard
                };
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_always_on_top(next);
                }
            }
            MENU_OPEN_IN_BROWSER => {
                let url = app
                    .get_webview_window("main")
                    .and_then(|win| win.url().ok())
                    .unwrap_or_else(|| app.state::<AppState>().target_url.clone());
                open_externally(app, &url);
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Moss desktop application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } = event
        {
            let target = app_handle.state::<AppState>().target_url.clone();
            let _ = create_main_window(app_handle, target);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_url_uses_production_simple_mode() {
        let resolved = resolve_app_url(["moss-desktop"], None);
        assert_eq!(resolved.as_str(), "https://moss.dongpark.dev/?simple=1");
    }

    #[test]
    fn env_url_appends_simple_param_when_missing() {
        let resolved = resolve_app_url(["moss-desktop"], Some("http://localhost:3099"));
        assert_eq!(resolved.as_str(), "http://localhost:3099/?simple=1");
    }

    #[test]
    fn cli_url_overrides_env_url_and_preserves_explicit_simple_param() {
        let resolved = resolve_app_url(
            ["moss-desktop", "--url", "http://localhost:3000/b/abc?simple=0"],
            Some("http://localhost:3099"),
        );
        assert_eq!(resolved.as_str(), "http://localhost:3000/b/abc?simple=0");
    }

    #[test]
    fn cli_equals_syntax_works() {
        let resolved = resolve_app_url(
            ["moss-desktop", "--url=https://moss.dongpark.dev/b/test-board"],
            None,
        );
        assert_eq!(
            resolved.as_str(),
            "https://moss.dongpark.dev/b/test-board?simple=1"
        );
    }

    #[test]
    fn invalid_override_falls_back_to_default() {
        let resolved = resolve_app_url(["moss-desktop"], Some("not-a-valid-url"));
        assert_eq!(resolved.as_str(), "https://moss.dongpark.dev/?simple=1");
    }

    #[test]
    fn external_links_open_outside_webview_while_moss_and_google_auth_stay() {
        assert!(should_stay_in_webview(
            &Url::parse("https://moss.dongpark.dev/b/123?simple=1").unwrap(),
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
}

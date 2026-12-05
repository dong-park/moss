use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const LAUNCH_AGENT_LABEL: &str = "dev.dongpark.moss";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopPrefs {
    pub desktop_overlay_enabled: bool,
    pub open_app_on_launch: bool,
    pub launch_at_login: bool,
    pub always_on_top: bool,
}

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            desktop_overlay_enabled: true,
            open_app_on_launch: true,
            launch_at_login: false,
            always_on_top: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrefsPatch {
    pub desktop_overlay_enabled: Option<bool>,
    pub open_app_on_launch: Option<bool>,
    pub launch_at_login: Option<bool>,
    pub always_on_top: Option<bool>,
}

impl DesktopPrefs {
    pub fn apply_patch(&mut self, patch: &DesktopPrefsPatch) {
        if let Some(v) = patch.desktop_overlay_enabled {
            self.desktop_overlay_enabled = v;
        }
        if let Some(v) = patch.open_app_on_launch {
            self.open_app_on_launch = v;
        }
        if let Some(v) = patch.launch_at_login {
            self.launch_at_login = v;
        }
        if let Some(v) = patch.always_on_top {
            self.always_on_top = v;
        }
    }
}

pub fn prefs_file_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("desktop-prefs.json"))
}

pub fn load_prefs(path: &Path) -> DesktopPrefs {
    let Ok(raw) = fs::read_to_string(path) else {
        return DesktopPrefs::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_prefs(path: &Path, prefs: &DesktopPrefs) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create prefs dir: {e}"))?;
    }
    let json =
        serde_json::to_string_pretty(prefs).map_err(|e| format!("failed to serialize prefs: {e}"))?;
    fs::write(path, json).map_err(|e| format!("failed to write prefs: {e}"))?;
    Ok(())
}

/// Resolves the `.app` bundle path when running from inside `.../<Name>.app/Contents/MacOS/<bin>`.
pub fn resolve_app_bundle_path(exe_path: &Path) -> Option<PathBuf> {
    let macos_dir = exe_path.parent()?;
    if macos_dir.file_name()?.to_str()? != "MacOS" {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let bundle_dir = contents_dir.parent()?;
    let ext = bundle_dir.extension()?.to_str()?;
    if ext.eq_ignore_ascii_case("app") {
        Some(bundle_dir.to_path_buf())
    } else {
        None
    }
}

fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn render_launch_agent_plist(exe_path: &Path) -> String {
    let program_args = if let Some(bundle) = resolve_app_bundle_path(exe_path) {
        let escaped_bundle = escape_xml(&bundle.to_string_lossy());
        format!(
            "    <string>/usr/bin/open</string>\n    <string>-a</string>\n    <string>{escaped_bundle}</string>"
        )
    } else {
        let escaped_exe = escape_xml(&exe_path.to_string_lossy());
        format!("    <string>{escaped_exe}</string>")
    };

    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
{program_args}
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#
    )
}

#[cfg(target_os = "macos")]
pub fn sync_launch_at_login(enabled: bool) -> Result<(), String> {
    let home = std::env::var_os("HOME").ok_or_else(|| "HOME is not set".to_string())?;
    let agents_dir = PathBuf::from(home).join("Library").join("LaunchAgents");
    let plist_path = agents_dir.join(format!("{LAUNCH_AGENT_LABEL}.plist"));

    if !enabled {
        match fs::remove_file(&plist_path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("failed to remove LaunchAgent plist: {e}")),
        }
    }

    let exe_path =
        std::env::current_exe().map_err(|e| format!("failed to locate executable: {e}"))?;
    fs::create_dir_all(&agents_dir)
        .map_err(|e| format!("failed to create LaunchAgents directory: {e}"))?;
    let plist = render_launch_agent_plist(&exe_path);
    fs::write(&plist_path, plist).map_err(|e| format!("failed to write LaunchAgent plist: {e}"))?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn sync_launch_at_login(_enabled: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("time")
            .as_nanos();
        std::env::temp_dir().join(format!("moss_prefs_test_{name}_{nanos}"))
    }

    #[test]
    fn defaults_and_patch_merge() {
        let mut prefs = DesktopPrefs::default();
        assert!(prefs.desktop_overlay_enabled);
        assert!(prefs.open_app_on_launch);
        assert!(!prefs.launch_at_login);
        assert!(!prefs.always_on_top);

        prefs.apply_patch(&DesktopPrefsPatch {
            desktop_overlay_enabled: Some(false),
            open_app_on_launch: None,
            launch_at_login: Some(true),
            always_on_top: Some(true),
        });
        assert!(!prefs.desktop_overlay_enabled);
        assert!(prefs.open_app_on_launch);
        assert!(prefs.launch_at_login);
        assert!(prefs.always_on_top);
    }

    #[test]
    fn load_prefs_round_trip_and_missing_or_corrupt_fallback() {
        let dir = unique_temp_dir("roundtrip");
        let path = dir.join("desktop-prefs.json");

        assert_eq!(load_prefs(&path), DesktopPrefs::default());

        let saved = DesktopPrefs {
            desktop_overlay_enabled: false,
            open_app_on_launch: false,
            launch_at_login: true,
            always_on_top: true,
        };
        save_prefs(&path, &saved).expect("save prefs");
        assert_eq!(load_prefs(&path), saved);

        fs::write(&path, "{not valid json").expect("corrupt file");
        assert_eq!(load_prefs(&path), DesktopPrefs::default());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_app_bundle_path_detects_macos_bundle() {
        assert_eq!(
            resolve_app_bundle_path(Path::new("/Applications/Moss.app/Contents/MacOS/moss-desktop")),
            Some(PathBuf::from("/Applications/Moss.app"))
        );
        assert_eq!(
            resolve_app_bundle_path(Path::new("/usr/local/bin/moss-desktop")),
            None
        );
    }

    #[test]
    fn render_launch_agent_plist_uses_bundle_and_escapes_xml() {
        let bundle_exe = Path::new("/Applications/Moss & Notes.app/Contents/MacOS/moss-desktop");
        let plist = render_launch_agent_plist(bundle_exe);
        assert!(plist.contains("<string>dev.dongpark.moss</string>"));
        assert!(plist.contains("<string>/usr/bin/open</string>"));
        assert!(plist.contains("<string>-a</string>"));
        assert!(plist.contains("<string>/Applications/Moss &amp; Notes.app</string>"));
        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));

        let bin_exe = Path::new("/tmp/dev<bin>/moss-desktop");
        let bin_plist = render_launch_agent_plist(bin_exe);
        assert!(!bin_plist.contains("/usr/bin/open"));
        assert!(bin_plist.contains("<string>/tmp/dev&lt;bin&gt;/moss-desktop</string>"));
    }
}

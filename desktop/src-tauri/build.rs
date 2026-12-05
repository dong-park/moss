fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "update_desktop_hit_regions",
                "get_desktop_prefs",
                "update_desktop_prefs",
                "open_desktop_palette",
                "start_browser_google_auth",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}

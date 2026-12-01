use std::path::PathBuf;

fn main() {
    let mut attrs = tauri_build::Attributes::new();
    let icon_src = PathBuf::from("icons/icon.ico");
    println!("cargo:rerun-if-changed={}", icon_src.display());
    if let Ok(out_dir) = std::env::var("OUT_DIR") {
        if icon_src.exists() {
            let icon_dst = PathBuf::from(out_dir).join("icon.ico");
            if std::fs::copy(&icon_src, &icon_dst).is_ok() {
                attrs = attrs.windows_attributes(
                    tauri_build::WindowsAttributes::new().window_icon_path(icon_dst),
                );
            }
        }
    }
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}

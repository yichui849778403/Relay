use std::fs;
use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    println!("cargo:rerun-if-changed=icons/128x128.png");
    println!("cargo:rerun-if-changed=icons/128x128@2x.png");

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR not set"));
    let src_icon = PathBuf::from("icons/icon.ico");
    let dst_icon = out_dir.join("relay-icon.ico");

    if src_icon.exists() {
        let _ = fs::copy(&src_icon, &dst_icon);
    }

    let windows = if dst_icon.exists() {
        tauri_build::WindowsAttributes::new().window_icon_path(&dst_icon)
    } else {
        tauri_build::WindowsAttributes::new()
    };

    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("failed to run tauri-build");
}

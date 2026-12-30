use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use anyhow::{anyhow, Result};

pub struct ChromeManager {
    temp_dirs: Mutex<Vec<PathBuf>>,
}

impl ChromeManager {
    pub fn new() -> Self {
        Self {
            temp_dirs: Mutex::new(Vec::new()),
        }
    }

    pub fn detect_chrome_path(custom_path: &str) -> Option<String> {
        let custom = custom_path.trim();
        if !custom.is_empty() && Path::new(custom).exists() {
            return Some(custom.to_string());
        }

        #[cfg(windows)]
        {
            use winreg::enums::*;
            use winreg::RegKey;

            for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
                let hk = RegKey::predef(root);
                if let Ok(sub) = hk.open_subkey(
                    "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
                ) {
                    if let Ok(path) = sub.get_value::<String, _>("") {
                        if Path::new(&path).exists() {
                            return Some(path);
                        }
                    }
                }
            }

            let candidates = [
                r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            ];
            for c in candidates {
                if Path::new(c).exists() {
                    return Some(c.to_string());
                }
            }
            if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
                let user_chrome = PathBuf::from(local_app)
                    .join("Google")
                    .join("Chrome")
                    .join("Application")
                    .join("chrome.exe");
                if user_chrome.exists() {
                    return Some(user_chrome.to_string_lossy().into_owned());
                }
            }
        }

        None
    }

    pub fn launch_isolated_chrome(
        &self,
        custom_path: &str,
        proxy_host: &str,
        proxy_port: u16,
        keep_session: bool,
    ) -> Result<String> {
        let chrome_exe = Self::detect_chrome_path(custom_path)
            .ok_or_else(|| anyhow!("未检测到 Google Chrome，请在设置中手动指定 chrome.exe 路径"))?;

        let effective_host = if proxy_host == "0.0.0.0" || proxy_host == "::" {
            "127.0.0.1"
        } else {
            proxy_host
        };

        let profile_dir = if keep_session {
            let dir = std::env::temp_dir().join("relay-chrome-session");
            let _ = fs::create_dir_all(&dir);
            dir
        } else {
            let id = uuid::Uuid::new_v4().simple().to_string();
            let dir = std::env::temp_dir().join(format!("relay-chrome-{}", &id[..10]));
            let _ = fs::create_dir_all(&dir);
            if let Ok(mut list) = self.temp_dirs.lock() {
                list.push(dir.clone());
            }
            dir
        };

        let proxy_arg = format!("--proxy-server=http://{}:{}", effective_host, proxy_port);
        let user_data_arg = format!("--user-data-dir={}", profile_dir.to_string_lossy());

        // Seed quiet Chrome preferences (disable address-bar keystroke autocomplete,
        // speculative preconnect/warmup, and background telemetry) if not already initialized.
        let default_dir = profile_dir.join("Default");
        let prefs_path = default_dir.join("Preferences");
        if !prefs_path.exists() {
            let _ = fs::create_dir_all(&default_dir);
            let quiet_prefs = r#"{
  "search": { "suggest_enabled": false },
  "net": { "network_prediction_options": 2 },
  "alternate_error_pages": { "enabled": false },
  "safebrowsing": { "enabled": false, "enhanced": false },
  "browser": { "has_seen_welcome_page": true },
  "profile": { "exit_type": "Normal" },
  "autofill": { "enabled": false }
}"#;
            let _ = fs::write(&prefs_path, quiet_prefs);
        }

        Command::new(&chrome_exe)
            .args([
                &proxy_arg,
                &user_data_arg,
                "--ignore-certificate-errors",
                "--allow-insecure-localhost",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-sync",
                "--metrics-recording-only",
                "--disable-default-apps",
                "--disable-component-update",
                "--disable-domain-reliability",
                "--disable-features=OptimizationHints,MediaRouter,DialMediaRouteProvider,PreloadMediaEngagementData",
                "about:blank",
            ])
            .spawn()
            .map_err(|e| anyhow!("启动 Chrome 失败: {}", e))?;

        Ok(chrome_exe)
    }

    pub fn cleanup_temp_profiles(&self) {
        if let Ok(mut list) = self.temp_dirs.lock() {
            for dir in list.drain(..) {
                let _ = fs::remove_dir_all(&dir);
            }
        }
    }

    pub fn clear_persistent_session() {
        let dir = std::env::temp_dir().join("relay-chrome-session");
        let _ = fs::remove_dir_all(&dir);
    }
}

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{Emitter, Manager};
use warp::Filter;

// ─── Windows UI Automation ───────────────────────────────
// Reads selected text or full text from the focused element
// in Electron apps (Claude Desktop, Cursor, VS Code, ChatGPT)

#[cfg(windows)]
mod uia {
    use windows::Win32::UI::Accessibility::*;
    use windows::Win32::System::Com::*;
    use windows::core::*;

    /// Read selected text from the focused UI element.
    /// Falls back to full value if no selection.
    pub fn read_focused_text() -> Option<String> {
        unsafe {
            // Initialize COM
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

            // Create UI Automation instance
            let uia: IUIAutomation = CoCreateInstance(
                &CUIAutomation,
                None,
                CLSCTX_INPROC_SERVER,
            ).ok()?;

            // Get the focused element
            let focused = uia.GetFocusedElement().ok()?;

            // Try TextPattern2 first (richer, supports selection)
            if let Ok(pattern) = focused.GetCurrentPatternAs::<IUIAutomationTextPattern2>(UIA_TextPattern2Id) {
                if let Ok(ranges) = pattern.GetSelection() {
                    if let Ok(count) = ranges.Length() {
                        if count > 0 {
                            if let Ok(range) = ranges.GetElement(0) {
                                if let Ok(text) = range.GetText(-1) {
                                    let s = text.to_string();
                                    if !s.is_empty() {
                                        CoUninitialize();
                                        return Some(s);
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Try TextPattern (basic)
            if let Ok(pattern) = focused.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) {
                if let Ok(ranges) = pattern.GetSelection() {
                    if let Ok(count) = ranges.Length() {
                        if count > 0 {
                            if let Ok(range) = ranges.GetElement(0) {
                                if let Ok(text) = range.GetText(-1) {
                                    let s = text.to_string();
                                    if !s.is_empty() {
                                        CoUninitialize();
                                        return Some(s);
                                    }
                                }
                            }
                        }
                    }
                }

                // No selection — try getting all text
                if let Ok(doc_range) = pattern.DocumentRange() {
                    if let Ok(text) = doc_range.GetText(5000) {
                        let s = text.to_string();
                        if !s.is_empty() {
                            CoUninitialize();
                            return Some(s);
                        }
                    }
                }
            }

            // Try ValuePattern (simpler text fields)
            if let Ok(pattern) = focused.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
                if let Ok(val) = pattern.CurrentValue() {
                    let s = val.to_string();
                    if !s.is_empty() {
                        CoUninitialize();
                        return Some(s);
                    }
                }
            }

            CoUninitialize();
            None
        }
    }

    /// Write text to the focused UI element's value.
    pub fn write_focused_text(text: &str) -> bool {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

            let uia: IUIAutomation = match CoCreateInstance(
                &CUIAutomation,
                None,
                CLSCTX_INPROC_SERVER,
            ) {
                Ok(u) => u,
                Err(_) => { CoUninitialize(); return false; }
            };

            let focused = match uia.GetFocusedElement() {
                Ok(f) => f,
                Err(_) => { CoUninitialize(); return false; }
            };

            // Try ValuePattern
            if let Ok(pattern) = focused.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
                let bstr: BSTR = text.into();
                if pattern.SetValue(&bstr).is_ok() {
                    CoUninitialize();
                    return true;
                }
            }

            CoUninitialize();
            false
        }
    }
}

#[tauri::command]
fn read_active_text() -> Result<String, String> {
    #[cfg(windows)]
    {
        match uia::read_focused_text() {
            Some(text) => Ok(text),
            None => Err("Could not read focused element".to_string()),
        }
    }
    #[cfg(not(windows))]
    {
        Err("UI Automation only available on Windows".to_string())
    }
}

#[tauri::command]
fn write_active_text(text: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        if uia::write_focused_text(&text) {
            Ok(())
        } else {
            Err("Could not write to focused element".to_string())
        }
    }
    #[cfg(not(windows))]
    {
        Err("UI Automation only available on Windows".to_string())
    }
}

// ─── Local proxy server for extension ────────────────────
// Runs on localhost:9234 — extension connects here instead of Cache API
// Desktop app handles auth (API key) so extension doesn't need it

fn start_local_proxy() {
    std::thread::spawn(|| {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            // CORS for chrome-extension://
            let cors = warp::cors()
                .allow_any_origin()
                .allow_methods(vec!["GET", "POST", "DELETE", "OPTIONS"])
                .allow_headers(vec!["Content-Type"]);

            // Health check
            let health = warp::get()
                .and(warp::path("health"))
                .map(|| warp::reply::json(&serde_json::json!({"ok": true, "proxy": true})));

            // Retrieve
            let retrieve_route = warp::post()
                .and(warp::path("retrieve"))
                .and(warp::body::json())
                .and_then(|body: serde_json::Value| async move {
                    let query = body["query"].as_str().unwrap_or("").to_string();
                    let k = body["k"].as_u64().unwrap_or(3) as u8;
                    let config = load_config();
                    if config.api_key.is_empty() {
                        return Ok::<_, warp::Rejection>(warp::reply::json(&serde_json::json!({"error": "No API key"})));
                    }
                    let client = reqwest::Client::new();
                    match client
                        .post(format!("{}/retrieve", config.api_base))
                        .header("X-API-Key", &config.api_key)
                        .json(&serde_json::json!({"query": query, "k": k}))
                        .send()
                        .await
                    {
                        Ok(res) => {
                            let data: serde_json::Value = res.json().await.unwrap_or_default();
                            Ok(warp::reply::json(&data))
                        }
                        Err(e) => Ok(warp::reply::json(&serde_json::json!({"error": e.to_string()}))),
                    }
                });

            // Save item
            let save_route = warp::post()
                .and(warp::path("items"))
                .and(warp::body::json())
                .and_then(|body: serde_json::Value| async move {
                    let config = load_config();
                    if config.api_key.is_empty() {
                        return Ok::<_, warp::Rejection>(warp::reply::json(&serde_json::json!({"error": "No API key"})));
                    }
                    let client = reqwest::Client::new();
                    match client
                        .post(format!("{}/items", config.api_base))
                        .header("X-API-Key", &config.api_key)
                        .header("Content-Type", "application/json")
                        .json(&body)
                        .send()
                        .await
                    {
                        Ok(res) => {
                            let status = res.status().as_u16();
                            let data: serde_json::Value = res.json().await.unwrap_or_default();
                            if status == 409 {
                                Ok(warp::reply::json(&serde_json::json!({"error": "duplicate", "data": data})))
                            } else {
                                Ok(warp::reply::json(&data))
                            }
                        }
                        Err(e) => Ok(warp::reply::json(&serde_json::json!({"error": e.to_string()}))),
                    }
                });

            // Get items
            let get_items = warp::get()
                .and(warp::path("items"))
                .and_then(|| async {
                    let config = load_config();
                    if config.api_key.is_empty() {
                        return Ok::<_, warp::Rejection>(warp::reply::json(&serde_json::json!({"error": "No API key"})));
                    }
                    let client = reqwest::Client::new();
                    match client
                        .get(format!("{}/items?limit=20", config.api_base))
                        .header("X-API-Key", &config.api_key)
                        .send()
                        .await
                    {
                        Ok(res) => {
                            let data: serde_json::Value = res.json().await.unwrap_or_default();
                            Ok(warp::reply::json(&data))
                        }
                        Err(e) => Ok(warp::reply::json(&serde_json::json!({"error": e.to_string()}))),
                    }
                });

            // Delete items
            let delete_items = warp::delete()
                .and(warp::path("items"))
                .and(warp::body::json())
                .and_then(|body: serde_json::Value| async move {
                    let config = load_config();
                    if config.api_key.is_empty() {
                        return Ok::<_, warp::Rejection>(warp::reply::json(&serde_json::json!({"error": "No API key"})));
                    }
                    let client = reqwest::Client::new();
                    match client
                        .delete(format!("{}/items", config.api_base))
                        .header("X-API-Key", &config.api_key)
                        .header("Content-Type", "application/json")
                        .json(&body)
                        .send()
                        .await
                    {
                        Ok(res) => {
                            let data: serde_json::Value = res.json().await.unwrap_or_default();
                            Ok(warp::reply::json(&data))
                        }
                        Err(e) => Ok(warp::reply::json(&serde_json::json!({"error": e.to_string()}))),
                    }
                });

            let routes = health
                .or(retrieve_route)
                .or(save_route)
                .or(get_items)
                .or(delete_items)
                .with(cors);

            // Silently bind — if port taken, proxy is already running
            if let Ok((_, server)) = warp::serve(routes).try_bind_ephemeral(([127, 0, 0, 1], 9234)) {
                server.await;
            }
        });
    });
}

// ─── Config ──────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Default)]
struct Config {
    api_key: String,
    api_base: String,
}

fn config_path() -> PathBuf {
    let dir = dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Cache");
    fs::create_dir_all(&dir).ok();
    dir.join("config.json")
}

fn load_config() -> Config {
    let path = config_path();
    if let Ok(data) = fs::read_to_string(&path) {
        serde_json::from_str(&data).unwrap_or_default()
    } else {
        Config {
            api_key: String::new(),
            api_base: "http://localhost:8787".to_string(),
        }
    }
}

fn save_config(config: &Config) {
    let path = config_path();
    if let Ok(json) = serde_json::to_string_pretty(config) {
        fs::write(path, json).ok();
    }
}

// ─── API Types ───────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
struct VaultItem {
    id: String,
    title: Option<String>,
    summary: Option<String>,
    key_points: Option<Vec<String>>,
    tags: Option<Vec<String>>,
    source_url: Option<String>,
    score: Option<f64>,
}

#[derive(Deserialize)]
struct RetrieveResponse {
    items: Vec<VaultItem>,
}

// ─── Tauri Commands ──────────────────────────────────────

#[tauri::command]
fn get_config() -> Config {
    load_config()
}

#[tauri::command]
fn set_config(api_key: String, api_base: String) -> Result<(), String> {
    let config = Config {
        api_key,
        api_base,
    };
    save_config(&config);
    Ok(())
}

#[tauri::command]
async fn test_connection() -> Result<String, String> {
    let config = load_config();
    if config.api_key.is_empty() {
        return Err("No API key configured".to_string());
    }

    let client = reqwest::Client::new();
    let res = client
        .get(format!("{}/health", config.api_base))
        .header("X-API-Key", &config.api_key)
        .send()
        .await
        .map_err(|e| format!("Connection failed: {}", e))?;

    if res.status().is_success() {
        Ok("Connected".to_string())
    } else {
        Err(format!("Server returned {}", res.status()))
    }
}

#[tauri::command]
async fn retrieve(query: String) -> Result<Vec<VaultItem>, String> {
    let config = load_config();
    if config.api_key.is_empty() {
        return Err("No API key configured".to_string());
    }

    let client = reqwest::Client::new();
    let res = client
        .post(format!("{}/retrieve", config.api_base))
        .header("X-API-Key", &config.api_key)
        .header("Content-Type", "application/json")
        .json(&serde_json::json!({ "query": query, "k": 5 }))
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    if !res.status().is_success() {
        return Err(format!("Server returned {}", res.status()));
    }

    let data: RetrieveResponse = res
        .json()
        .await
        .map_err(|e| format!("Parse error: {}", e))?;

    Ok(data.items)
}

#[tauri::command]
async fn save_to_vault(text: String, source_url: Option<String>) -> Result<serde_json::Value, String> {
    let config = load_config();
    if config.api_key.is_empty() {
        return Err("No API key configured".to_string());
    }

    let mut body = serde_json::json!({
        "source_type": "highlight",
        "raw_content": text,
    });
    if let Some(url) = source_url {
        body["source_url"] = serde_json::Value::String(url);
    }

    let client = reqwest::Client::new();
    let res = client
        .post(format!("{}/items", config.api_base))
        .header("X-API-Key", &config.api_key)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Save failed: {}", e))?;

    let status = res.status().as_u16();
    let data: serde_json::Value = res.json().await.map_err(|e| format!("Parse error: {}", e))?;

    if status == 409 {
        return Err("duplicate".to_string());
    }
    if status >= 400 {
        return Err(format!("Server error: {}", data));
    }

    Ok(data)
}

// ─── API proxy commands for extension ────────────────────
// Extension connects via localhost HTTP instead of native messaging
// This avoids the complexity of stdio native messaging + separate binary

#[tauri::command]
async fn proxy_save(source_url: String, source_type: Option<String>, title: Option<String>, raw_content: Option<String>) -> Result<serde_json::Value, String> {
    let config = load_config();
    if config.api_key.is_empty() {
        return Err("No API key configured".to_string());
    }

    let mut body = serde_json::json!({
        "source_url": source_url,
        "source_type": source_type.unwrap_or_else(|| "article".to_string()),
    });

    if let Some(t) = title {
        body["title"] = serde_json::Value::String(t);
    }
    if let Some(c) = raw_content {
        body["raw_content"] = serde_json::Value::String(c);
    }

    let client = reqwest::Client::new();
    let res = client
        .post(format!("{}/items", config.api_base))
        .header("X-API-Key", &config.api_key)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    let status = res.status().as_u16();
    let data: serde_json::Value = res.json().await.map_err(|e| format!("Parse error: {}", e))?;

    if status == 409 {
        return Err("duplicate".to_string());
    }
    if status >= 400 {
        return Err(format!("Server error: {}", data));
    }

    Ok(data)
}

#[tauri::command]
async fn proxy_get_items(limit: Option<u32>) -> Result<serde_json::Value, String> {
    let config = load_config();
    if config.api_key.is_empty() {
        return Err("No API key configured".to_string());
    }

    let l = limit.unwrap_or(20);
    let client = reqwest::Client::new();
    let res = client
        .get(format!("{}/items?limit={}", config.api_base, l))
        .header("X-API-Key", &config.api_key)
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    let data: serde_json::Value = res.json().await.map_err(|e| format!("Parse error: {}", e))?;
    Ok(data)
}

#[tauri::command]
async fn proxy_delete_items(ids: Vec<String>) -> Result<serde_json::Value, String> {
    let config = load_config();
    if config.api_key.is_empty() {
        return Err("No API key configured".to_string());
    }

    let client = reqwest::Client::new();
    let res = client
        .delete(format!("{}/items", config.api_base))
        .header("X-API-Key", &config.api_key)
        .header("Content-Type", "application/json")
        .json(&serde_json::json!({ "ids": ids }))
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    let data: serde_json::Value = res.json().await.map_err(|e| format!("Parse error: {}", e))?;
    Ok(data)
}

// ─── Helpers ─────────────────────────────────────────────

fn open_settings(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        window.show().ok();
        window.unminimize().ok();
        window.set_focus().ok();
    } else {
        let _ = tauri::WebviewWindowBuilder::new(
            app,
            "settings",
            tauri::WebviewUrl::App("settings.html".into()),
        )
        .title("Cache — Settings")
        .inner_size(400.0, 300.0)
        .resizable(false)
        .center()
        .build();
    }
}

// ─── App Setup ───────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new()
            .with_handler(move |app, shortcut, event| {
                use tauri_plugin_global_shortcut::ShortcutState;
                if event.state != ShortcutState::Pressed { return; }

                let key_str = shortcut.into_string();

                if key_str.contains("Space") {
                    // Ctrl+Shift+Space → Inject (show overlay)
                    if let Some(window) = app.get_webview_window("overlay") {
                        window.show().ok();
                        window.set_focus().ok();
                    } else {
                        let _ = tauri::WebviewWindowBuilder::new(
                            app,
                            "overlay",
                            tauri::WebviewUrl::App("index.html".into()),
                        )
                        .title("Cache")
                        .inner_size(380.0, 420.0)
                        .decorations(false)
                        .always_on_top(true)
                        .center()
                        .build();
                    }
                    app.emit("show-overlay", ()).ok();
                } else if key_str.contains("KeyS") || key_str.contains("S") {
                    // Ctrl+Shift+S → Save selection to vault
                    // Create a hidden window to handle the save via JS clipboard API
                    if app.get_webview_window("saver").is_none() {
                        let _ = tauri::WebviewWindowBuilder::new(
                            app,
                            "saver",
                            tauri::WebviewUrl::App("index.html".into()),
                        )
                        .title("Cache Save")
                        .inner_size(1.0, 1.0)
                        .visible(false)
                        .build();
                    }
                    app.emit("save-selection", ()).ok();
                }
            })
            .build()
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            get_config,
            set_config,
            test_connection,
            retrieve,
            save_to_vault,
            read_active_text,
            write_active_text,
            proxy_save,
            proxy_get_items,
            proxy_delete_items,
        ])
        .setup(|app| {
            // Start local proxy for extension communication
            start_local_proxy();

            // Register global shortcut: Ctrl+Shift+Space
            use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

            let shortcut: Shortcut = "ctrl+shift+space"
                .parse()
                .expect("Failed to parse shortcut");

            let _ = app.global_shortcut().unregister_all();
            if let Err(e) = app.global_shortcut().register(shortcut) {
                eprintln!("Warning: could not register inject hotkey: {}", e);
            }

            // Register Ctrl+Shift+D for saving (D = "dump to vault")
            // Avoids conflict with Ctrl+Shift+S (browser "Save As")
            let save_shortcut: Shortcut = "ctrl+shift+d"
                .parse()
                .expect("Failed to parse save shortcut");
            if let Err(e) = app.global_shortcut().register(save_shortcut) {
                eprintln!("Warning: could not register save hotkey: {}", e);
            }

            // Check if API key is configured, show settings if not
            let config = load_config();
            if config.api_key.is_empty() {
                open_settings(app.handle());
            }

            Ok(())
        })
        .on_tray_icon_event(|tray, event| {
            use tauri::tray::TrayIconEvent;
            match event {
                TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, .. }
                | TrayIconEvent::DoubleClick { .. } => {
                    let app = tray.app_handle();
                    open_settings(app);
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            // Keep running when all windows are closed (tray-only app)
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                api.prevent_exit();
            }
        });
}

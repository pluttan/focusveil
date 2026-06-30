use core_foundation::{
    base::{CFType, TCFType},
    dictionary::CFDictionary,
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use core_graphics::window::{
    copy_window_info, kCGNullWindowID, kCGWindowBounds, kCGWindowLayer,
    kCGWindowListExcludeDesktopElements, kCGWindowListOptionOnScreenOnly, kCGWindowName,
    kCGWindowNumber, kCGWindowOwnerName, kCGWindowOwnerPID,
};
use objc2_app_kit::{
    NSRunningApplication, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior, NSWorkspace,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::env;
use std::ffi::c_void;
use std::fs;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::thread;
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder};

const OVERLAY_LABEL: &str = "focusveil-overlay";
const OVERLAY_LABEL_PREFIX: &str = "focusveil-overlay-";
const BROWSER_BRIDGE_PORT: u16 = 17654;
const OVERLAY_DAEMON_PORT: u16 = 17655;
const DEFAULT_FOCUS_ID: &str = "deep-work";
const APP_GROUP_ID: &str = "group.dev.focusveil.desktop";
const FOCUS_FILTER_STATE_FILE: &str = "FocusVeilFocusFilterState.json";
const FOCUS_FILTER_PROFILES_FILE: &str = "FocusVeilFocusProfiles.json";
static BUNDLE_ID_CACHE: OnceLock<Mutex<HashMap<u32, String>>> = OnceLock::new();
static APP_ICON_CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
static APP_BUNDLE_PATH_CACHE: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();
static INSTALLED_APPS_CACHE: OnceLock<Vec<InstalledAppInfo>> = OnceLock::new();
static BROWSER_BRIDGE_RUNNING: AtomicBool = AtomicBool::new(false);
static USAGE_SAMPLER_RUNNING: AtomicBool = AtomicBool::new(false);
static OVERLAY_DAEMON_SERVER_RUNNING: AtomicBool = AtomicBool::new(false);
static OVERLAY_DAEMON_STARTING: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveApp {
    name: String,
    bundle_id: String,
    pid: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PermissionState {
    accessibility: &'static str,
    screen_recording: &'static str,
    automation: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserBridgeStatus {
    running: bool,
    port: u16,
    extension_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FocusProfile {
    id: String,
    name: String,
    macos_focus_name: Option<String>,
    color: String,
    #[serde(default = "default_focus_work_minutes")]
    work_minutes: i64,
    #[serde(default = "default_focus_break_minutes")]
    break_minutes: i64,
    #[serde(default = "default_focus_rounds")]
    rounds: i64,
    #[serde(default = "default_focus_work_mode")]
    default_work_mode: RuleMode,
    #[serde(default = "default_focus_break_mode")]
    default_break_mode: RuleMode,
    enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FocusFilterState {
    enabled: bool,
    profile_id: Option<String>,
    profile_name: Option<String>,
    updated_at: Option<i64>,
    source: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FocusFilterProfileCatalog {
    app_group_id: String,
    updated_at: i64,
    profiles: Vec<FocusProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FocusRule {
    id: String,
    focus_id: String,
    label: String,
    bundle_id: String,
    #[serde(default = "default_rule_mode")]
    mode: RuleMode,
    #[serde(default = "default_rule_work_mode")]
    work_mode: RuleMode,
    #[serde(default = "default_rule_break_mode")]
    break_mode: RuleMode,
    enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum RuleMode {
    Block,
    Veil,
    Allow,
}

impl RuleMode {
    fn as_str(&self) -> &'static str {
        match self {
            RuleMode::Block => "block",
            RuleMode::Veil => "veil",
            RuleMode::Allow => "allow",
        }
    }

    fn from_str(value: &str) -> Self {
        match value {
            "block" => RuleMode::Block,
            "allow" => RuleMode::Allow,
            _ => RuleMode::Veil,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowBounds {
    window_id: Option<u32>,
    app_name: String,
    bundle_id: String,
    pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tauri_window_label: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OverlayTarget {
    key: String,
    mode: String,
    #[serde(default)]
    target_window_id: Option<u32>,
    #[serde(default)]
    parent_label: Option<String>,
    #[serde(default)]
    always_on_top: bool,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "command")]
enum OverlayDaemonRequest {
    Ping,
    Sync { targets: Vec<OverlayTarget> },
    Hide,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OverlayDaemonResponse {
    ok: bool,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UsageSummary {
    apps: Vec<TrackedApp>,
    browser: Vec<BrowserActivity>,
    hourly_usage: Vec<HourlyUsage>,
    app_hourly_usage: Vec<AppHourlyUsage>,
    timeline_usage: Vec<UsageTimelinePoint>,
    app_timeline_usage: Vec<AppUsageTimelinePoint>,
    focus_intervals: Vec<FocusInterval>,
    total_minutes: i64,
    deep_minutes: i64,
    distraction_minutes: i64,
    browser_minutes: i64,
    focus_minutes: i64,
    focus_work_minutes: i64,
    focus_break_minutes: i64,
    focus_sessions: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HourlyUsage {
    hour: i64,
    seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppHourlyUsage {
    bundle_id: String,
    hour: i64,
    seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UsageTimelinePoint {
    bucket: i64,
    label: String,
    seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppUsageTimelinePoint {
    bundle_id: String,
    bucket: i64,
    label: String,
    seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FocusInterval {
    start_minute: i64,
    end_minute: i64,
    start_position: f64,
    end_position: f64,
    seconds: i64,
    completed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TrackedApp {
    name: String,
    bundle_id: String,
    category: UsageCategory,
    minutes: i64,
    seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppCatalogItem {
    name: String,
    bundle_id: String,
    category: UsageCategory,
    total_minutes: i64,
    total_seconds: i64,
    today_minutes: i64,
    today_seconds: i64,
    tags: Vec<AppTag>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppTag {
    name: String,
    color: String,
}

#[derive(Debug, Clone)]
struct InstalledAppInfo {
    name: String,
    bundle_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserActivity {
    hostname: String,
    title: String,
    browser: String,
    minutes: i64,
    seconds: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrowserSample {
    hostname: String,
    title: Option<String>,
    browser: Option<String>,
    seconds: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
enum UsageCategory {
    Deep,
    Neutral,
    Distracting,
}

impl UsageCategory {
    fn as_str(&self) -> &'static str {
        match self {
            UsageCategory::Deep => "deep",
            UsageCategory::Neutral => "neutral",
            UsageCategory::Distracting => "distracting",
        }
    }

    fn from_str(value: &str) -> Self {
        match value {
            "deep" => UsageCategory::Deep,
            "distracting" => UsageCategory::Distracting,
            _ => UsageCategory::Neutral,
        }
    }
}

#[tauri::command]
fn get_active_app() -> Result<ActiveApp, String> {
    let workspace = NSWorkspace::sharedWorkspace();
    let Some(application) = workspace.frontmostApplication() else {
        return Err("NSWorkspace did not return a frontmost application".to_owned());
    };

    let name = application
        .localizedName()
        .map(|value| value.to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Unknown".to_owned());
    let bundle_id = application
        .bundleIdentifier()
        .map(|value| value.to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "unknown.frontmost-application".to_owned());
    let raw_pid = application.processIdentifier();
    let pid = if raw_pid >= 0 {
        Some(raw_pid as u32)
    } else {
        None
    };

    Ok(ActiveApp {
        name,
        bundle_id,
        pid,
    })
}

fn app_icon_cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    APP_ICON_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn app_bundle_path_cache() -> &'static Mutex<HashMap<String, PathBuf>> {
    APP_BUNDLE_PATH_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn app_search_roots() -> Vec<PathBuf> {
    vec![
        PathBuf::from("/Applications"),
        PathBuf::from("/Applications/Utilities"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Applications/Utilities"),
        PathBuf::from("/System/Library/CoreServices"),
    ]
}

fn plist_raw_value(plist: &Path, key: &str) -> Option<String> {
    let output = Command::new("/usr/bin/plutil")
        .args(["-extract", key, "raw", "-o", "-"])
        .arg(plist)
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let value = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

fn app_bundle_id(app_path: &Path) -> Option<String> {
    plist_raw_value(&app_path.join("Contents/Info.plist"), "CFBundleIdentifier")
}

fn app_display_name(app_path: &Path) -> String {
    let info_plist = app_path.join("Contents/Info.plist");
    ["CFBundleDisplayName", "CFBundleName"]
        .iter()
        .find_map(|key| plist_raw_value(&info_plist, key))
        .or_else(|| {
            app_path
                .file_stem()
                .and_then(|value| value.to_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "Unknown".to_owned())
}

fn collect_app_bundles(root: &Path, depth: usize, bundles: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) == Some("app") {
            bundles.push(path);
            continue;
        }

        if depth > 0 && path.is_dir() {
            collect_app_bundles(&path, depth - 1, bundles);
        }
    }
}

fn scan_installed_apps() -> Vec<InstalledAppInfo> {
    let mut bundles = Vec::new();
    for root in app_search_roots() {
        collect_app_bundles(&root, 2, &mut bundles);
    }

    let mut apps_by_bundle = HashMap::new();
    let mut paths_by_bundle = HashMap::new();
    for path in bundles {
        let Some(bundle_id) = app_bundle_id(&path) else {
            continue;
        };
        if bundle_id.trim().is_empty() {
            continue;
        }

        let name = app_display_name(&path);
        apps_by_bundle
            .entry(bundle_id.clone())
            .or_insert(InstalledAppInfo {
                name,
                bundle_id: bundle_id.clone(),
            });
        paths_by_bundle.entry(bundle_id).or_insert(path);
    }

    if let Ok(mut cache) = app_bundle_path_cache().lock() {
        cache.extend(paths_by_bundle);
    }

    apps_by_bundle.into_values().collect()
}

fn installed_apps() -> &'static Vec<InstalledAppInfo> {
    INSTALLED_APPS_CACHE.get_or_init(scan_installed_apps)
}

fn cached_app_bundle_path(bundle_id: &str) -> Option<PathBuf> {
    if let Ok(cache) = app_bundle_path_cache().lock() {
        if let Some(path) = cache.get(bundle_id) {
            return Some(path.clone());
        }
    }

    let _ = installed_apps();

    app_bundle_path_cache()
        .lock()
        .ok()
        .and_then(|cache| cache.get(bundle_id).cloned())
}

fn find_app_bundle_path(bundle_id: &str, app_name: Option<&str>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(app_name) = app_name.map(str::trim).filter(|value| !value.is_empty()) {
        let simple_name = app_name.split('/').next().unwrap_or(app_name).trim();
        for root in app_search_roots() {
            candidates.push(root.join(format!("{simple_name}.app")));
        }
    }

    for candidate in candidates {
        if candidate.exists() && app_bundle_id(&candidate).as_deref() == Some(bundle_id) {
            return Some(candidate);
        }
    }

    cached_app_bundle_path(bundle_id)
}

fn icon_candidates(app_path: &Path) -> Vec<PathBuf> {
    let info_plist = app_path.join("Contents/Info.plist");
    let resources = app_path.join("Contents/Resources");
    let mut candidates = Vec::new();

    for key in ["CFBundleIconFile", "CFBundleIconName"] {
        let Some(icon_name) = plist_raw_value(&info_plist, key) else {
            continue;
        };
        let icon_path = PathBuf::from(&icon_name);
        if icon_path.extension().is_some() {
            candidates.push(resources.join(&icon_path));
        } else {
            candidates.push(resources.join(format!("{icon_name}.icns")));
            candidates.push(resources.join(format!("{icon_name}.png")));
        }
    }

    if let Ok(entries) = fs::read_dir(&resources) {
        let mut fallback_icons: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().and_then(|value| value.to_str()) == Some("icns"))
            .collect();
        fallback_icons.sort_by_key(|path| {
            let name = path
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or_default()
                .to_lowercase();
            if name.contains("appicon") || name.contains("icon") {
                0
            } else {
                1
            }
        });
        candidates.extend(fallback_icons);
    }

    candidates
}

fn mime_for_icon_path(path: &Path) -> Option<&'static str> {
    match path.extension().and_then(|value| value.to_str()) {
        Some("png") => Some("image/png"),
        Some("jpg") | Some("jpeg") => Some("image/jpeg"),
        _ => None,
    }
}

fn temp_icon_path(source: &Path) -> PathBuf {
    let source_key = source.display().to_string();
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in source_key.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(1_099_511_628_211);
    }

    std::env::temp_dir()
        .join("focusveil-icons")
        .join(format!("{hash:016x}.png"))
}

fn png_data_from_icns(path: &Path) -> Option<Vec<u8>> {
    let output_path = temp_icon_path(path);
    if let Some(parent) = output_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    if !output_path.exists() {
        let status = Command::new("/usr/bin/sips")
            .args(["-s", "format", "png"])
            .arg(path)
            .arg("--out")
            .arg(&output_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .ok()?;
        if !status.success() {
            return None;
        }
    }

    fs::read(output_path).ok()
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);

    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);

        encoded.push(TABLE[(b0 >> 2) as usize] as char);
        encoded.push(TABLE[(((b0 & 0b0000_0011) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            encoded.push(TABLE[(((b1 & 0b0000_1111) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            encoded.push('=');
        }
        if chunk.len() > 2 {
            encoded.push(TABLE[(b2 & 0b0011_1111) as usize] as char);
        } else {
            encoded.push('=');
        }
    }

    encoded
}

fn resolve_app_icon(bundle_id: &str, app_name: Option<&str>) -> Option<String> {
    if bundle_id.trim().is_empty() || bundle_id.starts_with("unknown.") {
        return None;
    }

    let app_path = find_app_bundle_path(bundle_id, app_name)?;
    for candidate in icon_candidates(&app_path) {
        if !candidate.exists() {
            continue;
        }

        if let Some(mime) = mime_for_icon_path(&candidate) {
            let bytes = fs::read(candidate).ok()?;
            return Some(format!("data:{mime};base64,{}", base64_encode(&bytes)));
        }

        if candidate.extension().and_then(|value| value.to_str()) == Some("icns") {
            let bytes = png_data_from_icns(&candidate)?;
            return Some(format!("data:image/png;base64,{}", base64_encode(&bytes)));
        }
    }

    None
}

#[tauri::command]
fn get_app_icon(bundle_id: String, app_name: Option<String>) -> Result<Option<String>, String> {
    let bundle_id = bundle_id.trim().to_owned();
    if bundle_id.is_empty() {
        return Ok(None);
    }

    if let Some(icon) = app_icon_cache()
        .lock()
        .map_err(|_| "app icon cache is poisoned".to_owned())?
        .get(&bundle_id)
        .cloned()
    {
        return Ok(icon);
    }

    let icon = resolve_app_icon(&bundle_id, app_name.as_deref());
    app_icon_cache()
        .lock()
        .map_err(|_| "app icon cache is poisoned".to_owned())?
        .insert(bundle_id, icon.clone());
    Ok(icon)
}

fn get_active_window_bounds(app: &AppHandle) -> Result<WindowBounds, String> {
    get_topmost_external_window_bounds(app)
}

fn frontmost_application_pid() -> Option<u32> {
    NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .map(|application| application.processIdentifier())
        .filter(|pid| *pid >= 0)
        .map(|pid| pid as u32)
}

fn get_topmost_external_window_bounds(app: &AppHandle) -> Result<WindowBounds, String> {
    let frontmost_pid = frontmost_application_pid()
        .ok_or_else(|| "NSWorkspace did not return a frontmost application".to_owned())?;

    let windows = get_external_window_bounds(app)?;

    windows
        .into_iter()
        .find(|window| window.pid == Some(frontmost_pid))
        .ok_or_else(|| {
            "No suitable frontmost external window found in Quartz window list".to_owned()
        })
}

fn get_external_window_bounds(app: &AppHandle) -> Result<Vec<WindowBounds>, String> {
    let windows = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    )
    .ok_or_else(|| "Quartz did not return window info".to_owned())?;

    let mut external_windows = Vec::new();
    let current_pid = std::process::id();

    for raw_value in windows.get_all_values() {
        let dictionary = unsafe {
            CFDictionary::<CFString, CFType>::wrap_under_get_rule(
                raw_value as core_foundation::dictionary::CFDictionaryRef,
            )
        };

        let Some(owner_name) = cf_dictionary_string(&dictionary, unsafe { kCGWindowOwnerName })
        else {
            continue;
        };
        let owner_lower = owner_name.to_lowercase();
        if owner_lower.contains("window server") {
            continue;
        }
        let window_name =
            cf_dictionary_string(&dictionary, unsafe { kCGWindowName }).unwrap_or_default();
        let window_lower = window_name.to_lowercase();
        if owner_lower.contains("focusveil") && window_lower.contains("overlay") {
            continue;
        }

        let layer = cf_dictionary_i32(&dictionary, unsafe { kCGWindowLayer }).unwrap_or(0);
        if layer != 0 {
            continue;
        }

        let Some((x, y, width, height)) = cf_dictionary_bounds(&dictionary) else {
            continue;
        };
        if width < 80.0 || height < 80.0 {
            continue;
        }

        let pid =
            cf_dictionary_i32(&dictionary, unsafe { kCGWindowOwnerPID }).map(|value| value as u32);
        let window_id =
            cf_dictionary_i32(&dictionary, unsafe { kCGWindowNumber }).map(|value| value as u32);
        if pid == Some(current_pid) {
            continue;
        }

        let bundle_id = pid
            .and_then(bundle_id_for_pid)
            .unwrap_or_else(|| "unknown.quartz-window".to_owned());

        external_windows.push(WindowBounds {
            window_id,
            app_name: owner_name,
            bundle_id,
            pid,
            tauri_window_label: None,
            x,
            y,
            width,
            height,
        });
    }

    add_own_tauri_window_bounds(app, &mut external_windows);

    Ok(external_windows)
}

fn add_own_tauri_window_bounds(app: &AppHandle, windows: &mut Vec<WindowBounds>) {
    let current_pid = std::process::id();
    let app_name = app
        .config()
        .product_name
        .clone()
        .unwrap_or_else(|| app.package_info().name.clone());
    let bundle_id = app.config().identifier.clone();
    let insert_at_front = frontmost_application_pid() == Some(current_pid);
    let mut own_windows = Vec::new();

    for (label, window) in app.webview_windows() {
        if label == OVERLAY_LABEL || label.starts_with(OVERLAY_LABEL_PREFIX) {
            continue;
        }
        if !window.is_visible().unwrap_or(false) {
            continue;
        }

        let Ok(scale_factor) = window.scale_factor() else {
            continue;
        };
        let Ok(position) = window.outer_position() else {
            continue;
        };
        let Ok(size) = window.outer_size() else {
            continue;
        };

        let position = position.to_logical::<f64>(scale_factor);
        let size = size.to_logical::<f64>(scale_factor);
        if size.width < 80.0 || size.height < 80.0 {
            continue;
        }

        let window_id = window
            .ns_window()
            .ok()
            .map(|window_ptr| {
                let ns_window: &NSWindow = unsafe { &*window_ptr.cast() };
                ns_window.windowNumber()
            })
            .filter(|window_number| *window_number >= 0)
            .map(|window_number| window_number as u32);

        own_windows.push(WindowBounds {
            window_id,
            app_name: app_name.clone(),
            bundle_id: bundle_id.clone(),
            pid: Some(current_pid),
            tauri_window_label: Some(label),
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
        });
    }

    if insert_at_front {
        for window in own_windows.into_iter().rev() {
            windows.insert(0, window);
        }
    } else {
        windows.extend(own_windows);
    }
}

fn bundle_id_for_pid(pid: u32) -> Option<String> {
    let cache = BUNDLE_ID_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(cache) = cache.lock() {
        if let Some(bundle_id) = cache.get(&pid) {
            return Some(bundle_id.clone());
        }
    }

    let bundle_id = NSRunningApplication::runningApplicationWithProcessIdentifier(pid as i32)
        .and_then(|application| application.bundleIdentifier())
        .map(|bundle_id| bundle_id.to_string())?;

    if bundle_id.is_empty() {
        return None;
    }

    if let Ok(mut cache) = cache.lock() {
        cache.insert(pid, bundle_id.clone());
    }

    Some(bundle_id)
}

fn cf_dictionary_string(
    dictionary: &CFDictionary<CFString, CFType>,
    key_ref: CFStringRef,
) -> Option<String> {
    let key = unsafe { CFString::wrap_under_get_rule(key_ref) };
    dictionary
        .find(&key)
        .and_then(|value| value.downcast::<CFString>())
        .map(|value| value.to_string())
}

fn cf_dictionary_i32(
    dictionary: &CFDictionary<CFString, CFType>,
    key_ref: CFStringRef,
) -> Option<i32> {
    let key = unsafe { CFString::wrap_under_get_rule(key_ref) };
    dictionary
        .find(&key)
        .and_then(|value| value.downcast::<CFNumber>())
        .and_then(|value| value.to_i32())
}

fn cf_dictionary_bounds(
    dictionary: &CFDictionary<CFString, CFType>,
) -> Option<(f64, f64, f64, f64)> {
    let key = unsafe { CFString::wrap_under_get_rule(kCGWindowBounds) };
    let bounds = dictionary
        .find(&key)
        .and_then(|value| value.downcast::<CFDictionary>())?;

    Some((
        cf_number_from_untyped_dictionary(&bounds, "X")?,
        cf_number_from_untyped_dictionary(&bounds, "Y")?,
        cf_number_from_untyped_dictionary(&bounds, "Width")?,
        cf_number_from_untyped_dictionary(&bounds, "Height")?,
    ))
}

fn cf_number_from_untyped_dictionary(
    dictionary: &CFDictionary<*const c_void, *const c_void>,
    key: &str,
) -> Option<f64> {
    let key = CFString::new(key);
    dictionary
        .find(key.as_CFTypeRef() as *const c_void)
        .map(|value| unsafe {
            CFType::wrap_under_get_rule(*value as core_foundation::base::CFTypeRef)
        })
        .and_then(|value| value.downcast::<CFNumber>())
        .and_then(|value| value.to_f64())
}

fn database(app: &AppHandle) -> Result<Connection, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("failed to resolve app data dir: {error}"))?;
    fs::create_dir_all(&app_data_dir).map_err(|error| {
        format!(
            "failed to create app data dir {}: {error}",
            app_data_dir.display()
        )
    })?;

    let db_path = app_data_dir.join("focusveil.sqlite3");
    let connection = Connection::open(&db_path).map_err(|error| {
        format!(
            "failed to open sqlite database {}: {error}",
            db_path.display()
        )
    })?;
    migrate_database(&connection)?;
    seed_default_focus_profiles(&connection)?;
    seed_default_rules(&connection)?;

    Ok(connection)
}

fn focus_filter_group_dir() -> Option<PathBuf> {
    env::var_os("HOME").map(|home| {
        PathBuf::from(home)
            .join("Library")
            .join("Group Containers")
            .join(APP_GROUP_ID)
    })
}

fn focus_filter_fallback_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("failed to resolve app data dir: {error}"))?
        .join("focus-filter");
    fs::create_dir_all(&dir).map_err(|error| {
        format!(
            "failed to create focus filter dir {}: {error}",
            dir.display()
        )
    })?;
    Ok(dir)
}

fn focus_filter_state_paths(app: &AppHandle) -> Result<Vec<PathBuf>, String> {
    let mut paths = Vec::new();

    if let Some(group_dir) = focus_filter_group_dir() {
        let _ = fs::create_dir_all(&group_dir);
        paths.push(group_dir.join(FOCUS_FILTER_STATE_FILE));
    }

    paths.push(focus_filter_fallback_dir(app)?.join(FOCUS_FILTER_STATE_FILE));
    Ok(paths)
}

fn focus_filter_profile_paths(app: &AppHandle) -> Result<Vec<PathBuf>, String> {
    let mut paths = Vec::new();

    if let Some(group_dir) = focus_filter_group_dir() {
        let _ = fs::create_dir_all(&group_dir);
        paths.push(group_dir.join(FOCUS_FILTER_PROFILES_FILE));
    }

    paths.push(focus_filter_fallback_dir(app)?.join(FOCUS_FILTER_PROFILES_FILE));
    Ok(paths)
}

fn write_json_file<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create {}: {error}", parent.display()))?;
    }

    let payload = serde_json::to_string_pretty(value)
        .map_err(|error| format!("failed to serialize json: {error}"))?;
    fs::write(path, payload).map_err(|error| format!("failed to write {}: {error}", path.display()))
}

fn sync_focus_filter_profiles(app: &AppHandle, profiles: &[FocusProfile]) -> Result<(), String> {
    let catalog = FocusFilterProfileCatalog {
        app_group_id: APP_GROUP_ID.to_owned(),
        updated_at: unix_timestamp(),
        profiles: profiles.to_vec(),
    };

    for path in focus_filter_profile_paths(app)? {
        let _ = write_json_file(&path, &catalog);
    }

    Ok(())
}

fn read_focus_filter_state(app: &AppHandle) -> Result<FocusFilterState, String> {
    for path in focus_filter_state_paths(app)? {
        if !path.exists() {
            continue;
        }

        let payload = fs::read_to_string(&path)
            .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
        let state = serde_json::from_str::<FocusFilterState>(&payload)
            .map_err(|error| format!("failed to parse {}: {error}", path.display()))?;
        return Ok(state);
    }

    Ok(FocusFilterState {
        enabled: false,
        profile_id: None,
        profile_name: None,
        updated_at: None,
        source: Some("not-configured".to_owned()),
    })
}

fn table_has_column(connection: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let mut statement = connection
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|error| format!("failed to inspect table {table}: {error}"))?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| format!("failed to query table info for {table}: {error}"))?;

    for row in rows {
        if row.map_err(|error| format!("failed to read table info for {table}: {error}"))? == column
        {
            return Ok(true);
        }
    }

    Ok(false)
}

fn default_focus_work_minutes() -> i64 {
    25
}

fn default_focus_break_minutes() -> i64 {
    5
}

fn default_focus_rounds() -> i64 {
    1
}

fn default_focus_work_mode() -> RuleMode {
    RuleMode::Allow
}

fn default_focus_break_mode() -> RuleMode {
    RuleMode::Allow
}

fn default_rule_mode() -> RuleMode {
    RuleMode::Veil
}

fn default_rule_work_mode() -> RuleMode {
    RuleMode::Veil
}

fn default_rule_break_mode() -> RuleMode {
    RuleMode::Allow
}

fn clamp_focus_minutes(value: i64, fallback: i64, min: i64, max: i64) -> i64 {
    let safe_value = if value.is_positive() || min == 0 {
        value
    } else {
        fallback
    };

    safe_value.max(min).min(max)
}

fn migrate_database(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS app_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS focus_profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                macos_focus_name TEXT,
                color TEXT NOT NULL DEFAULT '#f4f4f5',
                work_minutes INTEGER NOT NULL DEFAULT 25,
                break_minutes INTEGER NOT NULL DEFAULT 5,
                rounds INTEGER NOT NULL DEFAULT 1,
                default_work_mode TEXT NOT NULL DEFAULT 'allow' CHECK (default_work_mode IN ('block', 'veil', 'allow')),
                default_break_mode TEXT NOT NULL DEFAULT 'allow' CHECK (default_break_mode IN ('block', 'veil', 'allow')),
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS focus_rules (
                id TEXT PRIMARY KEY,
                focus_id TEXT NOT NULL DEFAULT 'deep-work',
                label TEXT NOT NULL,
                bundle_id TEXT NOT NULL,
                mode TEXT NOT NULL CHECK (mode IN ('block', 'veil', 'allow')),
                work_mode TEXT NOT NULL DEFAULT 'veil' CHECK (work_mode IN ('block', 'veil', 'allow')),
                break_mode TEXT NOT NULL DEFAULT 'allow' CHECK (break_mode IN ('block', 'veil', 'allow')),
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_focus_rules_bundle_id ON focus_rules(bundle_id);

            CREATE TABLE IF NOT EXISTS app_usage_daily (
                day TEXT NOT NULL,
                bundle_id TEXT NOT NULL,
                app_name TEXT NOT NULL,
                category TEXT NOT NULL CHECK (category IN ('deep', 'neutral', 'distracting')),
                seconds INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (day, bundle_id)
            );

            CREATE INDEX IF NOT EXISTS idx_app_usage_daily_day ON app_usage_daily(day);

            CREATE TABLE IF NOT EXISTS app_usage_hourly (
                day TEXT NOT NULL,
                hour INTEGER NOT NULL CHECK (hour >= 0 AND hour <= 23),
                bundle_id TEXT NOT NULL,
                app_name TEXT NOT NULL,
                category TEXT NOT NULL CHECK (category IN ('deep', 'neutral', 'distracting')),
                seconds INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (day, hour, bundle_id)
            );

            CREATE INDEX IF NOT EXISTS idx_app_usage_hourly_day ON app_usage_hourly(day);
            CREATE INDEX IF NOT EXISTS idx_app_usage_hourly_bundle_id ON app_usage_hourly(bundle_id);

            CREATE TABLE IF NOT EXISTS app_usage_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                started_at INTEGER NOT NULL,
                ended_at INTEGER NOT NULL,
                day TEXT NOT NULL,
                hour INTEGER NOT NULL CHECK (hour >= 0 AND hour <= 23),
                bundle_id TEXT NOT NULL,
                app_name TEXT NOT NULL,
                category TEXT NOT NULL CHECK (category IN ('deep', 'neutral', 'distracting')),
                seconds INTEGER NOT NULL DEFAULT 0
            );

            CREATE INDEX IF NOT EXISTS idx_app_usage_events_started_at ON app_usage_events(started_at);
            CREATE INDEX IF NOT EXISTS idx_app_usage_events_day ON app_usage_events(day);
            CREATE INDEX IF NOT EXISTS idx_app_usage_events_bundle_id ON app_usage_events(bundle_id);

            CREATE TABLE IF NOT EXISTS app_tags (
                bundle_id TEXT NOT NULL,
                tag TEXT NOT NULL,
                color TEXT NOT NULL DEFAULT '#b4befe',
                created_at INTEGER NOT NULL,
                PRIMARY KEY (bundle_id, tag)
            );

            CREATE INDEX IF NOT EXISTS idx_app_tags_tag ON app_tags(tag);

            CREATE TABLE IF NOT EXISTS focus_sessions (
                id TEXT PRIMARY KEY,
                planned_seconds INTEGER NOT NULL,
                phase TEXT NOT NULL DEFAULT 'work' CHECK (phase IN ('work', 'break')),
                started_at INTEGER NOT NULL,
                ended_at INTEGER,
                completed INTEGER NOT NULL DEFAULT 0
            );

            CREATE INDEX IF NOT EXISTS idx_focus_sessions_started_at ON focus_sessions(started_at);

            CREATE TABLE IF NOT EXISTS browser_usage_daily (
                day TEXT NOT NULL,
                hostname TEXT NOT NULL,
                title TEXT NOT NULL,
                browser TEXT NOT NULL,
                seconds INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (day, hostname)
            );

            CREATE INDEX IF NOT EXISTS idx_browser_usage_daily_day ON browser_usage_daily(day);
            "#,
        )
        .map_err(|error| format!("failed to migrate database: {error}"))?;

    if !table_has_column(connection, "focus_rules", "focus_id")? {
        connection
            .execute(
                "ALTER TABLE focus_rules ADD COLUMN focus_id TEXT NOT NULL DEFAULT 'deep-work'",
                [],
            )
            .map_err(|error| format!("failed to add focus_id to focus rules: {error}"))?;
    }

    connection
        .execute(
            "CREATE INDEX IF NOT EXISTS idx_focus_rules_focus_id ON focus_rules(focus_id)",
            [],
        )
        .map_err(|error| format!("failed to create focus rule focus_id index: {error}"))?;

    if !table_has_column(connection, "focus_rules", "work_mode")? {
        connection
            .execute(
                "ALTER TABLE focus_rules ADD COLUMN work_mode TEXT NOT NULL DEFAULT 'veil'",
                [],
            )
            .map_err(|error| format!("failed to add work mode to focus rules: {error}"))?;
        connection
            .execute("UPDATE focus_rules SET work_mode = mode", [])
            .map_err(|error| format!("failed to backfill work mode on focus rules: {error}"))?;
    }

    if !table_has_column(connection, "focus_rules", "break_mode")? {
        connection
            .execute(
                "ALTER TABLE focus_rules ADD COLUMN break_mode TEXT NOT NULL DEFAULT 'allow'",
                [],
            )
            .map_err(|error| format!("failed to add break mode to focus rules: {error}"))?;
    }

    if !table_has_column(connection, "focus_profiles", "work_minutes")? {
        connection
            .execute(
                "ALTER TABLE focus_profiles ADD COLUMN work_minutes INTEGER NOT NULL DEFAULT 25",
                [],
            )
            .map_err(|error| format!("failed to add work timer to focus profiles: {error}"))?;
    }

    if !table_has_column(connection, "focus_profiles", "break_minutes")? {
        connection
            .execute(
                "ALTER TABLE focus_profiles ADD COLUMN break_minutes INTEGER NOT NULL DEFAULT 5",
                [],
            )
            .map_err(|error| format!("failed to add break timer to focus profiles: {error}"))?;
    }

    if !table_has_column(connection, "focus_profiles", "rounds")? {
        connection
            .execute(
                "ALTER TABLE focus_profiles ADD COLUMN rounds INTEGER NOT NULL DEFAULT 1",
                [],
            )
            .map_err(|error| format!("failed to add rounds to focus profiles: {error}"))?;
    }

    if !table_has_column(connection, "focus_profiles", "default_work_mode")? {
        connection
            .execute(
                "ALTER TABLE focus_profiles ADD COLUMN default_work_mode TEXT NOT NULL DEFAULT 'allow'",
                [],
            )
            .map_err(|error| format!("failed to add default work mode to focus profiles: {error}"))?;
    }

    if !table_has_column(connection, "focus_profiles", "default_break_mode")? {
        connection
            .execute(
                "ALTER TABLE focus_profiles ADD COLUMN default_break_mode TEXT NOT NULL DEFAULT 'allow'",
                [],
            )
            .map_err(|error| format!("failed to add default break mode to focus profiles: {error}"))?;
    }

    if !table_has_column(connection, "app_tags", "color")? {
        connection
            .execute(
                "ALTER TABLE app_tags ADD COLUMN color TEXT NOT NULL DEFAULT '#b4befe'",
                [],
            )
            .map_err(|error| format!("failed to add color to app tags: {error}"))?;
    }

    if !table_has_column(connection, "focus_sessions", "phase")? {
        connection
            .execute(
                "ALTER TABLE focus_sessions ADD COLUMN phase TEXT NOT NULL DEFAULT 'work'",
                [],
            )
            .map_err(|error| format!("failed to add phase to focus sessions: {error}"))?;
    }

    connection
        .execute_batch(
            r#"
            DELETE FROM app_usage_daily
            WHERE bundle_id = 'com.apple.loginwindow' OR lower(app_name) = 'loginwindow';

            DELETE FROM app_usage_hourly
            WHERE bundle_id = 'com.apple.loginwindow' OR lower(app_name) = 'loginwindow';

            DELETE FROM app_usage_events
            WHERE bundle_id = 'com.apple.loginwindow' OR lower(app_name) = 'loginwindow';
            "#,
        )
        .map_err(|error| format!("failed to remove ignored app usage rows: {error}"))?;

    Ok(())
}

fn default_focus_profiles() -> Vec<FocusProfile> {
    vec![
        FocusProfile {
            id: DEFAULT_FOCUS_ID.to_owned(),
            name: "Deep Work".to_owned(),
            macos_focus_name: Some("Work".to_owned()),
            color: "#f4f4f5".to_owned(),
            work_minutes: 25,
            break_minutes: 5,
            rounds: 1,
            default_work_mode: RuleMode::Allow,
            default_break_mode: RuleMode::Allow,
            enabled: true,
        },
        FocusProfile {
            id: "study".to_owned(),
            name: "Study".to_owned(),
            macos_focus_name: Some("Study".to_owned()),
            color: "#a1a1aa".to_owned(),
            work_minutes: 20,
            break_minutes: 5,
            rounds: 5,
            default_work_mode: RuleMode::Allow,
            default_break_mode: RuleMode::Allow,
            enabled: true,
        },
        FocusProfile {
            id: "personal".to_owned(),
            name: "Personal".to_owned(),
            macos_focus_name: Some("Personal".to_owned()),
            color: "#71717a".to_owned(),
            work_minutes: 15,
            break_minutes: 5,
            rounds: 2,
            default_work_mode: RuleMode::Allow,
            default_break_mode: RuleMode::Allow,
            enabled: true,
        },
    ]
}

fn seed_default_focus_profiles(connection: &Connection) -> Result<(), String> {
    let now = unix_timestamp();
    for profile in default_focus_profiles() {
        connection
            .execute(
                r#"
                INSERT OR IGNORE INTO focus_profiles (id, name, macos_focus_name, color, work_minutes, break_minutes, rounds, default_work_mode, default_break_mode, enabled, created_at, updated_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
                "#,
                params![
                    profile.id,
                    profile.name,
                    profile.macos_focus_name,
                    profile.color,
                    profile.work_minutes,
                    profile.break_minutes,
                    profile.rounds,
                    profile.default_work_mode.as_str(),
                    profile.default_break_mode.as_str(),
                    if profile.enabled { 1_i64 } else { 0_i64 },
                    now
                ],
            )
            .map_err(|error| format!("failed to seed focus profiles: {error}"))?;
    }

    Ok(())
}

fn seed_default_rules(connection: &Connection) -> Result<(), String> {
    let seeded: Option<String> = connection
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'default_rules_seeded'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("failed to read app metadata: {error}"))?;

    if seeded.as_deref() == Some("1") {
        return Ok(());
    }

    let now = unix_timestamp();
    for rule in default_rules() {
        connection
            .execute(
                r#"
                INSERT OR IGNORE INTO focus_rules (id, focus_id, label, bundle_id, mode, work_mode, break_mode, enabled, created_at, updated_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
                "#,
                params![
                    rule.id,
                    rule.focus_id,
                    rule.label,
                    rule.bundle_id,
                    rule.mode.as_str(),
                    rule.work_mode.as_str(),
                    rule.break_mode.as_str(),
                    if rule.enabled { 1_i64 } else { 0_i64 },
                    now
                ],
            )
            .map_err(|error| format!("failed to seed default focus rules: {error}"))?;
    }

    connection
        .execute(
            "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('default_rules_seeded', '1')",
            [],
        )
        .map_err(|error| format!("failed to write app metadata: {error}"))?;

    Ok(())
}

fn default_rules() -> Vec<FocusRule> {
    vec![
        FocusRule {
            id: "telegram".to_owned(),
            focus_id: DEFAULT_FOCUS_ID.to_owned(),
            label: "Telegram".to_owned(),
            bundle_id: "ru.keepcoder.Telegram".to_owned(),
            mode: RuleMode::Block,
            work_mode: RuleMode::Block,
            break_mode: RuleMode::Allow,
            enabled: true,
        },
        FocusRule {
            id: "spotify".to_owned(),
            focus_id: DEFAULT_FOCUS_ID.to_owned(),
            label: "Spotify".to_owned(),
            bundle_id: "com.spotify.client".to_owned(),
            mode: RuleMode::Veil,
            work_mode: RuleMode::Veil,
            break_mode: RuleMode::Allow,
            enabled: true,
        },
        FocusRule {
            id: "arc".to_owned(),
            focus_id: DEFAULT_FOCUS_ID.to_owned(),
            label: "Arc / browser".to_owned(),
            bundle_id: "company.thebrowser.Browser".to_owned(),
            mode: RuleMode::Veil,
            work_mode: RuleMode::Veil,
            break_mode: RuleMode::Allow,
            enabled: true,
        },
    ]
}

fn unix_timestamp() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default()
}

fn normalize_rule_id(value: &str) -> String {
    let mut id = String::new();
    for character in value.trim().chars() {
        if character.is_alphanumeric() {
            for lower in character.to_lowercase() {
                id.push(lower);
            }
        } else {
            id.push('-');
        }
    }

    while id.contains("--") {
        id = id.replace("--", "-");
    }

    let id = id.trim_matches('-').to_owned();
    if !id.is_empty() {
        return id;
    }

    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in value.trim().as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(1_099_511_628_211);
    }
    format!("item-{hash:016x}")
}

fn save_focus_rule(connection: &Connection, rule: FocusRule) -> Result<FocusRule, String> {
    let now = unix_timestamp();
    let focus_id = if rule.focus_id.trim().is_empty() {
        DEFAULT_FOCUS_ID.to_owned()
    } else {
        normalize_rule_id(&rule.focus_id)
    };
    let id = if rule.id.trim().is_empty() {
        normalize_rule_id(&format!("{}-{}-{}", focus_id, rule.bundle_id, rule.label))
    } else {
        normalize_rule_id(&rule.id)
    };
    let saved = FocusRule {
        id,
        focus_id,
        label: rule.label.trim().to_owned(),
        bundle_id: rule.bundle_id.trim().to_owned(),
        mode: rule.mode,
        work_mode: rule.work_mode,
        break_mode: rule.break_mode,
        enabled: rule.enabled,
    };

    if saved.label.is_empty() {
        return Err("rule label cannot be empty".to_owned());
    }
    if saved.bundle_id.is_empty() {
        return Err("rule bundle id cannot be empty".to_owned());
    }

    connection
        .execute(
            r#"
            INSERT INTO focus_rules (id, focus_id, label, bundle_id, mode, work_mode, break_mode, enabled, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
            ON CONFLICT(id) DO UPDATE SET
                focus_id = excluded.focus_id,
                label = excluded.label,
                bundle_id = excluded.bundle_id,
                mode = excluded.mode,
                work_mode = excluded.work_mode,
                break_mode = excluded.break_mode,
                enabled = excluded.enabled,
                updated_at = excluded.updated_at
            "#,
            params![
                saved.id,
                saved.focus_id,
                saved.label,
                saved.bundle_id,
                saved.mode.as_str(),
                saved.work_mode.as_str(),
                saved.break_mode.as_str(),
                if saved.enabled { 1_i64 } else { 0_i64 },
                now
            ],
        )
        .map_err(|error| format!("failed to save focus rule: {error}"))?;

    Ok(saved)
}

fn load_focus_rules(connection: &Connection, focus_id: &str) -> Result<Vec<FocusRule>, String> {
    let mut statement = connection
        .prepare(
            r#"
            SELECT id, focus_id, label, bundle_id, mode, work_mode, break_mode, enabled
            FROM focus_rules
            WHERE focus_id = ?1
            ORDER BY enabled DESC, label COLLATE NOCASE ASC
            "#,
        )
        .map_err(|error| format!("failed to prepare focus rule query: {error}"))?;

    let rows = statement
        .query_map(params![focus_id], |row| {
            let mode: String = row.get(4)?;
            let work_mode: String = row.get(5)?;
            let break_mode: String = row.get(6)?;
            let enabled: i64 = row.get(7)?;
            Ok(FocusRule {
                id: row.get(0)?,
                focus_id: row.get(1)?,
                label: row.get(2)?,
                bundle_id: row.get(3)?,
                mode: RuleMode::from_str(&mode),
                work_mode: RuleMode::from_str(&work_mode),
                break_mode: RuleMode::from_str(&break_mode),
                enabled: enabled != 0,
            })
        })
        .map_err(|error| format!("failed to query focus rules: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read focus rules: {error}"))
}

fn load_focus_profiles(connection: &Connection) -> Result<Vec<FocusProfile>, String> {
    let mut statement = connection
        .prepare(
            r#"
            SELECT id, name, macos_focus_name, color, work_minutes, break_minutes, rounds, default_work_mode, default_break_mode, enabled
            FROM focus_profiles
            ORDER BY enabled DESC, created_at ASC, name COLLATE NOCASE ASC
            "#,
        )
        .map_err(|error| format!("failed to prepare focus profiles query: {error}"))?;

    let rows = statement
        .query_map([], |row| {
            let default_work_mode: String = row.get(7)?;
            let default_break_mode: String = row.get(8)?;
            let enabled: i64 = row.get(9)?;
            Ok(FocusProfile {
                id: row.get(0)?,
                name: row.get(1)?,
                macos_focus_name: row.get(2)?,
                color: row.get(3)?,
                work_minutes: row.get(4)?,
                break_minutes: row.get(5)?,
                rounds: row.get(6)?,
                default_work_mode: RuleMode::from_str(&default_work_mode),
                default_break_mode: RuleMode::from_str(&default_break_mode),
                enabled: enabled != 0,
            })
        })
        .map_err(|error| format!("failed to query focus profiles: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read focus profiles: {error}"))
}

fn save_focus_profile(
    connection: &Connection,
    profile: FocusProfile,
) -> Result<FocusProfile, String> {
    let now = unix_timestamp();
    let id = if profile.id.trim().is_empty() {
        normalize_rule_id(&profile.name)
    } else {
        normalize_rule_id(&profile.id)
    };
    let macos_focus_name = profile
        .macos_focus_name
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let saved = FocusProfile {
        id,
        name: profile.name.trim().to_owned(),
        macos_focus_name,
        color: if profile.color.trim().is_empty() {
            "#f4f4f5".to_owned()
        } else {
            profile.color.trim().to_owned()
        },
        work_minutes: clamp_focus_minutes(
            profile.work_minutes,
            default_focus_work_minutes(),
            1,
            180,
        ),
        break_minutes: clamp_focus_minutes(
            profile.break_minutes,
            default_focus_break_minutes(),
            0,
            60,
        ),
        rounds: profile.rounds.max(1).min(12),
        default_work_mode: profile.default_work_mode,
        default_break_mode: profile.default_break_mode,
        enabled: profile.enabled,
    };

    if saved.id.is_empty() {
        return Err("focus profile id cannot be empty".to_owned());
    }
    if saved.name.is_empty() {
        return Err("focus profile name cannot be empty".to_owned());
    }

    connection
            .execute(
                r#"
            INSERT INTO focus_profiles (id, name, macos_focus_name, color, work_minutes, break_minutes, rounds, default_work_mode, default_break_mode, enabled, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                macos_focus_name = excluded.macos_focus_name,
                color = excluded.color,
                work_minutes = excluded.work_minutes,
                break_minutes = excluded.break_minutes,
                rounds = excluded.rounds,
                default_work_mode = excluded.default_work_mode,
                default_break_mode = excluded.default_break_mode,
                enabled = excluded.enabled,
                updated_at = excluded.updated_at
            "#,
                params![
                    saved.id,
                    saved.name,
                    saved.macos_focus_name,
                    saved.color,
                    saved.work_minutes,
                    saved.break_minutes,
                    saved.rounds,
                    saved.default_work_mode.as_str(),
                    saved.default_break_mode.as_str(),
                    if saved.enabled { 1_i64 } else { 0_i64 },
                    now
                ],
        )
        .map_err(|error| format!("failed to save focus profile: {error}"))?;

    Ok(saved)
}

fn classify_usage(
    connection: &Connection,
    active_app: &ActiveApp,
) -> Result<UsageCategory, String> {
    if active_app.bundle_id != "unknown.frontmost-application" {
        let mode: Option<String> = connection
            .query_row(
                "SELECT work_mode FROM focus_rules WHERE enabled = 1 AND bundle_id = ?1 LIMIT 1",
                params![active_app.bundle_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("failed to classify app usage: {error}"))?;

        if let Some(mode) = mode {
            return Ok(match mode.as_str() {
                "block" => UsageCategory::Distracting,
                "allow" => UsageCategory::Deep,
                _ => UsageCategory::Neutral,
            });
        }
    }

    let haystack = format!("{} {}", active_app.name, active_app.bundle_id).to_lowercase();

    if [
        "xcode",
        "cursor",
        "vscode",
        "visual studio code",
        "jetbrains",
        "terminal",
        "iterm",
        "warp",
    ]
    .iter()
    .any(|needle| haystack.contains(needle))
    {
        return Ok(UsageCategory::Deep);
    }

    if [
        "telegram",
        "discord",
        "twitter",
        "x.com",
        "instagram",
        "tiktok",
        "youtube",
        "reddit",
    ]
    .iter()
    .any(|needle| haystack.contains(needle))
    {
        return Ok(UsageCategory::Distracting);
    }

    Ok(UsageCategory::Neutral)
}

fn is_ignored_usage_app(bundle_id: &str, app_name: &str) -> bool {
    bundle_id == "com.apple.loginwindow" || app_name.eq_ignore_ascii_case("loginwindow")
}

fn load_today_summary(connection: &Connection) -> Result<UsageSummary, String> {
    let mut statement = connection
        .prepare(
            r#"
            SELECT app_name, bundle_id, category, seconds
            FROM app_usage_daily
            WHERE day = date('now', 'localtime')
            ORDER BY seconds DESC, app_name COLLATE NOCASE ASC
            LIMIT 12
            "#,
        )
        .map_err(|error| format!("failed to prepare app usage summary: {error}"))?;

    let rows = statement
        .query_map([], |row| {
            let seconds: i64 = row.get(3)?;
            let category: String = row.get(2)?;
            Ok(TrackedApp {
                name: row.get(0)?,
                bundle_id: row.get(1)?,
                category: UsageCategory::from_str(&category),
                minutes: (seconds + 59) / 60,
                seconds,
            })
        })
        .map_err(|error| format!("failed to query app usage summary: {error}"))?;

    let apps = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read app usage summary: {error}"))?;

    let mut browser_statement = connection
        .prepare(
            r#"
            SELECT hostname, title, browser, seconds
            FROM browser_usage_daily
            WHERE day = date('now', 'localtime')
            ORDER BY seconds DESC, hostname COLLATE NOCASE ASC
            LIMIT 12
            "#,
        )
        .map_err(|error| format!("failed to prepare browser usage summary: {error}"))?;

    let browser_rows = browser_statement
        .query_map([], |row| {
            let seconds: i64 = row.get(3)?;
            Ok(BrowserActivity {
                hostname: row.get(0)?,
                title: row.get(1)?,
                browser: row.get(2)?,
                minutes: (seconds + 59) / 60,
                seconds,
            })
        })
        .map_err(|error| format!("failed to query browser usage summary: {error}"))?;

    let browser = browser_rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read browser usage summary: {error}"))?;

    let (total_seconds, deep_seconds, distraction_seconds): (i64, i64, i64) = connection
        .query_row(
            r#"
            SELECT
                COALESCE(SUM(seconds), 0),
                COALESCE(SUM(CASE WHEN category = 'deep' THEN seconds ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'distracting' THEN seconds ELSE 0 END), 0)
            FROM app_usage_daily
            WHERE day = date('now', 'localtime')
            "#,
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| format!("failed to read usage totals: {error}"))?;

    let now = unix_timestamp();
    let (focus_seconds, focus_work_seconds, focus_break_seconds, focus_sessions): (i64, i64, i64, i64) = connection
        .query_row(
            r#"
            SELECT
                COALESCE(SUM(CASE WHEN COALESCE(ended_at, ?1) > started_at THEN COALESCE(ended_at, ?1) - started_at ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN phase = 'work' AND COALESCE(ended_at, ?1) > started_at THEN COALESCE(ended_at, ?1) - started_at ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN phase = 'break' AND COALESCE(ended_at, ?1) > started_at THEN COALESCE(ended_at, ?1) - started_at ELSE 0 END), 0),
                COUNT(*)
            FROM focus_sessions
            WHERE date(started_at, 'unixepoch', 'localtime') = date('now', 'localtime')
            "#,
            params![now],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|error| format!("failed to read focus summary: {error}"))?;

    let browser_seconds: i64 = connection
        .query_row(
            r#"
            SELECT COALESCE(SUM(seconds), 0)
            FROM browser_usage_daily
            WHERE day = date('now', 'localtime')
            "#,
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("failed to read browser usage totals: {error}"))?;

    let hourly_usage = load_hourly_usage(connection, "day")?;
    let app_hourly_usage = load_app_hourly_usage(connection, "day")?;
    let timeline_usage = load_usage_timeline(connection, "day")?;
    let app_timeline_usage = load_app_usage_timeline(connection, "day")?;
    let focus_intervals = load_focus_intervals(connection, "day")?;

    Ok(UsageSummary {
        apps,
        browser,
        hourly_usage,
        app_hourly_usage,
        timeline_usage,
        app_timeline_usage,
        focus_intervals,
        total_minutes: (total_seconds + 59) / 60,
        deep_minutes: (deep_seconds + 59) / 60,
        distraction_minutes: (distraction_seconds + 59) / 60,
        browser_minutes: (browser_seconds + 59) / 60,
        focus_minutes: focus_seconds / 60,
        focus_work_minutes: focus_work_seconds / 60,
        focus_break_minutes: focus_break_seconds / 60,
        focus_sessions,
    })
}

fn usage_day_filter(period: &str, table_alias: &str) -> Result<String, String> {
    let day_column = if table_alias.is_empty() {
        "day".to_owned()
    } else {
        format!("{table_alias}.day")
    };

    match period {
        "day" => Ok(format!("{day_column} = date('now', 'localtime')")),
        "week" => Ok(format!(
            "{day_column} >= date('now', 'localtime', '-6 days')"
        )),
        "month" => Ok(format!(
            "{day_column} >= date('now', 'localtime', '-29 days')"
        )),
        "year" => Ok(format!(
            "{day_column} >= date('now', 'localtime', '-364 days')"
        )),
        "all" => Ok("1 = 1".to_owned()),
        _ => Err("unknown usage period".to_owned()),
    }
}

fn usage_focus_filter(period: &str) -> Result<String, String> {
    match period {
        "day" => {
            Ok("date(started_at, 'unixepoch', 'localtime') = date('now', 'localtime')".to_owned())
        }
        "week" => Ok(
            "date(started_at, 'unixepoch', 'localtime') >= date('now', 'localtime', '-6 days')"
                .to_owned(),
        ),
        "month" => Ok(
            "date(started_at, 'unixepoch', 'localtime') >= date('now', 'localtime', '-29 days')"
                .to_owned(),
        ),
        "year" => Ok(
            "date(started_at, 'unixepoch', 'localtime') >= date('now', 'localtime', '-364 days')"
                .to_owned(),
        ),
        "all" => Ok("1 = 1".to_owned()),
        _ => Err("unknown usage period".to_owned()),
    }
}

fn load_hourly_usage(connection: &Connection, period: &str) -> Result<Vec<HourlyUsage>, String> {
    let hourly_filter = usage_day_filter(period, "hourly")?;
    let mut statement = connection
        .prepare(&format!(
            r#"
            SELECT hourly.hour, COALESCE(SUM(hourly.seconds), 0) AS seconds
            FROM app_usage_hourly hourly
            WHERE {hourly_filter}
            GROUP BY hourly.hour
            ORDER BY hourly.hour ASC
            "#
        ))
        .map_err(|error| format!("failed to prepare hourly usage: {error}"))?;

    let rows = statement
        .query_map([], |row| {
            Ok(HourlyUsage {
                hour: row.get(0)?,
                seconds: row.get(1)?,
            })
        })
        .map_err(|error| format!("failed to query hourly usage: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read hourly usage: {error}"))
}

fn load_app_hourly_usage(
    connection: &Connection,
    period: &str,
) -> Result<Vec<AppHourlyUsage>, String> {
    let hourly_filter = usage_day_filter(period, "hourly")?;
    let mut statement = connection
        .prepare(&format!(
            r#"
            SELECT hourly.bundle_id, hourly.hour, COALESCE(SUM(hourly.seconds), 0) AS seconds
            FROM app_usage_hourly hourly
            WHERE {hourly_filter}
            GROUP BY hourly.bundle_id, hourly.hour
            ORDER BY hourly.bundle_id COLLATE NOCASE ASC, hourly.hour ASC
            "#
        ))
        .map_err(|error| format!("failed to prepare app hourly usage: {error}"))?;

    let rows = statement
        .query_map([], |row| {
            Ok(AppHourlyUsage {
                bundle_id: row.get(0)?,
                hour: row.get(1)?,
                seconds: row.get(2)?,
            })
        })
        .map_err(|error| format!("failed to query app hourly usage: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read app hourly usage: {error}"))
}

fn load_usage_timeline(
    connection: &Connection,
    period: &str,
) -> Result<Vec<UsageTimelinePoint>, String> {
    let query = match period {
        "day" => {
            r#"
            SELECT hour AS bucket, printf('%02d', hour) AS label, COALESCE(SUM(seconds), 0) AS seconds
            FROM app_usage_hourly
            WHERE day = date('now', 'localtime')
            GROUP BY hour
            ORDER BY hour ASC
            "#
        }
        "week" => {
            r#"
            SELECT
                CAST(julianday(day) - julianday(date('now', 'localtime', '-6 days')) AS INTEGER) AS bucket,
                strftime('%m/%d', day) AS label,
                COALESCE(SUM(seconds), 0) AS seconds
            FROM app_usage_daily
            WHERE day >= date('now', 'localtime', '-6 days')
            GROUP BY day
            ORDER BY day ASC
            "#
        }
        "month" => {
            r#"
            SELECT
                CAST(julianday(day) - julianday(date('now', 'localtime', '-29 days')) AS INTEGER) AS bucket,
                strftime('%m/%d', day) AS label,
                COALESCE(SUM(seconds), 0) AS seconds
            FROM app_usage_daily
            WHERE day >= date('now', 'localtime', '-29 days')
            GROUP BY day
            ORDER BY day ASC
            "#
        }
        "year" => {
            r#"
            SELECT
                CAST(strftime('%Y', day) AS INTEGER) * 12 + CAST(strftime('%m', day) AS INTEGER)
                    - (
                        CAST(strftime('%Y', date('now', 'localtime', 'start of month', '-11 months')) AS INTEGER) * 12
                        + CAST(strftime('%m', date('now', 'localtime', 'start of month', '-11 months')) AS INTEGER)
                    ) AS bucket,
                strftime('%m/%y', day) AS label,
                COALESCE(SUM(seconds), 0) AS seconds
            FROM app_usage_daily
            WHERE day >= date('now', 'localtime', 'start of month', '-11 months')
            GROUP BY strftime('%Y-%m', day)
            ORDER BY strftime('%Y-%m', day) ASC
            "#
        }
        "all" => {
            r#"
            WITH months AS (
                SELECT DISTINCT strftime('%Y-%m', day) AS month_key, strftime('%m/%y', day) AS label
                FROM app_usage_daily
            ),
            ranked_months AS (
                SELECT month_key, label, ROW_NUMBER() OVER (ORDER BY month_key ASC) - 1 AS bucket
                FROM months
            )
            SELECT ranked_months.bucket, ranked_months.label, COALESCE(SUM(app_usage_daily.seconds), 0) AS seconds
            FROM ranked_months
            JOIN app_usage_daily ON strftime('%Y-%m', app_usage_daily.day) = ranked_months.month_key
            GROUP BY ranked_months.bucket, ranked_months.label
            ORDER BY ranked_months.bucket ASC
            "#
        }
        _ => return Err("unknown usage period".to_owned()),
    };

    let mut statement = connection
        .prepare(query)
        .map_err(|error| format!("failed to prepare usage timeline: {error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(UsageTimelinePoint {
                bucket: row.get(0)?,
                label: row.get(1)?,
                seconds: row.get(2)?,
            })
        })
        .map_err(|error| format!("failed to query usage timeline: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read usage timeline: {error}"))
}

fn load_app_usage_timeline(
    connection: &Connection,
    period: &str,
) -> Result<Vec<AppUsageTimelinePoint>, String> {
    let query = match period {
        "day" => {
            r#"
            SELECT bundle_id, hour AS bucket, printf('%02d', hour) AS label, COALESCE(SUM(seconds), 0) AS seconds
            FROM app_usage_hourly
            WHERE day = date('now', 'localtime')
            GROUP BY bundle_id, hour
            ORDER BY bundle_id COLLATE NOCASE ASC, hour ASC
            "#
        }
        "week" => {
            r#"
            SELECT
                bundle_id,
                CAST(julianday(day) - julianday(date('now', 'localtime', '-6 days')) AS INTEGER) AS bucket,
                strftime('%m/%d', day) AS label,
                COALESCE(SUM(seconds), 0) AS seconds
            FROM app_usage_daily
            WHERE day >= date('now', 'localtime', '-6 days')
            GROUP BY bundle_id, day
            ORDER BY bundle_id COLLATE NOCASE ASC, day ASC
            "#
        }
        "month" => {
            r#"
            SELECT
                bundle_id,
                CAST(julianday(day) - julianday(date('now', 'localtime', '-29 days')) AS INTEGER) AS bucket,
                strftime('%m/%d', day) AS label,
                COALESCE(SUM(seconds), 0) AS seconds
            FROM app_usage_daily
            WHERE day >= date('now', 'localtime', '-29 days')
            GROUP BY bundle_id, day
            ORDER BY bundle_id COLLATE NOCASE ASC, day ASC
            "#
        }
        "year" => {
            r#"
            SELECT
                bundle_id,
                CAST(strftime('%Y', day) AS INTEGER) * 12 + CAST(strftime('%m', day) AS INTEGER)
                    - (
                        CAST(strftime('%Y', date('now', 'localtime', 'start of month', '-11 months')) AS INTEGER) * 12
                        + CAST(strftime('%m', date('now', 'localtime', 'start of month', '-11 months')) AS INTEGER)
                    ) AS bucket,
                strftime('%m/%y', day) AS label,
                COALESCE(SUM(seconds), 0) AS seconds
            FROM app_usage_daily
            WHERE day >= date('now', 'localtime', 'start of month', '-11 months')
            GROUP BY bundle_id, strftime('%Y-%m', day)
            ORDER BY bundle_id COLLATE NOCASE ASC, strftime('%Y-%m', day) ASC
            "#
        }
        "all" => {
            r#"
            WITH months AS (
                SELECT DISTINCT strftime('%Y-%m', day) AS month_key, strftime('%m/%y', day) AS label
                FROM app_usage_daily
            ),
            ranked_months AS (
                SELECT month_key, label, ROW_NUMBER() OVER (ORDER BY month_key ASC) - 1 AS bucket
                FROM months
            )
            SELECT app_usage_daily.bundle_id, ranked_months.bucket, ranked_months.label, COALESCE(SUM(app_usage_daily.seconds), 0) AS seconds
            FROM ranked_months
            JOIN app_usage_daily ON strftime('%Y-%m', app_usage_daily.day) = ranked_months.month_key
            GROUP BY app_usage_daily.bundle_id, ranked_months.bucket, ranked_months.label
            ORDER BY app_usage_daily.bundle_id COLLATE NOCASE ASC, ranked_months.bucket ASC
            "#
        }
        _ => return Err("unknown usage period".to_owned()),
    };

    let mut statement = connection
        .prepare(query)
        .map_err(|error| format!("failed to prepare app usage timeline: {error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(AppUsageTimelinePoint {
                bundle_id: row.get(0)?,
                bucket: row.get(1)?,
                label: row.get(2)?,
                seconds: row.get(3)?,
            })
        })
        .map_err(|error| format!("failed to query app usage timeline: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read app usage timeline: {error}"))
}

fn usage_period_epoch_bounds(connection: &Connection, period: &str) -> Result<(i64, i64), String> {
    let query = match period {
        "day" => {
            "SELECT CAST(strftime('%s', date('now', 'localtime')) AS INTEGER), CAST(strftime('%s', date('now', 'localtime', '+1 day')) AS INTEGER)"
        }
        "week" => {
            "SELECT CAST(strftime('%s', date('now', 'localtime', '-6 days')) AS INTEGER), CAST(strftime('%s', date('now', 'localtime', '+1 day')) AS INTEGER)"
        }
        "month" => {
            "SELECT CAST(strftime('%s', date('now', 'localtime', '-29 days')) AS INTEGER), CAST(strftime('%s', date('now', 'localtime', '+1 day')) AS INTEGER)"
        }
        "year" => {
            "SELECT CAST(strftime('%s', date('now', 'localtime', 'start of month', '-11 months')) AS INTEGER), CAST(strftime('%s', date('now', 'localtime', 'start of month', '+1 month')) AS INTEGER)"
        }
        "all" => {
            r#"
            SELECT
                COALESCE(
                    MIN(CAST(strftime('%s', day) AS INTEGER)),
                    CAST(strftime('%s', date('now', 'localtime')) AS INTEGER)
                ),
                CAST(strftime('%s', date('now', 'localtime', '+1 day')) AS INTEGER)
            FROM app_usage_daily
            "#
        }
        _ => return Err("unknown usage period".to_owned()),
    };

    let (start_epoch, end_epoch): (i64, i64) = connection
        .query_row(query, [], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|error| format!("failed to read usage period bounds: {error}"))?;

    Ok((start_epoch, end_epoch.max(start_epoch + 1)))
}

fn load_focus_intervals(
    connection: &Connection,
    period: &str,
) -> Result<Vec<FocusInterval>, String> {
    let focus_filter = usage_focus_filter(period)?;
    let now = unix_timestamp();
    let (period_start, period_end) = usage_period_epoch_bounds(connection, period)?;
    let period_seconds = (period_end - period_start).max(1) as f64;
    let mut statement = connection
        .prepare(&format!(
            r#"
            SELECT
                CAST(strftime('%H', started_at, 'unixepoch', 'localtime') AS INTEGER) * 60
                    + CAST(strftime('%M', started_at, 'unixepoch', 'localtime') AS INTEGER),
                CAST(strftime('%H', COALESCE(ended_at, ?1), 'unixepoch', 'localtime') AS INTEGER) * 60
                    + CAST(strftime('%M', COALESCE(ended_at, ?1), 'unixepoch', 'localtime') AS INTEGER),
                started_at,
                COALESCE(ended_at, ?1),
                CASE
                    WHEN COALESCE(ended_at, ?1) > started_at THEN COALESCE(ended_at, ?1) - started_at
                    ELSE 0
                END,
                completed
            FROM focus_sessions
            WHERE {focus_filter}
                AND COALESCE(ended_at, ?1) >= ?2
                AND started_at <= ?3
            ORDER BY started_at DESC
            LIMIT 240
            "#
        ))
        .map_err(|error| format!("failed to prepare focus intervals: {error}"))?;

    let rows = statement
        .query_map(params![now, period_start, period_end], |row| {
            let started_at: i64 = row.get(2)?;
            let ended_at: i64 = row.get(3)?;
            let completed: i64 = row.get(5)?;
            let clamped_start = started_at.max(period_start).min(period_end);
            let clamped_end = ended_at.max(period_start).min(period_end);
            Ok(FocusInterval {
                start_minute: row.get(0)?,
                end_minute: row.get(1)?,
                start_position: ((clamped_start - period_start) as f64 / period_seconds) * 100.0,
                end_position: ((clamped_end - period_start) as f64 / period_seconds) * 100.0,
                seconds: row.get(4)?,
                completed: completed == 1,
            })
        })
        .map_err(|error| format!("failed to query focus intervals: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read focus intervals: {error}"))
}

fn load_usage_summary(connection: &Connection, period: &str) -> Result<UsageSummary, String> {
    let usage_filter = usage_day_filter(period, "usage")?;
    let browser_filter = usage_day_filter(period, "browser_usage_daily")?;
    let total_filter = usage_day_filter(period, "app_usage_daily")?;
    let focus_filter = usage_focus_filter(period)?;

    let mut statement = connection
        .prepare(&format!(
            r#"
            SELECT
                usage.bundle_id,
                COALESCE(
                    (
                        SELECT latest.app_name
                        FROM app_usage_daily latest
                        WHERE latest.bundle_id = usage.bundle_id
                        ORDER BY latest.day DESC, latest.updated_at DESC
                        LIMIT 1
                    ),
                    'Unknown'
                ) AS app_name,
                COALESCE(
                    (
                        SELECT latest.category
                        FROM app_usage_daily latest
                        WHERE latest.bundle_id = usage.bundle_id
                        ORDER BY latest.day DESC, latest.updated_at DESC
                        LIMIT 1
                    ),
                    'neutral'
                ) AS category,
                COALESCE(SUM(usage.seconds), 0) AS seconds
            FROM app_usage_daily usage
            WHERE {usage_filter}
            GROUP BY usage.bundle_id
            ORDER BY seconds DESC, app_name COLLATE NOCASE ASC
            LIMIT 24
            "#
        ))
        .map_err(|error| format!("failed to prepare usage summary: {error}"))?;

    let rows = statement
        .query_map([], |row| {
            let seconds: i64 = row.get(3)?;
            let category: String = row.get(2)?;
            Ok(TrackedApp {
                name: row.get(1)?,
                bundle_id: row.get(0)?,
                category: UsageCategory::from_str(&category),
                minutes: (seconds + 59) / 60,
                seconds,
            })
        })
        .map_err(|error| format!("failed to query usage summary: {error}"))?;

    let apps = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read usage summary: {error}"))?;

    let mut browser_statement = connection
        .prepare(&format!(
            r#"
            SELECT
                browser_usage_daily.hostname,
                COALESCE(
                    (
                        SELECT latest.title
                        FROM browser_usage_daily latest
                        WHERE latest.hostname = browser_usage_daily.hostname
                        ORDER BY latest.day DESC, latest.updated_at DESC
                        LIMIT 1
                    ),
                    ''
                ) AS title,
                COALESCE(
                    (
                        SELECT latest.browser
                        FROM browser_usage_daily latest
                        WHERE latest.hostname = browser_usage_daily.hostname
                        ORDER BY latest.day DESC, latest.updated_at DESC
                        LIMIT 1
                    ),
                    'Browser'
                ) AS browser,
                COALESCE(SUM(browser_usage_daily.seconds), 0) AS seconds
            FROM browser_usage_daily
            WHERE {browser_filter}
            GROUP BY browser_usage_daily.hostname
            ORDER BY seconds DESC, browser_usage_daily.hostname COLLATE NOCASE ASC
            LIMIT 12
            "#
        ))
        .map_err(|error| format!("failed to prepare browser usage summary: {error}"))?;

    let browser_rows = browser_statement
        .query_map([], |row| {
            let seconds: i64 = row.get(3)?;
            Ok(BrowserActivity {
                hostname: row.get(0)?,
                title: row.get(1)?,
                browser: row.get(2)?,
                minutes: (seconds + 59) / 60,
                seconds,
            })
        })
        .map_err(|error| format!("failed to query browser usage summary: {error}"))?;

    let browser = browser_rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("failed to read browser usage summary: {error}"))?;

    let (total_seconds, deep_seconds, distraction_seconds): (i64, i64, i64) = connection
        .query_row(
            &format!(
                r#"
                SELECT
                    COALESCE(SUM(seconds), 0),
                    COALESCE(SUM(CASE WHEN category = 'deep' THEN seconds ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN category = 'distracting' THEN seconds ELSE 0 END), 0)
                FROM app_usage_daily
                WHERE {total_filter}
                "#
            ),
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| format!("failed to read usage totals: {error}"))?;

    let browser_seconds: i64 = connection
        .query_row(
            &format!(
                r#"
                SELECT COALESCE(SUM(seconds), 0)
                FROM browser_usage_daily
                WHERE {browser_filter}
                "#
            ),
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("failed to read browser usage totals: {error}"))?;

    let now = unix_timestamp();
    let (focus_seconds, focus_work_seconds, focus_break_seconds, focus_sessions): (i64, i64, i64, i64) = connection
        .query_row(
            &format!(
                r#"
                SELECT
                    COALESCE(SUM(CASE WHEN COALESCE(ended_at, ?1) > started_at THEN COALESCE(ended_at, ?1) - started_at ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN phase = 'work' AND COALESCE(ended_at, ?1) > started_at THEN COALESCE(ended_at, ?1) - started_at ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN phase = 'break' AND COALESCE(ended_at, ?1) > started_at THEN COALESCE(ended_at, ?1) - started_at ELSE 0 END), 0),
                    COUNT(*)
                FROM focus_sessions
                WHERE {focus_filter}
                "#
            ),
            params![now],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|error| format!("failed to read focus summary: {error}"))?;

    let hourly_usage = load_hourly_usage(connection, period)?;
    let app_hourly_usage = load_app_hourly_usage(connection, period)?;
    let timeline_usage = load_usage_timeline(connection, period)?;
    let app_timeline_usage = load_app_usage_timeline(connection, period)?;
    let focus_intervals = load_focus_intervals(connection, period)?;

    Ok(UsageSummary {
        apps,
        browser,
        hourly_usage,
        app_hourly_usage,
        timeline_usage,
        app_timeline_usage,
        focus_intervals,
        total_minutes: (total_seconds + 59) / 60,
        deep_minutes: (deep_seconds + 59) / 60,
        distraction_minutes: (distraction_seconds + 59) / 60,
        browser_minutes: (browser_seconds + 59) / 60,
        focus_minutes: focus_seconds / 60,
        focus_work_minutes: focus_work_seconds / 60,
        focus_break_minutes: focus_break_seconds / 60,
        focus_sessions,
    })
}

fn normalize_app_tag(value: &str) -> Result<String, String> {
    let tag = value
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-");
    let tag = tag
        .chars()
        .filter(|character| !character.is_control())
        .take(32)
        .collect::<String>();

    if tag.is_empty() {
        return Err("tag cannot be empty".to_owned());
    }

    Ok(tag)
}

fn default_tag_color(tag: &str) -> String {
    const COLORS: [&str; 14] = [
        "#f5e0dc", "#f2cdcd", "#f5c2e7", "#cba6f7", "#f38ba8", "#eba0ac", "#fab387", "#f9e2af",
        "#a6e3a1", "#94e2d5", "#89dceb", "#74c7ec", "#89b4fa", "#b4befe",
    ];
    let index = tag
        .bytes()
        .fold(0_usize, |sum, byte| sum.wrapping_add(byte as usize))
        % COLORS.len();
    COLORS[index].to_owned()
}

fn normalize_tag_color(value: Option<&str>, tag: &str) -> String {
    const COLORS: [&str; 14] = [
        "#f5e0dc", "#f2cdcd", "#f5c2e7", "#cba6f7", "#f38ba8", "#eba0ac", "#fab387", "#f9e2af",
        "#a6e3a1", "#94e2d5", "#89dceb", "#74c7ec", "#89b4fa", "#b4befe",
    ];
    let Some(color) = value.map(str::trim) else {
        return default_tag_color(tag);
    };
    let color = color.to_lowercase();

    if COLORS.contains(&color.as_str()) {
        return color;
    }

    default_tag_color(tag)
}

fn normalize_bundle_id(value: &str) -> Result<String, String> {
    let bundle_id = value.trim().chars().take(180).collect::<String>();
    if bundle_id.is_empty() {
        return Err("bundle id cannot be empty".to_owned());
    }

    Ok(bundle_id)
}

fn load_app_catalog(connection: &Connection) -> Result<Vec<AppCatalogItem>, String> {
    let mut tag_map: HashMap<String, Vec<AppTag>> = HashMap::new();
    let mut tag_statement = connection
        .prepare(
            r#"
            SELECT bundle_id, tag, color
            FROM app_tags
            ORDER BY tag COLLATE NOCASE ASC
            "#,
        )
        .map_err(|error| format!("failed to prepare app tags query: {error}"))?;
    let tag_rows = tag_statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|error| format!("failed to query app tags: {error}"))?;

    for row in tag_rows {
        let (bundle_id, tag, color) =
            row.map_err(|error| format!("failed to read app tag: {error}"))?;
        tag_map.entry(bundle_id).or_default().push(AppTag {
            color: normalize_tag_color(color.as_deref(), &tag),
            name: tag,
        });
    }

    let mut catalog: HashMap<String, AppCatalogItem> = HashMap::new();

    let mut statement = connection
        .prepare(
            r#"
            SELECT
                usage.bundle_id,
                COALESCE(
                    (
                        SELECT latest.app_name
                        FROM app_usage_daily latest
                        WHERE latest.bundle_id = usage.bundle_id
                        ORDER BY latest.day DESC, latest.updated_at DESC
                        LIMIT 1
                    ),
                    'Unknown'
                ) AS app_name,
                COALESCE(
                    (
                        SELECT latest.category
                        FROM app_usage_daily latest
                        WHERE latest.bundle_id = usage.bundle_id
                        ORDER BY latest.day DESC, latest.updated_at DESC
                        LIMIT 1
                    ),
                    'neutral'
                ) AS category,
                COALESCE(SUM(usage.seconds), 0) AS total_seconds,
                COALESCE(SUM(CASE WHEN usage.day = date('now', 'localtime') THEN usage.seconds ELSE 0 END), 0) AS today_seconds
            FROM app_usage_daily usage
            GROUP BY usage.bundle_id
            ORDER BY total_seconds DESC, app_name COLLATE NOCASE ASC
            "#,
        )
        .map_err(|error| format!("failed to prepare app catalog query: {error}"))?;

    let rows = statement
        .query_map([], |row| {
            let bundle_id: String = row.get(0)?;
            let category: String = row.get(2)?;
            let total_seconds: i64 = row.get(3)?;
            let today_seconds: i64 = row.get(4)?;
            Ok(AppCatalogItem {
                name: row.get(1)?,
                bundle_id: bundle_id.clone(),
                category: UsageCategory::from_str(&category),
                total_minutes: (total_seconds + 59) / 60,
                total_seconds,
                today_minutes: (today_seconds + 59) / 60,
                today_seconds,
                tags: tag_map.get(&bundle_id).cloned().unwrap_or_default(),
            })
        })
        .map_err(|error| format!("failed to query app catalog: {error}"))?;

    for row in rows {
        let item = row.map_err(|error| format!("failed to read app catalog: {error}"))?;
        catalog.insert(item.bundle_id.clone(), item);
    }

    for app in installed_apps() {
        catalog
            .entry(app.bundle_id.clone())
            .or_insert_with(|| AppCatalogItem {
                name: app.name.clone(),
                bundle_id: app.bundle_id.clone(),
                category: UsageCategory::Neutral,
                total_minutes: 0,
                total_seconds: 0,
                today_minutes: 0,
                today_seconds: 0,
                tags: tag_map.get(&app.bundle_id).cloned().unwrap_or_default(),
            });
    }

    for (bundle_id, tags) in tag_map {
        catalog
            .entry(bundle_id.clone())
            .or_insert_with(|| AppCatalogItem {
                name: bundle_id.clone(),
                bundle_id: bundle_id.clone(),
                category: UsageCategory::Neutral,
                total_minutes: 0,
                total_seconds: 0,
                today_minutes: 0,
                today_seconds: 0,
                tags,
            });
    }

    let mut apps = catalog.into_values().collect::<Vec<_>>();
    apps.sort_by(|left, right| {
        right
            .total_seconds
            .cmp(&left.total_seconds)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.bundle_id.cmp(&right.bundle_id))
    });

    Ok(apps)
}

fn record_browser_sample(connection: &Connection, sample: BrowserSample) -> Result<(), String> {
    let hostname = normalize_hostname(&sample.hostname)
        .ok_or_else(|| "browser sample hostname cannot be empty".to_owned())?;
    let title = sample
        .title
        .unwrap_or_default()
        .trim()
        .chars()
        .take(180)
        .collect::<String>();
    let browser = sample
        .browser
        .unwrap_or_else(|| "Browser".to_owned())
        .trim()
        .chars()
        .take(60)
        .collect::<String>();
    let seconds = sample.seconds.unwrap_or(15).clamp(1, 60);
    let now = unix_timestamp();

    connection
        .execute(
            r#"
            INSERT INTO browser_usage_daily (day, hostname, title, browser, seconds, updated_at)
            VALUES (date('now', 'localtime'), ?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(day, hostname) DO UPDATE SET
                title = excluded.title,
                browser = excluded.browser,
                seconds = browser_usage_daily.seconds + excluded.seconds,
                updated_at = excluded.updated_at
            "#,
            params![hostname, title, browser, seconds, now],
        )
        .map_err(|error| format!("failed to record browser usage sample: {error}"))?;

    Ok(())
}

fn record_app_usage_sample(
    connection: &Connection,
    active_app: ActiveApp,
    seconds: i64,
) -> Result<(), String> {
    let now = unix_timestamp();
    let seconds = seconds.clamp(1, 60);
    let app_name = if active_app.name.trim().is_empty() {
        "Unknown".to_owned()
    } else {
        active_app.name.trim().to_owned()
    };
    let bundle_id = if active_app.bundle_id.trim().is_empty() {
        "unknown.frontmost-application".to_owned()
    } else {
        active_app.bundle_id.trim().to_owned()
    };

    if is_ignored_usage_app(&bundle_id, &app_name) {
        return Ok(());
    }

    let category = classify_usage(connection, &active_app)?;

    connection
        .execute(
            r#"
            INSERT INTO app_usage_daily (day, bundle_id, app_name, category, seconds, updated_at)
            VALUES (date('now', 'localtime'), ?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(day, bundle_id) DO UPDATE SET
                app_name = excluded.app_name,
                category = excluded.category,
                seconds = app_usage_daily.seconds + excluded.seconds,
                updated_at = excluded.updated_at
            "#,
            params![bundle_id, app_name, category.as_str(), seconds, now],
        )
        .map_err(|error| format!("failed to record app usage sample: {error}"))?;

    connection
        .execute(
            r#"
            INSERT INTO app_usage_hourly (day, hour, bundle_id, app_name, category, seconds, updated_at)
            VALUES (
                date('now', 'localtime'),
                CAST(strftime('%H', 'now', 'localtime') AS INTEGER),
                ?1,
                ?2,
                ?3,
                ?4,
                ?5
            )
            ON CONFLICT(day, hour, bundle_id) DO UPDATE SET
                app_name = excluded.app_name,
                category = excluded.category,
                seconds = app_usage_hourly.seconds + excluded.seconds,
                updated_at = excluded.updated_at
            "#,
            params![bundle_id, app_name, category.as_str(), seconds, now],
        )
        .map_err(|error| format!("failed to record hourly app usage sample: {error}"))?;

    connection
        .execute(
            r#"
            INSERT INTO app_usage_events (started_at, ended_at, day, hour, bundle_id, app_name, category, seconds)
            VALUES (
                ?1,
                ?2,
                date(?2, 'unixepoch', 'localtime'),
                CAST(strftime('%H', ?2, 'unixepoch', 'localtime') AS INTEGER),
                ?3,
                ?4,
                ?5,
                ?6
            )
            "#,
            params![now - seconds, now, bundle_id, app_name, category.as_str(), seconds],
        )
        .map_err(|error| format!("failed to record app usage event: {error}"))?;

    Ok(())
}

fn start_usage_sampler(app: AppHandle) {
    if USAGE_SAMPLER_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }

    thread::spawn(move || loop {
        match get_active_app().and_then(|active_app| {
            let connection = database(&app)?;
            record_app_usage_sample(&connection, active_app, 3)
        }) {
            Ok(()) => {}
            Err(error) => eprintln!("FocusVeil usage sampler error: {error}"),
        }

        thread::sleep(Duration::from_secs(3));
    });
}

fn normalize_hostname(value: &str) -> Option<String> {
    let host = value
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .split('/')
        .next()
        .unwrap_or_default()
        .split('@')
        .last()
        .unwrap_or_default()
        .split(':')
        .next()
        .unwrap_or_default()
        .trim()
        .trim_start_matches("www.")
        .to_lowercase();

    if host.is_empty() || host == "newtab" || host == "extensions" {
        None
    } else {
        Some(host)
    }
}

fn start_browser_bridge(app: AppHandle) {
    if BROWSER_BRIDGE_RUNNING.load(Ordering::SeqCst) {
        return;
    }

    let address = format!("127.0.0.1:{BROWSER_BRIDGE_PORT}");
    let Ok(listener) = TcpListener::bind(&address) else {
        return;
    };

    BROWSER_BRIDGE_RUNNING.store(true, Ordering::SeqCst);
    thread::spawn(move || {
        for stream in listener.incoming() {
            let app = app.clone();
            match stream {
                Ok(stream) => {
                    thread::spawn(move || {
                        if let Err(error) = handle_browser_bridge_request(stream, &app) {
                            eprintln!("browser bridge request failed: {error}");
                        }
                    });
                }
                Err(error) => {
                    eprintln!("browser bridge accept failed: {error}");
                    break;
                }
            }
        }

        BROWSER_BRIDGE_RUNNING.store(false, Ordering::SeqCst);
    });
}

fn handle_browser_bridge_request(mut stream: TcpStream, app: &AppHandle) -> Result<(), String> {
    stream
        .set_read_timeout(Some(Duration::from_millis(900)))
        .map_err(|error| format!("failed to set bridge read timeout: {error}"))?;

    let mut buffer = Vec::with_capacity(4096);
    let mut chunk = [0_u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                buffer.extend_from_slice(&chunk[..count]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                    let content_length = parse_content_length(&buffer);
                    if let Some(header_end) = find_header_end(&buffer) {
                        let body_len = buffer.len().saturating_sub(header_end);
                        if body_len >= content_length {
                            break;
                        }
                    }
                }
                if buffer.len() > 32 * 1024 {
                    return Err("browser bridge request is too large".to_owned());
                }
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.kind() == std::io::ErrorKind::TimedOut =>
            {
                break;
            }
            Err(error) => return Err(format!("failed to read browser bridge request: {error}")),
        }
    }

    let request = String::from_utf8_lossy(&buffer);
    let mut lines = request.lines();
    let request_line = lines.next().unwrap_or_default();

    if request_line.starts_with("OPTIONS ") {
        write_http_response(&mut stream, "204 No Content", "")?;
        return Ok(());
    }

    if !request_line.starts_with("POST /track ") {
        write_http_response(&mut stream, "404 Not Found", r#"{"ok":false}"#)?;
        return Ok(());
    }

    let Some(header_end) = find_header_end(&buffer) else {
        write_http_response(&mut stream, "400 Bad Request", r#"{"ok":false}"#)?;
        return Ok(());
    };
    let body = String::from_utf8_lossy(&buffer[header_end..]);
    let sample: BrowserSample = serde_json::from_str(&body)
        .map_err(|error| format!("invalid browser sample json: {error}"))?;
    let connection = database(app)?;
    record_browser_sample(&connection, sample)?;
    write_http_response(&mut stream, "200 OK", r#"{"ok":true}"#)?;

    Ok(())
}

fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|index| index + 4)
}

fn parse_content_length(buffer: &[u8]) -> usize {
    let request = String::from_utf8_lossy(buffer);
    request
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.eq_ignore_ascii_case("content-length") {
                value.trim().parse::<usize>().ok()
            } else {
                None
            }
        })
        .unwrap_or(0)
}

fn write_http_response(stream: &mut TcpStream, status: &str, body: &str) -> Result<(), String> {
    let response = format!(
        "HTTP/1.1 {status}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nAccess-Control-Allow-Headers: content-type\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(response.as_bytes())
        .map_err(|error| format!("failed to write browser bridge response: {error}"))
}

fn start_overlay_daemon_server(app: AppHandle) {
    if OVERLAY_DAEMON_SERVER_RUNNING.load(Ordering::SeqCst) {
        return;
    }

    let address = format!("127.0.0.1:{OVERLAY_DAEMON_PORT}");
    let Ok(listener) = TcpListener::bind(&address) else {
        return;
    };

    OVERLAY_DAEMON_SERVER_RUNNING.store(true, Ordering::SeqCst);
    thread::spawn(move || {
        for stream in listener.incoming() {
            let app = app.clone();
            match stream {
                Ok(stream) => {
                    thread::spawn(move || {
                        if let Err(error) = handle_overlay_daemon_request(stream, &app) {
                            eprintln!("overlay daemon request failed: {error}");
                        }
                    });
                }
                Err(error) => {
                    eprintln!("overlay daemon accept failed: {error}");
                    break;
                }
            }
        }

        OVERLAY_DAEMON_SERVER_RUNNING.store(false, Ordering::SeqCst);
    });
}

fn handle_overlay_daemon_request(mut stream: TcpStream, app: &AppHandle) -> Result<(), String> {
    stream
        .set_read_timeout(Some(Duration::from_millis(900)))
        .map_err(|error| format!("failed to set overlay daemon read timeout: {error}"))?;

    let mut body = String::new();
    stream
        .read_to_string(&mut body)
        .map_err(|error| format!("failed to read overlay daemon request: {error}"))?;

    let request: OverlayDaemonRequest = serde_json::from_str(&body)
        .map_err(|error| format!("invalid overlay daemon request: {error}"))?;
    let result = run_overlay_daemon_request_on_main_thread(app, request);

    let response = match result {
        Ok(()) => OverlayDaemonResponse {
            ok: true,
            error: None,
        },
        Err(error) => OverlayDaemonResponse {
            ok: false,
            error: Some(error),
        },
    };
    let response = serde_json::to_vec(&response)
        .map_err(|error| format!("failed to serialize overlay daemon response: {error}"))?;
    stream
        .write_all(&response)
        .map_err(|error| format!("failed to write overlay daemon response: {error}"))?;

    Ok(())
}

fn run_overlay_daemon_request_on_main_thread(
    app: &AppHandle,
    request: OverlayDaemonRequest,
) -> Result<(), String> {
    let app = app.clone();
    let scheduled_app = app.clone();
    let (sender, receiver) = std::sync::mpsc::channel();

    scheduled_app
        .run_on_main_thread(move || {
            let result = match request {
                OverlayDaemonRequest::Ping => Ok(()),
                OverlayDaemonRequest::Sync { targets } => sync_overlays_local(&app, targets),
                OverlayDaemonRequest::Hide => hide_overlay_local(&app),
            };
            let _ = sender.send(result);
        })
        .map_err(|error| format!("failed to schedule overlay daemon request: {error}"))?;

    receiver
        .recv_timeout(Duration::from_secs(3))
        .map_err(|error| format!("overlay daemon main-thread request timed out: {error}"))?
}

fn send_overlay_daemon_request(request: &OverlayDaemonRequest) -> Result<(), String> {
    let address = format!("127.0.0.1:{OVERLAY_DAEMON_PORT}");
    let mut stream = TcpStream::connect(&address)
        .map_err(|error| format!("overlay daemon is not reachable: {error}"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .map_err(|error| format!("failed to set overlay daemon read timeout: {error}"))?;
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .map_err(|error| format!("failed to set overlay daemon write timeout: {error}"))?;

    let body = serde_json::to_vec(request)
        .map_err(|error| format!("failed to serialize overlay daemon request: {error}"))?;
    stream
        .write_all(&body)
        .map_err(|error| format!("failed to write overlay daemon request: {error}"))?;
    let _ = stream.shutdown(Shutdown::Write);

    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .map_err(|error| format!("failed to read overlay daemon response: {error}"))?;
    let response: OverlayDaemonResponse = serde_json::from_str(&response)
        .map_err(|error| format!("invalid overlay daemon response: {error}"))?;
    if response.ok {
        Ok(())
    } else {
        Err(response
            .error
            .unwrap_or_else(|| "overlay daemon rejected request".to_owned()))
    }
}

fn is_overlay_daemon_process() -> bool {
    if std::env::var("FOCUSVEIL_OVERLAY_DAEMON").ok().as_deref() == Some("1") {
        return true;
    }

    std::env::current_exe()
        .ok()
        .and_then(|path| {
            path.file_stem()
                .map(|name| name.to_string_lossy().to_string())
        })
        .map(|name| name == "focusveil-overlayd")
        .unwrap_or(false)
}

fn ensure_overlay_daemon() -> Result<(), String> {
    if send_overlay_daemon_request(&OverlayDaemonRequest::Ping).is_ok() {
        return Ok(());
    }

    if !OVERLAY_DAEMON_STARTING.swap(true, Ordering::SeqCst) {
        if let Err(error) = spawn_overlay_daemon_process() {
            OVERLAY_DAEMON_STARTING.store(false, Ordering::SeqCst);
            return Err(error);
        }
    }

    for _ in 0..30 {
        thread::sleep(Duration::from_millis(100));
        if send_overlay_daemon_request(&OverlayDaemonRequest::Ping).is_ok() {
            OVERLAY_DAEMON_STARTING.store(false, Ordering::SeqCst);
            return Ok(());
        }
    }

    OVERLAY_DAEMON_STARTING.store(false, Ordering::SeqCst);
    Err("overlay daemon did not start in time".to_owned())
}

fn spawn_overlay_daemon_process() -> Result<(), String> {
    if is_overlay_daemon_process() {
        return Err("overlay daemon cannot spawn itself".to_owned());
    }

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(exe_dir) = current_exe.parent() {
            let mut daemon_path = exe_dir.join("focusveil-overlayd");
            if cfg!(windows) {
                daemon_path.set_extension("exe");
            }
            if daemon_path.exists() {
                Command::new(&daemon_path)
                    .env("FOCUSVEIL_OVERLAY_DAEMON", "1")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map_err(|error| {
                        format!(
                            "failed to spawn overlay daemon {}: {error}",
                            daemon_path.display()
                        )
                    })?;
                return Ok(());
            }
        }
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    Command::new(std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_owned()))
        .args([
            "run",
            "--manifest-path",
            &manifest_dir.join("Cargo.toml").to_string_lossy(),
            "--bin",
            "focusveil-overlayd",
        ])
        .env("FOCUSVEIL_OVERLAY_DAEMON", "1")
        .current_dir(&manifest_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("failed to spawn overlay daemon through cargo: {error}"))?;

    Ok(())
}

fn browser_extension_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(current_dir) = std::env::current_dir() {
        let dev_path = current_dir.join("browser-extension");
        if dev_path.exists() {
            return Ok(dev_path);
        }
    }

    let resource_path = app
        .path()
        .resource_dir()
        .map_err(|error| format!("failed to resolve resource dir: {error}"))?
        .join("browser-extension");

    Ok(resource_path)
}

#[cfg(target_os = "macos")]
fn apply_overlay_native_behavior(
    app: &AppHandle,
    label: &str,
    ignore_cursor_events: bool,
) -> Result<(), String> {
    let app = app.clone();
    let label = label.to_owned();
    app.clone()
        .run_on_main_thread(move || {
            let Some(window) = app.get_webview_window(&label) else {
                return;
            };
            let Ok(window_ptr) = window.ns_window() else {
                return;
            };
            let ns_window: &NSWindow = unsafe { &*window_ptr.cast() };
            ns_window.setIgnoresMouseEvents(ignore_cursor_events);
            ns_window.setLevel(NSStatusWindowLevel);
            ns_window.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::Stationary
                    | NSWindowCollectionBehavior::Transient
                    | NSWindowCollectionBehavior::IgnoresCycle
                    | NSWindowCollectionBehavior::FullScreenAuxiliary,
            );
            ns_window.orderFrontRegardless();
        })
        .map_err(|error| format!("failed to schedule overlay native behavior update: {error}"))
}

#[cfg(not(target_os = "macos"))]
fn apply_overlay_native_behavior(
    _app: &AppHandle,
    _label: &str,
    _ignore_cursor_events: bool,
) -> Result<(), String> {
    Ok(())
}

fn position_overlay_window(
    app: &AppHandle,
    label: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    always_on_top: bool,
    ignore_cursor_events: bool,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window(label) else {
        return Ok(());
    };

    window
        .set_position(LogicalPosition::new(x, y))
        .map_err(|error| format!("failed to position overlay: {error}"))?;
    window
        .set_size(LogicalSize::new(width, height))
        .map_err(|error| format!("failed to resize overlay: {error}"))?;
    window
        .set_always_on_top(always_on_top)
        .map_err(|error| format!("failed to keep overlay on top: {error}"))?;
    window
        .set_focusable(!ignore_cursor_events)
        .map_err(|error| format!("failed to update overlay focus behavior: {error}"))?;
    window
        .set_ignore_cursor_events(ignore_cursor_events)
        .map_err(|error| format!("failed to update overlay click-through behavior: {error}"))?;
    window
        .show()
        .map_err(|error| format!("failed to show overlay: {error}"))?;
    apply_overlay_native_behavior(app, label, ignore_cursor_events)?;

    Ok(())
}

fn order_overlay_relative_to_target(
    _app: &AppHandle,
    _overlay_label: &str,
    _target_window_id: Option<u32>,
) -> Result<(), String> {
    Ok(())
}

fn attach_overlay_to_parent(
    _app: &AppHandle,
    _overlay_label: &str,
    _parent_label: Option<&str>,
) -> Result<(), String> {
    Ok(())
}

fn raise_overlay_above_peer_overlays(_app: &AppHandle, _overlay_label: &str) -> Result<(), String> {
    Ok(())
}

fn sanitize_overlay_key(value: &str) -> String {
    let mut key = String::new();
    for character in value.chars() {
        if character.is_ascii_alphanumeric() {
            key.push(character.to_ascii_lowercase());
        } else {
            key.push('-');
        }
    }

    let key = key.trim_matches('-');
    if key.is_empty() {
        "unknown".to_owned()
    } else {
        key.chars().take(80).collect()
    }
}

fn overlay_label_for_key(key: &str) -> String {
    format!("{OVERLAY_LABEL_PREFIX}{}", sanitize_overlay_key(key))
}

fn normalized_overlay_mode(mode: &str) -> &'static str {
    match mode {
        "block" => "block",
        _ => "veil",
    }
}

fn create_or_update_overlay(
    app: &AppHandle,
    label: &str,
    mode: &str,
    parent_label: Option<&str>,
    target_window_id: Option<u32>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    always_on_top: bool,
) -> Result<(), String> {
    if app.get_webview_window(label).is_none() {
        let mut builder = WebviewWindowBuilder::new(
            app,
            label,
            WebviewUrl::App(format!("index.html?overlay=1&mode={mode}").into()),
        )
        .title("FocusVeil Overlay")
        .decorations(false)
        .transparent(mode != "block")
        .resizable(false)
        .focused(false)
        .focusable(mode == "block")
        .accept_first_mouse(mode == "block")
        .always_on_top(always_on_top)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .position(x, y)
        .inner_size(width, height);

        if let Some(parent_label) = parent_label {
            if parent_label != label {
                if let Some(parent) = app.get_webview_window(parent_label) {
                    builder = builder
                        .parent(&parent)
                        .map_err(|error| format!("failed to parent overlay: {error}"))?;
                }
            }
        }

        builder
            .build()
            .map_err(|error| format!("failed to create overlay: {error}"))?;
    }

    if let Some(window) = app.get_webview_window(label) {
        window
            .set_visible_on_all_workspaces(true)
            .map_err(|error| format!("failed to update overlay workspace behavior: {error}"))?;
    }

    let ignore_cursor_events = mode != "block";
    position_overlay_window(
        app,
        label,
        x,
        y,
        width,
        height,
        always_on_top,
        ignore_cursor_events,
    )?;
    order_overlay_relative_to_target(app, label, target_window_id)?;
    attach_overlay_to_parent(app, label, parent_label)
}

#[tauri::command]
fn get_permissions() -> PermissionState {
    #[cfg(target_os = "macos")]
    let accessibility = if unsafe { AXIsProcessTrusted() } {
        "granted"
    } else {
        "needed"
    };
    #[cfg(not(target_os = "macos"))]
    let accessibility = "unknown";

    #[cfg(target_os = "macos")]
    let screen_recording = if unsafe { CGPreflightScreenCaptureAccess() } {
        "granted"
    } else {
        "needed"
    };
    #[cfg(not(target_os = "macos"))]
    let screen_recording = "unknown";

    PermissionState {
        accessibility,
        screen_recording,
        automation: "unknown",
    }
}

#[tauri::command]
fn get_browser_bridge_status(app: AppHandle) -> Result<BrowserBridgeStatus, String> {
    let extension_path = browser_extension_dir(&app)?.display().to_string();

    Ok(BrowserBridgeStatus {
        running: BROWSER_BRIDGE_RUNNING.load(Ordering::SeqCst),
        port: BROWSER_BRIDGE_PORT,
        extension_path,
    })
}

#[tauri::command]
fn reveal_browser_extension(app: AppHandle) -> Result<(), String> {
    let extension_path = browser_extension_dir(&app)?;
    Command::new("open")
        .arg(extension_path)
        .spawn()
        .map_err(|error| format!("failed to open browser extension folder: {error}"))?;

    Ok(())
}

#[tauri::command]
fn open_browser_extensions_page(browser: String) -> Result<(), String> {
    let (app_name, url) = match browser.as_str() {
        "arc" => ("Arc", "arc://extensions"),
        "chrome" => ("Google Chrome", "chrome://extensions"),
        "edge" => ("Microsoft Edge", "edge://extensions"),
        _ => ("Google Chrome", "chrome://extensions"),
    };

    let status = Command::new("open").args(["-a", app_name, url]).status();
    if status
        .as_ref()
        .map(|status| status.success())
        .unwrap_or(false)
    {
        return Ok(());
    }

    Command::new("open")
        .arg(url)
        .spawn()
        .map_err(|error| format!("failed to open browser extension page: {error}"))?;

    Ok(())
}

#[tauri::command]
fn list_focus_profiles(app: AppHandle) -> Result<Vec<FocusProfile>, String> {
    let connection = database(&app)?;
    let profiles = load_focus_profiles(&connection)?;
    sync_focus_filter_profiles(&app, &profiles)?;
    Ok(profiles)
}

#[tauri::command]
fn save_profile(app: AppHandle, profile: FocusProfile) -> Result<FocusProfile, String> {
    let connection = database(&app)?;
    let saved = save_focus_profile(&connection, profile)?;
    let profiles = load_focus_profiles(&connection)?;
    sync_focus_filter_profiles(&app, &profiles)?;
    Ok(saved)
}

#[tauri::command]
fn delete_profile(app: AppHandle, id: String) -> Result<(), String> {
    let id = normalize_rule_id(&id);
    if id == DEFAULT_FOCUS_ID {
        return Err("default focus profile cannot be deleted".to_owned());
    }

    let connection = database(&app)?;
    connection
        .execute("DELETE FROM focus_rules WHERE focus_id = ?1", params![id])
        .map_err(|error| format!("failed to delete profile rules: {error}"))?;
    connection
        .execute("DELETE FROM focus_profiles WHERE id = ?1", params![id])
        .map_err(|error| format!("failed to delete focus profile: {error}"))?;
    let profiles = load_focus_profiles(&connection)?;
    sync_focus_filter_profiles(&app, &profiles)?;
    Ok(())
}

#[tauri::command]
fn get_focus_filter_state(app: AppHandle) -> Result<FocusFilterState, String> {
    read_focus_filter_state(&app)
}

#[tauri::command]
fn write_focus_filter_debug_state(
    app: AppHandle,
    profile_id: Option<String>,
) -> Result<FocusFilterState, String> {
    let connection = database(&app)?;
    let profiles = load_focus_profiles(&connection)?;
    sync_focus_filter_profiles(&app, &profiles)?;

    let profile = profile_id
        .as_deref()
        .and_then(|id| profiles.iter().find(|item| item.id == id));
    let state = FocusFilterState {
        enabled: profile.is_some(),
        profile_id: profile.map(|item| item.id.clone()),
        profile_name: profile.map(|item| item.name.clone()),
        updated_at: Some(unix_timestamp()),
        source: Some("debug".to_owned()),
    };

    for path in focus_filter_state_paths(&app)? {
        let _ = write_json_file(&path, &state);
    }

    Ok(state)
}

#[tauri::command]
fn open_focus_settings() -> Result<(), String> {
    let status = Command::new("open")
        .arg("x-apple.systempreferences:com.apple.Focus-Settings.extension")
        .status();

    if status
        .as_ref()
        .map(|status| status.success())
        .unwrap_or(false)
    {
        return Ok(());
    }

    Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.notifications")
        .spawn()
        .map_err(|error| format!("failed to open Focus settings: {error}"))?;
    Ok(())
}

#[tauri::command]
fn list_rules(app: AppHandle, focus_id: Option<String>) -> Result<Vec<FocusRule>, String> {
    let connection = database(&app)?;
    let focus_id = focus_id.unwrap_or_else(|| DEFAULT_FOCUS_ID.to_owned());
    load_focus_rules(&connection, &focus_id)
}

#[tauri::command]
fn record_usage_sample(
    app: AppHandle,
    active_app: ActiveApp,
    seconds: i64,
) -> Result<UsageSummary, String> {
    let connection = database(&app)?;
    record_app_usage_sample(&connection, active_app, seconds)?;
    load_today_summary(&connection)
}

#[tauri::command]
fn get_today_summary(app: AppHandle) -> Result<UsageSummary, String> {
    let connection = database(&app)?;
    load_today_summary(&connection)
}

#[tauri::command]
fn get_usage_summary(app: AppHandle, period: String) -> Result<UsageSummary, String> {
    let connection = database(&app)?;
    load_usage_summary(&connection, &period)
}

#[tauri::command]
fn list_apps(app: AppHandle) -> Result<Vec<AppCatalogItem>, String> {
    let connection = database(&app)?;
    load_app_catalog(&connection)
}

#[tauri::command]
fn add_app_tag(
    app: AppHandle,
    bundle_id: String,
    tag: String,
    color: Option<String>,
) -> Result<Vec<AppCatalogItem>, String> {
    let connection = database(&app)?;
    let bundle_id = normalize_bundle_id(&bundle_id)?;
    let tag = normalize_app_tag(&tag)?;
    let color = if let Some(existing_color) = connection
        .query_row(
            "SELECT color FROM app_tags WHERE tag = ?1 LIMIT 1",
            params![tag],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| format!("failed to read existing app tag color: {error}"))?
    {
        normalize_tag_color(Some(&existing_color), &tag)
    } else {
        normalize_tag_color(color.as_deref(), &tag)
    };

    connection
        .execute(
            r#"
            INSERT INTO app_tags (bundle_id, tag, color, created_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(bundle_id, tag) DO UPDATE SET
                color = excluded.color
            "#,
            params![bundle_id, tag, color, unix_timestamp()],
        )
        .map_err(|error| format!("failed to add app tag: {error}"))?;

    load_app_catalog(&connection)
}

#[tauri::command]
fn remove_app_tag(
    app: AppHandle,
    bundle_id: String,
    tag: String,
) -> Result<Vec<AppCatalogItem>, String> {
    let connection = database(&app)?;
    let bundle_id = normalize_bundle_id(&bundle_id)?;
    let tag = normalize_app_tag(&tag)?;

    connection
        .execute(
            "DELETE FROM app_tags WHERE bundle_id = ?1 AND tag = ?2",
            params![bundle_id, tag],
        )
        .map_err(|error| format!("failed to remove app tag: {error}"))?;

    load_app_catalog(&connection)
}

#[tauri::command]
fn set_app_tag_color(
    app: AppHandle,
    tag: String,
    color: String,
) -> Result<Vec<AppCatalogItem>, String> {
    let connection = database(&app)?;
    let tag = normalize_app_tag(&tag)?;
    let color = normalize_tag_color(Some(&color), &tag);

    connection
        .execute(
            "UPDATE app_tags SET color = ?2 WHERE tag = ?1",
            params![tag, color],
        )
        .map_err(|error| format!("failed to update app tag color: {error}"))?;

    load_app_catalog(&connection)
}

fn normalize_focus_phase(value: Option<&str>) -> &'static str {
    match value {
        Some("break") => "break",
        _ => "work",
    }
}

#[tauri::command]
fn start_focus_session(
    app: AppHandle,
    planned_seconds: i64,
    phase: Option<String>,
) -> Result<String, String> {
    let connection = database(&app)?;
    let now = unix_timestamp();
    let planned_seconds = planned_seconds.max(60);
    let id = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| format!("focus-{}", duration.as_nanos()))
        .unwrap_or_else(|_| format!("focus-{now}"));
    let phase = normalize_focus_phase(phase.as_deref());

    connection
        .execute(
            r#"
            INSERT INTO focus_sessions (id, planned_seconds, phase, started_at, completed)
            VALUES (?1, ?2, ?3, ?4, 0)
            "#,
            params![id, planned_seconds, phase, now],
        )
        .map_err(|error| format!("failed to start focus session: {error}"))?;

    Ok(id)
}

#[tauri::command]
fn finish_focus_session(
    app: AppHandle,
    session_id: String,
    completed: bool,
) -> Result<UsageSummary, String> {
    let connection = database(&app)?;
    let now = unix_timestamp();

    connection
        .execute(
            r#"
            UPDATE focus_sessions
            SET ended_at = COALESCE(ended_at, ?2), completed = ?3
            WHERE id = ?1
            "#,
            params![session_id, now, if completed { 1_i64 } else { 0_i64 }],
        )
        .map_err(|error| format!("failed to finish focus session: {error}"))?;

    load_today_summary(&connection)
}

#[tauri::command]
fn save_rule(app: AppHandle, rule: FocusRule) -> Result<FocusRule, String> {
    let connection = database(&app)?;
    save_focus_rule(&connection, rule)
}

#[tauri::command]
fn delete_rule(app: AppHandle, id: String) -> Result<(), String> {
    let connection = database(&app)?;
    connection
        .execute("DELETE FROM focus_rules WHERE id = ?1", params![id])
        .map_err(|error| format!("failed to delete focus rule: {error}"))?;
    Ok(())
}

#[tauri::command]
fn add_active_window_rule(
    app: AppHandle,
    mode: String,
    focus_id: Option<String>,
    phase: Option<String>,
) -> Result<FocusRule, String> {
    let connection = database(&app)?;
    let window = get_active_window_bounds(&app)?;
    let mode = RuleMode::from_str(&mode);
    let phase = normalize_focus_phase(phase.as_deref());
    let focus_id = focus_id.unwrap_or_else(|| DEFAULT_FOCUS_ID.to_owned());
    let bundle_id = if window.bundle_id == "unknown.quartz-window" {
        format!("unknown.window.{}", normalize_rule_id(&window.app_name))
    } else {
        window.bundle_id
    };
    let id = normalize_rule_id(&format!("{focus_id}-{bundle_id}"));
    let (work_mode, break_mode) = if phase == "break" {
        (RuleMode::Allow, mode.clone())
    } else {
        (mode.clone(), RuleMode::Allow)
    };
    let rule = FocusRule {
        id,
        focus_id,
        label: window.app_name,
        bundle_id,
        mode,
        work_mode,
        break_mode,
        enabled: true,
    };

    save_focus_rule(&connection, rule)
}

#[tauri::command]
fn open_permission_pane(kind: String) -> Result<(), String> {
    let pane = match kind.as_str() {
        "accessibility" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        "screenRecording" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        _ => return Err(format!("unknown permission pane: {kind}")),
    };

    Command::new("open")
        .arg(pane)
        .spawn()
        .map_err(|error| format!("failed to open System Settings: {error}"))?;

    Ok(())
}

#[tauri::command]
fn get_active_window(app: AppHandle) -> Result<WindowBounds, String> {
    get_active_window_bounds(&app)
}

#[tauri::command]
fn get_external_windows(app: AppHandle) -> Result<Vec<WindowBounds>, String> {
    get_external_window_bounds(&app)
}

#[tauri::command]
async fn show_overlay_for_active_window(
    app: AppHandle,
    mode: String,
) -> Result<WindowBounds, String> {
    let mode = normalized_overlay_mode(&mode);
    let bounds = get_active_window_bounds(&app)?;
    hide_overlay_local(&app)?;
    ensure_overlay_daemon()?;
    send_overlay_daemon_request(&OverlayDaemonRequest::Sync {
        targets: vec![OverlayTarget {
            key: format!(
                "active-{}",
                bounds
                    .window_id
                    .map(|window_id| window_id.to_string())
                    .unwrap_or_else(|| bounds.bundle_id.clone())
            ),
            mode: mode.to_owned(),
            target_window_id: bounds.window_id,
            parent_label: None,
            always_on_top: true,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
        }],
    })?;

    Ok(bounds)
}

#[tauri::command]
fn sync_overlay_to_active_window(app: AppHandle) -> Result<WindowBounds, String> {
    let bounds = get_active_window_bounds(&app)?;
    hide_overlay_local(&app)?;
    ensure_overlay_daemon()?;
    send_overlay_daemon_request(&OverlayDaemonRequest::Sync {
        targets: vec![OverlayTarget {
            key: format!(
                "active-{}",
                bounds
                    .window_id
                    .map(|window_id| window_id.to_string())
                    .unwrap_or_else(|| bounds.bundle_id.clone())
            ),
            mode: "veil".to_owned(),
            target_window_id: bounds.window_id,
            parent_label: None,
            always_on_top: true,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
        }],
    })?;
    Ok(bounds)
}

#[tauri::command]
fn sync_overlays(app: AppHandle, targets: Vec<OverlayTarget>) -> Result<(), String> {
    if is_overlay_daemon_process() {
        return sync_overlays_local(&app, targets);
    }

    hide_overlay_local(&app)?;
    ensure_overlay_daemon()?;
    send_overlay_daemon_request(&OverlayDaemonRequest::Sync { targets })
}

fn sync_overlays_local(app: &AppHandle, mut targets: Vec<OverlayTarget>) -> Result<(), String> {
    let mut desired_labels = std::collections::HashSet::new();
    let mut parented_labels = Vec::new();

    targets.sort_by_key(|target| target.parent_label.is_some());

    for target in targets {
        if target.width < 40.0 || target.height < 40.0 {
            continue;
        }

        let mode = normalized_overlay_mode(&target.mode);
        let label = overlay_label_for_key(&format!("{}-{mode}", target.key));
        if target.parent_label.is_some() {
            parented_labels.push(label.clone());
        }
        desired_labels.insert(label.clone());
        create_or_update_overlay(
            app,
            &label,
            mode,
            target.parent_label.as_deref(),
            target.target_window_id,
            target.x,
            target.y,
            target.width,
            target.height,
            target.always_on_top,
        )?;
    }

    for (label, window) in app.webview_windows() {
        let is_overlay = label == OVERLAY_LABEL || label.starts_with(OVERLAY_LABEL_PREFIX);
        if is_overlay && !desired_labels.contains(&label) {
            window
                .close()
                .map_err(|error| format!("failed to close overlay {label}: {error}"))?;
        }
    }

    for label in parented_labels {
        raise_overlay_above_peer_overlays(&app, &label)?;
    }

    Ok(())
}

#[tauri::command]
fn hide_overlay(app: AppHandle) -> Result<(), String> {
    if is_overlay_daemon_process() {
        return hide_overlay_local(&app);
    }

    hide_overlay_local(&app)?;
    ensure_overlay_daemon()?;
    send_overlay_daemon_request(&OverlayDaemonRequest::Hide)
}

fn hide_overlay_local(app: &AppHandle) -> Result<(), String> {
    for (label, window) in app.webview_windows() {
        if label == OVERLAY_LABEL || label.starts_with(OVERLAY_LABEL_PREFIX) {
            window
                .close()
                .map_err(|error| format!("failed to close overlay {label}: {error}"))?;
        }
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if let Ok(connection) = database(app.handle()) {
                if let Ok(profiles) = load_focus_profiles(&connection) {
                    let _ = sync_focus_filter_profiles(app.handle(), &profiles);
                }
            }
            start_usage_sampler(app.handle().clone());
            start_browser_bridge(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_active_app,
            get_app_icon,
            get_active_window,
            get_external_windows,
            get_permissions,
            get_browser_bridge_status,
            reveal_browser_extension,
            open_browser_extensions_page,
            list_focus_profiles,
            save_profile,
            delete_profile,
            get_focus_filter_state,
            write_focus_filter_debug_state,
            open_focus_settings,
            list_rules,
            record_usage_sample,
            get_today_summary,
            get_usage_summary,
            list_apps,
            add_app_tag,
            remove_app_tag,
            set_app_tag_color,
            start_focus_session,
            finish_focus_session,
            save_rule,
            delete_rule,
            add_active_window_rule,
            open_permission_pane,
            show_overlay_for_active_window,
            sync_overlay_to_active_window,
            sync_overlays,
            hide_overlay
        ])
        .run(tauri::generate_context!())
        .expect("error while running FocusVeil");
}

pub fn run_overlay_daemon_with_context(context: tauri::Context) {
    let app = tauri::Builder::default()
        .setup(|app| {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            start_overlay_daemon_server(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![hide_overlay])
        .build(context)
        .expect("error while building FocusVeil overlay daemon");

    app.run(|_, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            api.prevent_exit();
        }
    });
}

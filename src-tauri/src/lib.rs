// KBSP Studio: the native side.
//
// The app's logic (database, contracts, integrations) runs as JavaScript in the window. This file
// gives it the few things a web page can't do on its own:
//   * read and write files inside the data folder (and nowhere else, apart from files the user
//     picks in a dialog)
//   * atomic writes, so a synced folder never sees a half-written database
//   * HTTP requests without browser CORS limits (Google, Instagram, DocuSeal, weather)
//   * API keys and tokens in the OS keychain (macOS Keychain / GNOME Keyring)
//   * a one-shot local web server for Google sign-in (OAuth loopback redirect)
//   * opening files, folders and links with the system apps
//   * the photo library: memory cards, folders for each client, verified imports (photos.rs)
//
// The Android app is built from the same crate. There, the keychain, the Google sign-in listener and
// the photo library are left out (cfg(desktop)); secrets live in a private file in the app's folder.
#![cfg_attr(mobile, allow(dead_code, unused_imports))]

#[cfg(desktop)]
mod photos;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Manager, State};

const KEYRING_SERVICE: &str = "KBSP Studio";
const KEYRING_USER: &str = "secrets";

pub(crate) struct AppState {
    config_dir: PathBuf,
    data_dir: Mutex<Option<PathBuf>>,
    oauth_listeners: Mutex<HashMap<u16, TcpListener>>,
    oauth_cancelled: Mutex<HashSet<u16>>,
    secrets: Mutex<Option<SecretStore>>,
    http_client: reqwest::Client,
    #[cfg(desktop)]
    imports: Mutex<HashMap<String, std::sync::Arc<photos::ImportJob>>>,
    #[cfg(desktop)]
    picked_sources: Mutex<Vec<PathBuf>>,
}

impl AppState {
    fn new(config_dir: PathBuf) -> R<Self> {
        let http_client = reqwest::Client::builder()
            .user_agent(concat!("KBSPStudio/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(err)?;
        Ok(Self {
            config_dir,
            data_dir: Mutex::new(None),
            oauth_listeners: Mutex::new(HashMap::new()),
            oauth_cancelled: Mutex::new(HashSet::new()),
            secrets: Mutex::new(None),
            http_client,
            #[cfg(desktop)]
            imports: Mutex::new(HashMap::new()),
            #[cfg(desktop)]
            picked_sources: Mutex::new(Vec::new()),
        })
    }
}

pub(crate) type R<T> = Result<T, String>;

pub(crate) fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

// ---------------------------------------------------------------- paths

/// Join a relative path onto `base`, refusing anything that could leave it
/// (absolute paths, `..`, drive prefixes).
pub fn resolve_inside(base: &Path, rel: &str) -> R<PathBuf> {
    let mut out = base.to_path_buf();
    let rel = rel.replace('\\', "/");
    for comp in Path::new(&rel).components() {
        match comp {
            Component::Normal(p) => out.push(p),
            Component::CurDir => {}
            _ => return Err(format!("Path is outside the data folder: {rel}")),
        }
    }
    Ok(out)
}

fn data_dir(state: &State<AppState>) -> R<PathBuf> {
    state
        .data_dir
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No data folder chosen yet".to_string())
}

fn in_data(state: &State<AppState>, rel: &str) -> R<PathBuf> {
    resolve_inside(&data_dir(state)?, rel)
}

pub(crate) fn mtime_ms(meta: &fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

/// Write to a temp file next to the target, flush to disk, then rename over the target.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> R<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let tmp = path.with_file_name(format!(".{name}.tmp-{}-{nanos}", std::process::id()));
    {
        let mut f = fs::File::create(&tmp).map_err(err)?;
        f.write_all(bytes).map_err(err)?;
        f.sync_all().map_err(err)?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        err(e)
    })
}

// ---------------------------------------------------------------- app + config

#[tauri::command]
fn app_info(app: tauri::AppHandle, state: State<AppState>) -> R<Value> {
    let home = dirs::home_dir().unwrap_or_default();
    // On the phone the studio lives in the app's own private folder.
    #[cfg(mobile)]
    let default_data = app.path().app_data_dir().map_err(err)?.join("studio");
    #[cfg(desktop)]
    let default_data = home.join("KBSP Studio");
    Ok(json!({
        "hostname": gethostname::gethostname().to_string_lossy(),
        "pid": std::process::id(),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "version": app.package_info().version.to_string(),
        // How this copy was installed: "app" (macOS), "appimage", "deb", ... or null when run from source.
        "bundleType": tauri::utils::platform::bundle_type().map(|b| format!("{b:?}").to_lowercase()),
        "configDir": state.config_dir.to_string_lossy(),
        "homeDir": home.to_string_lossy(),
        "defaultDataDir": default_data.to_string_lossy(),
    }))
}

#[tauri::command]
fn config_get(state: State<AppState>) -> R<Value> {
    let p = state.config_dir.join("config.json");
    match fs::read_to_string(&p) {
        Ok(s) => serde_json::from_str(&s).map_err(err),
        Err(_) => Ok(json!({})),
    }
}

#[tauri::command]
fn config_set(state: State<AppState>, value: Value) -> R<()> {
    let p = state.config_dir.join("config.json");
    write_atomic(&p, serde_json::to_string_pretty(&value).map_err(err)?.as_bytes())
}

#[tauri::command]
fn data_dir_set(state: State<AppState>, path: String) -> R<String> {
    let p = PathBuf::from(&path);
    if !p.is_absolute() {
        return Err("The data folder must be an absolute path".into());
    }
    fs::create_dir_all(&p).map_err(err)?;
    let canon = fs::canonicalize(&p).unwrap_or(p);
    *state.data_dir.lock().unwrap() = Some(canon.clone());
    Ok(canon.to_string_lossy().to_string())
}

// ---------------------------------------------------------------- files in the data folder

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stat {
    exists: bool,
    is_dir: bool,
    size: u64,
    mtime_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    is_dir: bool,
    size: u64,
    mtime_ms: f64,
}

#[tauri::command]
fn fs_read(state: State<AppState>, rel: String) -> R<String> {
    let bytes = fs::read(in_data(&state, &rel)?).map_err(err)?;
    Ok(B64.encode(bytes))
}

#[tauri::command]
fn fs_read_text(state: State<AppState>, rel: String) -> R<String> {
    fs::read_to_string(in_data(&state, &rel)?).map_err(err)
}

#[tauri::command]
fn fs_write(state: State<AppState>, rel: String, data: String, atomic: Option<bool>) -> R<()> {
    let bytes = B64.decode(data.as_bytes()).map_err(err)?;
    let p = in_data(&state, &rel)?;
    if atomic.unwrap_or(true) {
        write_atomic(&p, &bytes)
    } else {
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).map_err(err)?;
        }
        fs::write(p, bytes).map_err(err)
    }
}

#[tauri::command]
fn fs_write_text(state: State<AppState>, rel: String, text: String) -> R<()> {
    write_atomic(&in_data(&state, &rel)?, text.as_bytes())
}

#[tauri::command]
fn fs_stat(state: State<AppState>, rel: String) -> R<Stat> {
    match fs::metadata(in_data(&state, &rel)?) {
        Ok(m) => Ok(Stat { exists: true, is_dir: m.is_dir(), size: m.len(), mtime_ms: mtime_ms(&m) }),
        Err(_) => Ok(Stat { exists: false, is_dir: false, size: 0, mtime_ms: 0.0 }),
    }
}

#[tauri::command]
fn fs_list(state: State<AppState>, rel: String) -> R<Vec<Entry>> {
    let dir = in_data(&state, &rel)?;
    let mut out = vec![];
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            if let Ok(m) = e.metadata() {
                out.push(Entry {
                    name: e.file_name().to_string_lossy().to_string(),
                    is_dir: m.is_dir(),
                    size: m.len(),
                    mtime_ms: mtime_ms(&m),
                });
            }
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

#[tauri::command]
fn fs_copy(state: State<AppState>, from: String, to: String) -> R<()> {
    let src = in_data(&state, &from)?;
    let dst = in_data(&state, &to)?;
    let bytes = fs::read(src).map_err(err)?;
    write_atomic(&dst, &bytes)
}

#[tauri::command]
fn fs_rename(state: State<AppState>, from: String, to: String) -> R<()> {
    let src = in_data(&state, &from)?;
    let dst = in_data(&state, &to)?;
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::rename(src, dst).map_err(err)
}

#[tauri::command]
fn fs_remove(state: State<AppState>, rel: String) -> R<()> {
    let p = in_data(&state, &rel)?;
    if p == data_dir(&state)? {
        return Err("Refusing to remove the data folder".into());
    }
    match fs::metadata(&p) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(p).map_err(err),
        Ok(_) => fs::remove_file(p).map_err(err),
        Err(_) => Ok(()),
    }
}

#[tauri::command]
fn fs_mkdir(state: State<AppState>, rel: String) -> R<()> {
    fs::create_dir_all(in_data(&state, &rel)?).map_err(err)
}

/// Copy a file the user picked (in an Open dialog) into the data folder.
#[tauri::command]
fn fs_import(state: State<AppState>, src: String, rel: String) -> R<()> {
    let bytes = fs::read(PathBuf::from(src)).map_err(err)?;
    write_atomic(&in_data(&state, &rel)?, &bytes)
}

/// Read a file the user picked in an Open dialog (e.g. a CSV or an old editor backup).
#[tauri::command]
fn fs_read_picked(path: String) -> R<String> {
    Ok(B64.encode(fs::read(PathBuf::from(path)).map_err(err)?))
}

/// Write to a path the user picked in a Save dialog.
#[tauri::command]
fn fs_write_picked(path: String, data: String) -> R<()> {
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err("Expected an absolute path".into());
    }
    write_atomic(&p, &B64.decode(data.as_bytes()).map_err(err)?)
}

#[tauri::command]
fn fs_abs(state: State<AppState>, rel: String) -> R<String> {
    Ok(in_data(&state, &rel)?.to_string_lossy().to_string())
}

// ---------------------------------------------------------------- open with system apps

#[tauri::command]
fn open_path(state: State<AppState>, rel: String) -> R<()> {
    let p = in_data(&state, &rel)?;
    tauri_plugin_opener::open_path(p, None::<&str>).map_err(err)
}

#[tauri::command]
fn reveal_path(state: State<AppState>, rel: String) -> R<()> {
    let p = in_data(&state, &rel)?;
    if p.is_dir() {
        tauri_plugin_opener::open_path(p, None::<&str>).map_err(err)
    } else {
        tauri_plugin_opener::reveal_item_in_dir(p).map_err(err)
    }
}

#[tauri::command]
fn open_url(url: String) -> R<()> {
    let lower = url.to_lowercase();
    let ok = ["https://", "http://", "mailto:", "sms:", "tel:", "instagram://"]
        .iter()
        .any(|p| lower.starts_with(p));
    if !ok {
        return Err("Only web, mail, sms and phone links can be opened".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(err)
}

// ---------------------------------------------------------------- HTTP

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HttpReq {
    method: Option<String>,
    url: String,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    body_base64: Option<String>,
    response_base64: Option<bool>,
    timeout_ms: Option<u64>,
}

#[tauri::command]
async fn http_request(state: State<'_, AppState>, req: HttpReq) -> R<Value> {
    if !(req.url.starts_with("https://") || req.url.starts_with("http://")) {
        return Err("Only http(s) URLs are allowed".into());
    }
    let method = reqwest::Method::from_bytes(req.method.as_deref().unwrap_or("GET").to_uppercase().as_bytes())
        .map_err(err)?;
    let mut rb = state
        .http_client
        .request(method, &req.url)
        .timeout(Duration::from_millis(req.timeout_ms.unwrap_or(30_000)));
    for (k, v) in req.headers.unwrap_or_default() {
        rb = rb.header(k, v);
    }
    if let Some(b) = req.body_base64 {
        rb = rb.body(B64.decode(b.as_bytes()).map_err(err)?);
    } else if let Some(b) = req.body {
        rb = rb.body(b);
    }
    let resp = rb.send().await.map_err(|e| format!("Network error: {e}"))?;
    let status = resp.status().as_u16();
    let mut headers = serde_json::Map::new();
    for (k, v) in resp.headers() {
        headers.insert(k.to_string(), Value::String(v.to_str().unwrap_or("").to_string()));
    }
    let bytes = resp.bytes().await.map_err(err)?;
    let mut out = json!({ "status": status, "headers": headers });
    if req.response_base64.unwrap_or(false) {
        out["bodyBase64"] = Value::String(B64.encode(&bytes));
    } else {
        out["body"] = Value::String(String::from_utf8_lossy(&bytes).to_string());
    }
    Ok(out)
}

// ---------------------------------------------------------------- secrets (OS keychain)
//
// All secrets live in ONE keychain item (a small JSON object), so macOS asks for keychain access
// at most once. If no keychain service is running (some minimal Linux setups) they fall back to a
// file only this user can read, and the app says so in Settings.

struct SecretStore {
    backend: &'static str, // "keychain" | "file"
    values: serde_json::Map<String, Value>,
}

fn secrets_file(state: &State<AppState>) -> PathBuf {
    state.config_dir.join("secrets.json")
}

#[cfg(desktop)]
fn keyring_entry() -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).ok()
}

fn load_secrets(state: &State<AppState>) -> SecretStore {
    let force_file = std::env::var("KBSP_SECRETS").map(|v| v == "file").unwrap_or(false);
    #[cfg(desktop)]
    if !force_file {
        if let Some(entry) = keyring_entry() {
            match entry.get_password() {
                Ok(s) => {
                    let values = serde_json::from_str::<Value>(&s)
                        .ok()
                        .and_then(|v| v.as_object().cloned())
                        .unwrap_or_default();
                    return SecretStore { backend: "keychain", values };
                }
                Err(keyring::Error::NoEntry) => {
                    // Keychain works but is empty. Pick up secrets from an earlier file fallback.
                    let values = read_secrets_file(state);
                    return SecretStore { backend: "keychain", values };
                }
                Err(_) => {}
            }
        }
    }
    SecretStore { backend: "file", values: read_secrets_file(state) }
}

fn read_secrets_file(state: &State<AppState>) -> serde_json::Map<String, Value> {
    fs::read_to_string(secrets_file(state))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn persist_secrets(state: &State<AppState>, store: &mut SecretStore) -> R<()> {
    let text = serde_json::to_string(&Value::Object(store.values.clone())).map_err(err)?;
    #[cfg(desktop)]
    if store.backend == "keychain" {
        if let Some(entry) = keyring_entry() {
            if entry.set_password(&text).is_ok() {
                let _ = fs::remove_file(secrets_file(state));
                return Ok(());
            }
        }
        store.backend = "file";
    }
    let p = secrets_file(state);
    write_atomic(&p, text.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn with_secrets<T>(state: &State<AppState>, f: impl FnOnce(&mut SecretStore) -> R<T>) -> R<T> {
    let mut guard = state.secrets.lock().unwrap();
    if guard.is_none() {
        *guard = Some(load_secrets(state));
    }
    f(guard.as_mut().unwrap())
}

#[tauri::command]
fn secret_get(state: State<AppState>, name: String) -> R<Option<String>> {
    with_secrets(&state, |s| Ok(s.values.get(&name).and_then(|v| v.as_str()).map(String::from)))
}

#[tauri::command]
fn secret_set(state: State<AppState>, name: String, value: String) -> R<()> {
    let st = &state;
    with_secrets(st, |s| {
        s.values.insert(name, Value::String(value));
        persist_secrets(st, s)
    })
}

#[tauri::command]
fn secret_delete(state: State<AppState>, name: String) -> R<()> {
    let st = &state;
    with_secrets(st, |s| {
        s.values.remove(&name);
        persist_secrets(st, s)
    })
}

#[tauri::command]
fn secrets_backend(state: State<AppState>) -> R<String> {
    with_secrets(&state, |s| Ok(s.backend.to_string()))
}

// ---------------------------------------------------------------- OAuth loopback

#[cfg(desktop)]
#[tauri::command]
fn oauth_start(state: State<AppState>) -> R<u16> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(err)?;
    listener.set_nonblocking(true).map_err(err)?;
    let port = listener.local_addr().map_err(err)?.port();
    state.oauth_listeners.lock().unwrap().insert(port, listener);
    Ok(port)
}

#[cfg(desktop)]
fn respond(mut stream: &TcpStream, status: &str, body: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

/// Wait for the browser to come back to http://127.0.0.1:<port>/... and return the request path
/// (with its ?code=…&state=… query).
#[cfg(desktop)]
#[tauri::command]
async fn oauth_wait(app: tauri::AppHandle, port: u16, timeout_ms: Option<u64>) -> R<String> {
    let listener = {
        let state = app.state::<AppState>();
        let mut map = state.oauth_listeners.lock().unwrap();
        map.remove(&port).ok_or("Sign-in was not started")?
    };
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(5 * 60 * 1000));
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        loop {
            if app2.state::<AppState>().oauth_cancelled.lock().unwrap().remove(&port) {
                return Err("Sign-in cancelled".to_string());
            }
            if started.elapsed() > timeout {
                return Err("Sign-in timed out".to_string());
            }
            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut buf = [0u8; 8192];
                    let n = (&stream).read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let target = req
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("/")
                        .to_string();
                    if !target.contains("code=") && !target.contains("error=") {
                        respond(&stream, "404 Not Found", "");
                        continue;
                    }
                    let ok = target.contains("code=");
                    let page = format!(
                        "<!doctype html><meta charset=utf-8><title>KBSP Studio</title>\
                         <body style=\"font-family:system-ui;padding:48px;color:#222\">\
                         <h2>{}</h2><p>You can close this tab and go back to KBSP Studio.</p></body>",
                        if ok { "Signed in ✓" } else { "Sign-in was not completed" }
                    );
                    respond(&stream, "200 OK", &page);
                    return Ok(target);
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(e) => return Err(err(e)),
            }
        }
    })
    .await
    .map_err(err)?
}

#[cfg(desktop)]
#[tauri::command]
fn oauth_cancel(state: State<AppState>, port: u16) -> R<()> {
    if state.oauth_listeners.lock().unwrap().remove(&port).is_none() {
        state.oauth_cancelled.lock().unwrap().insert(port);
    }
    Ok(())
}

// ---------------------------------------------------------------- run

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let config_dir = match std::env::var("KBSP_CONFIG_DIR") {
                Ok(d) if !d.is_empty() => PathBuf::from(d),
                _ => app.path().app_config_dir()?,
            };
            fs::create_dir_all(&config_dir)?;
            app.manage(AppState::new(config_dir)?);
            Ok(())
        });
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
            app_info,
            config_get,
            config_set,
            data_dir_set,
            fs_read,
            fs_read_text,
            fs_write,
            fs_write_text,
            fs_stat,
            fs_list,
            fs_copy,
            fs_rename,
            fs_remove,
            fs_mkdir,
            fs_import,
            fs_read_picked,
            fs_write_picked,
            fs_abs,
            open_path,
            reveal_path,
            open_url,
            http_request,
            secret_get,
            secret_set,
            secret_delete,
            secrets_backend,
            oauth_start,
            oauth_wait,
            oauth_cancel,
            photos::photos_volumes,
            photos::photos_pick_source,
            photos::photos_disk,
            photos::photos_scan,
            photos::photos_list,
            photos::photos_mkdir,
            photos::photos_rename,
            photos::photos_open,
            photos::photos_eject,
            photos::photos_copy_start,
            photos::photos_copy_status,
            photos::photos_copy_cancel,
        ]);
    #[cfg(mobile)]
    let builder = builder.invoke_handler(tauri::generate_handler![
            app_info,
            config_get,
            config_set,
            data_dir_set,
            fs_read,
            fs_read_text,
            fs_write,
            fs_write_text,
            fs_stat,
            fs_list,
            fs_copy,
            fs_rename,
            fs_remove,
            fs_mkdir,
            fs_import,
            fs_read_picked,
            fs_write_picked,
            fs_abs,
            open_path,
            reveal_path,
            open_url,
            http_request,
            secret_get,
            secret_set,
            secret_delete,
            secrets_backend,
        ]);
    builder
        .run(tauri::generate_context!())
        .expect("error while running KBSP Studio");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_inside_blocks_escapes() {
        let base = Path::new("/data");
        assert_eq!(resolve_inside(base, "Clients/A/b.pdf").unwrap(), PathBuf::from("/data/Clients/A/b.pdf"));
        assert_eq!(resolve_inside(base, "./studio.db").unwrap(), PathBuf::from("/data/studio.db"));
        assert!(resolve_inside(base, "../etc/passwd").is_err());
        assert!(resolve_inside(base, "Clients/../../x").is_err());
        assert!(resolve_inside(base, "/etc/passwd").is_err());
        assert!(resolve_inside(base, "..\\x").is_err());
    }

    #[test]
    fn atomic_write_replaces_file_and_leaves_no_temp() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("sub/studio.db");
        write_atomic(&p, b"one").unwrap();
        write_atomic(&p, b"two").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"two");
        let names: Vec<_> = fs::read_dir(dir.path().join("sub")).unwrap().flatten().collect();
        assert_eq!(names.len(), 1);
    }
}

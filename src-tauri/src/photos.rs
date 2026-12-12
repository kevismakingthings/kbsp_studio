// Photo library and memory cards.
//
// The photo library is a folder on this computer (synced to the other one with Syncthing) with a
// raws folder and an edits folder inside. The app may create folders and copy files INTO the
// library (and an optional backup folder), both set in this computer's config.json under
// "photos". It never deletes or overwrites a photo: a file that is already there with the same
// size counts as imported, and a different file with the same name gets a "-2" name.
//
// Memory cards are found under /Volumes (macOS) or /media/<user> and /run/media/<user> (Linux).
// KBSP_VOLUME_DIRS (":"-separated) replaces those, for tests.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::hash::Hasher;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::{err, mtime_ms, AppState, R};

const RAW: &[&str] = &[
    "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "raf", "orf", "rw2", "rwl", "pef", "dng", "srw", "3fr", "iiq",
    "x3f", "erf", "mef", "mos", "kdc", "dcr", "gpr",
];
const JPEG: &[&str] = &["jpg", "jpeg"];
const HEIF: &[&str] = &["heic", "heif", "hif"];
const VIDEO: &[&str] = &["mp4", "mov", "mts", "m2ts", "avi", "mxf", "insv", "lrv"];
const IMAGE: &[&str] = &["tif", "tiff", "png", "psd", "webp", "avif"];
const SIDECAR: &[&str] = &["xmp", "wav"];

pub fn media_kind(name: &str) -> Option<&'static str> {
    let ext = Path::new(name).extension()?.to_str()?.to_lowercase();
    let e = ext.as_str();
    if RAW.contains(&e) {
        Some("raw")
    } else if JPEG.contains(&e) {
        Some("jpeg")
    } else if HEIF.contains(&e) {
        Some("heif")
    } else if VIDEO.contains(&e) {
        Some("video")
    } else if IMAGE.contains(&e) {
        Some("image")
    } else if SIDECAR.contains(&e) {
        Some("sidecar")
    } else {
        None
    }
}

fn skip_name(name: &str) -> bool {
    name.starts_with('.')
        || name.starts_with("~")
        || name.contains(".sync-conflict-")
        || name.ends_with(".kbsp-part")
        || ["System Volume Information", "$RECYCLE.BIN", "LOST.DIR"].contains(&name)
}

// ---------------------------------------------------------------- where the app may write

fn config(state: &State<AppState>) -> Value {
    fs::read_to_string(state.config_dir.join("config.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

fn clean_abs(p: &str) -> R<PathBuf> {
    let path = PathBuf::from(p);
    if !path.is_absolute() {
        return Err(format!("Expected a full path: {p}"));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!("Path with '..' refused: {p}"));
    }
    Ok(path)
}

/// The library and backup folders from config.json. A root must be at least two levels deep, so a
/// bad setting can't open up "/" or a whole drive.
pub fn roots_from_config(cfg: &Value) -> Vec<PathBuf> {
    let mut out = vec![];
    for key in ["root", "backup", "personal"] {
        if let Some(s) = cfg.pointer(&format!("/photos/{key}")).and_then(|v| v.as_str()) {
            if let Ok(p) = clean_abs(s) {
                if p.components().filter(|c| matches!(c, Component::Normal(_))).count() >= 2 {
                    out.push(fs::canonicalize(&p).unwrap_or(p));
                }
            }
        }
    }
    out
}

pub fn inside_any(p: &Path, roots: &[PathBuf]) -> bool {
    // compare against the canonical form of the deepest existing ancestor (symlinks, /private on macOS)
    let mut existing = p.to_path_buf();
    let mut rest = vec![];
    while !existing.exists() {
        match (existing.file_name().map(|n| n.to_os_string()), existing.parent()) {
            (Some(n), Some(parent)) => {
                rest.push(n);
                existing = parent.to_path_buf();
            }
            _ => break,
        }
    }
    let mut full = fs::canonicalize(&existing).unwrap_or(existing);
    for n in rest.into_iter().rev() {
        full.push(n);
    }
    roots.iter().any(|r| full.starts_with(r))
}

fn writable(state: &State<AppState>, p: &str) -> R<PathBuf> {
    let path = clean_abs(p)?;
    let roots = roots_from_config(&config(state));
    if roots.is_empty() {
        return Err("Choose your photo library folder in Settings first.".into());
    }
    if !inside_any(&path, &roots) {
        return Err(format!("KBSP Studio only writes inside your photo library: {p}"));
    }
    Ok(path)
}

fn volume_parents() -> (Vec<PathBuf>, bool) {
    if let Ok(v) = std::env::var("KBSP_VOLUME_DIRS") {
        if !v.is_empty() {
            return (v.split(':').filter(|s| !s.is_empty()).map(PathBuf::from).collect(), true);
        }
    }
    if cfg!(target_os = "macos") {
        return (vec![PathBuf::from("/Volumes")], false);
    }
    let user = std::env::var("USER").unwrap_or_default();
    let mut v = vec![];
    if !user.is_empty() {
        v.push(PathBuf::from("/media").join(&user));
        v.push(PathBuf::from("/run/media").join(&user));
    }
    v.push(PathBuf::from("/media"));
    (v, false)
}

fn readable(state: &State<AppState>, p: &str) -> R<PathBuf> {
    let path = clean_abs(p)?;
    let mut ok = roots_from_config(&config(state));
    ok.extend(volume_parents().0.into_iter().map(|v| fs::canonicalize(&v).unwrap_or(v)));
    ok.extend(state.picked_sources.lock().unwrap().iter().cloned());
    if !inside_any(&path, &ok) {
        return Err(format!("Not in your photo library or on a memory card: {p}"));
    }
    Ok(path)
}

// ---------------------------------------------------------------- disks

#[derive(Serialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub free_bytes: u64,
    pub total_bytes: u64,
}

#[cfg(unix)]
pub fn space(p: &Path) -> Option<Space> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let mut q = p.to_path_buf();
    while !q.exists() {
        q = q.parent()?.to_path_buf();
    }
    let c = CString::new(q.as_os_str().as_bytes()).ok()?;
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut s) } != 0 {
        return None;
    }
    let frag = s.f_frsize as u64;
    Some(Space { free_bytes: s.f_bavail as u64 * frag, total_bytes: s.f_blocks as u64 * frag })
}

#[cfg(not(unix))]
pub fn space(_p: &Path) -> Option<Space> {
    None
}

#[cfg(unix)]
fn is_mount_point(p: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::metadata(p), p.parent().map(fs::metadata)) {
        (Ok(a), Some(Ok(b))) => a.dev() != b.dev(),
        _ => false,
    }
}
#[cfg(not(unix))]
fn is_mount_point(_p: &Path) -> bool {
    true
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Volume {
    path: String,
    name: String,
    has_dcim: bool,
    free_bytes: u64,
    total_bytes: u64,
}

/// Mounted removable drives (memory cards, card readers, USB drives).
#[tauri::command]
pub fn photos_volumes() -> R<Vec<Value>> {
    let (parents, testing) = volume_parents();
    let mut seen = std::collections::HashSet::new();
    let mut out = vec![];
    for parent in parents {
        let Ok(rd) = fs::read_dir(&parent) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || !p.is_dir() {
                continue;
            }
            // macOS lists the startup disk in /Volumes as a link to "/"
            if fs::read_link(&p).map(|t| t == Path::new("/")).unwrap_or(false) {
                continue;
            }
            if !testing && !is_mount_point(&p) {
                continue;
            }
            let canon = fs::canonicalize(&p).unwrap_or(p.clone());
            if canon == Path::new("/") || !seen.insert(canon.clone()) {
                continue;
            }
            let sp = space(&p).unwrap_or_default();
            let v = Volume {
                path: p.to_string_lossy().to_string(),
                name,
                has_dcim: p.join("DCIM").is_dir() || p.join("dcim").is_dir() || p.join("PRIVATE").is_dir(),
                free_bytes: sp.free_bytes,
                total_bytes: sp.total_bytes,
            };
            out.push(serde_json::to_value(v).map_err(err)?);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn photos_disk(state: State<AppState>, path: String) -> R<Space> {
    let p = readable(&state, &path)?;
    space(&p).ok_or_else(|| "Couldn't read the free space on that drive".to_string())
}

/// Import from a folder that isn't a memory card (a phone dump, a second shooter's drive): the
/// person picks it in a dialog, and only then may the app read it.
#[tauri::command]
pub async fn photos_pick_source(app: tauri::AppHandle) -> R<Option<String>> {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().set_title("Import photos from…").pick_folder(move |f| {
        let _ = tx.send(f);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten()).await.map_err(err)?;
    let Some(fp) = picked else { return Ok(None) };
    let p = fp.into_path().map_err(err)?;
    let canon = fs::canonicalize(&p).unwrap_or(p);
    if canon.components().filter(|c| matches!(c, Component::Normal(_))).count() < 2 {
        return Err("Pick the folder with the photos in it, not a whole disk.".into());
    }
    app.state::<AppState>().picked_sources.lock().unwrap().push(canon.clone());
    Ok(Some(canon.to_string_lossy().to_string()))
}

// ---------------------------------------------------------------- listing

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaFile {
    pub path: String,
    pub rel: String,
    pub name: String,
    pub size: u64,
    pub mtime_ms: f64,
    pub kind: &'static str,
}

pub fn scan_dir(root: &Path, max_files: usize) -> Vec<MediaFile> {
    let mut out = vec![];
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            if skip_name(&name) {
                continue;
            }
            let Ok(m) = e.metadata() else { continue };
            let p = e.path();
            if m.is_dir() {
                if depth < 8 {
                    stack.push((p, depth + 1));
                }
                continue;
            }
            let Some(kind) = media_kind(&name) else { continue };
            let rel = p.strip_prefix(root).unwrap_or(&p).to_string_lossy().replace('\\', "/");
            out.push(MediaFile { path: p.to_string_lossy().to_string(), rel, name, size: m.len(), mtime_ms: mtime_ms(&m), kind });
            if out.len() >= max_files {
                return out;
            }
        }
    }
    out.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

/// Every photo and video under a folder (a card's DCIM, or a job's raws/edits folder).
#[tauri::command]
pub fn photos_scan(state: State<AppState>, path: String) -> R<Vec<MediaFile>> {
    let p = readable(&state, &path)?;
    Ok(scan_dir(&p, 100_000))
}

#[tauri::command]
pub fn photos_list(state: State<AppState>, path: String) -> R<Value> {
    let p = readable(&state, &path)?;
    let mut out = vec![];
    let exists = p.is_dir();
    if let Ok(rd) = fs::read_dir(&p) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if skip_name(&name) {
                continue;
            }
            if let Ok(m) = e.metadata() {
                out.push(json!({ "name": name, "isDir": m.is_dir(), "size": m.len(), "mtimeMs": mtime_ms(&m) }));
            }
        }
    }
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(json!({ "exists": exists, "entries": out }))
}

#[tauri::command]
pub fn photos_mkdir(state: State<AppState>, path: String) -> R<()> {
    fs::create_dir_all(writable(&state, &path)?).map_err(err)
}

/// Rename a shoot's folder (the shoot moved, or the client's name changed). Never replaces anything.
pub fn rename_dir(from: &Path, to: &Path, roots: &[PathBuf]) -> R<()> {
    let canon = fs::canonicalize(from).map_err(|_| format!("That folder isn't there: {}", from.display()))?;
    if !canon.is_dir() {
        return Err(format!("Not a folder: {}", from.display()));
    }
    if roots.iter().any(|r| *r == canon) {
        return Err("The library folder itself can't be renamed here.".into());
    }
    if to.exists() {
        return Err(format!("There's already a folder called {}", to.display()));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::rename(from, to).map_err(err)
}

#[tauri::command]
pub fn photos_rename(state: State<AppState>, from: String, to: String) -> R<()> {
    let (f, t) = (writable(&state, &from)?, writable(&state, &to)?);
    rename_dir(&f, &t, &roots_from_config(&config(&state)))
}

#[tauri::command]
pub fn photos_open(state: State<AppState>, path: String) -> R<()> {
    let p = readable(&state, &path)?;
    if !p.exists() {
        return Err(format!("That folder isn't there: {path}"));
    }
    tauri_plugin_opener::open_path(p, None::<&str>).map_err(err)
}

/// Safely remove a memory card.
#[tauri::command]
pub fn photos_eject(path: String) -> R<()> {
    let p = clean_abs(&path)?;
    let (parents, testing) = volume_parents();
    if !parents.iter().any(|v| p.parent() == Some(v.as_path())) {
        return Err("That isn't a memory card or removable drive.".into());
    }
    if testing {
        return Ok(());
    }
    let run = |cmd: &str, args: &[&str]| -> R<()> {
        let o = Command::new(cmd).args(args).output().map_err(err)?;
        if o.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&o.stderr).trim().to_string())
        }
    };
    let s = p.to_string_lossy().to_string();
    if cfg!(target_os = "macos") {
        return run("diskutil", &["eject", &s]).map_err(|e| format!("Couldn't eject the card: {e}"));
    }
    run("gio", &["mount", "--eject", &s])
        .or_else(|_| run("gio", &["mount", "--unmount", &s]))
        .or_else(|_| run("umount", &[&s]))
        .map_err(|e| format!("Couldn't eject the card (close any windows showing it and try again): {e}"))
}

// ---------------------------------------------------------------- copying

#[derive(Deserialize, Clone)]
pub struct CopyItem {
    pub src: String,
    pub dests: Vec<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct DestResult {
    pub path: String,
    pub status: String, // copied | skipped | error
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub state: String, // running | done | cancelled
    pub total_files: usize,
    pub done_files: usize,
    pub total_bytes: u64,
    pub done_bytes: u64,
    pub copied: usize,
    pub skipped: usize,
    pub errors: usize,
    pub current: Option<String>,
    pub started_ms: f64,
    pub results: Vec<(String, Vec<DestResult>)>,
}

pub struct ImportJob {
    pub progress: Mutex<Progress>,
    pub cancel: AtomicBool,
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

/// "IMG_0001.CR3" -> "IMG_0001-2.CR3", "-3", ... until the name is free.
pub fn free_name(p: &Path) -> PathBuf {
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = p.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    for i in 2..10_000 {
        let c = p.with_file_name(format!("{stem}-{i}{ext}"));
        if !c.exists() {
            return c;
        }
    }
    p.with_file_name(format!("{stem}-{}{ext}", now_ms() as u64))
}

fn hash_file(p: &Path) -> std::io::Result<u64> {
    let mut f = fs::File::open(p)?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let mut buf = vec![0u8; 4 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.write(&buf[..n]);
    }
    Ok(h.finish())
}

/// Copy one file: write to a hidden temp file, keep the original's modified time, flush to disk,
/// rename into place, then (verify) read it back and compare. `on_bytes` reports progress and
/// returns false to cancel.
pub fn copy_one(src: &Path, dest: &Path, verify: bool, on_bytes: &mut dyn FnMut(u64) -> bool) -> Result<String, String> {
    let meta = fs::metadata(src).map_err(|e| format!("Can't read {}: {e}", src.display()))?;
    let mut dest = dest.to_path_buf();
    if let Ok(d) = fs::metadata(&dest) {
        if d.len() == meta.len() {
            on_bytes(meta.len());
            return Ok("skipped".into());
        }
        dest = free_name(&dest);
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    let name = dest.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = dest.with_file_name(format!(".{name}.kbsp-part"));
    let result = (|| -> Result<u64, String> {
        let mut input = fs::File::open(src).map_err(err)?;
        let mut out = fs::File::create(&tmp).map_err(err)?;
        let mut h = std::collections::hash_map::DefaultHasher::new();
        let mut buf = vec![0u8; 4 << 20];
        loop {
            let n = input.read(&mut buf).map_err(|e| format!("Read error on the card: {e}"))?;
            if n == 0 {
                break;
            }
            h.write(&buf[..n]);
            out.write_all(&buf[..n]).map_err(|e| format!("Write error: {e}"))?;
            if !on_bytes(n as u64) {
                return Err("cancelled".into());
            }
        }
        out.flush().map_err(err)?;
        if let Ok(t) = meta.modified() {
            let _ = out.set_modified(t);
        }
        out.sync_all().map_err(err)?;
        Ok(h.finish())
    })();
    let sum = match result {
        Ok(s) => s,
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
    };
    fs::rename(&tmp, &dest).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        err(e)
    })?;
    if verify && hash_file(&dest).map_err(err)? != sum {
        let _ = fs::remove_file(&dest);
        return Err("The copy didn't match the original (bad card reader or cable?). Try again.".into());
    }
    Ok(format!("copied:{}", dest.to_string_lossy()))
}

pub fn run_copy(job: Arc<ImportJob>, items: Vec<CopyItem>, verify: bool) {
    for item in items {
        if job.cancel.load(Ordering::SeqCst) {
            break;
        }
        job.progress.lock().unwrap().current = Some(item.src.clone());
        let mut results = vec![];
        for d in &item.dests {
            let j2 = job.clone();
            let mut on_bytes = |n: u64| {
                j2.progress.lock().unwrap().done_bytes += n;
                !j2.cancel.load(Ordering::SeqCst)
            };
            let r = copy_one(Path::new(&item.src), Path::new(d), verify, &mut on_bytes);
            let mut p = job.progress.lock().unwrap();
            match r {
                Ok(s) if s == "skipped" => {
                    p.skipped += 1;
                    results.push(DestResult { path: d.clone(), status: "skipped".into(), error: None });
                }
                Ok(s) => {
                    p.copied += 1;
                    let path = s.strip_prefix("copied:").unwrap_or(d).to_string();
                    results.push(DestResult { path, status: "copied".into(), error: None });
                }
                Err(e) if e == "cancelled" => break,
                Err(e) => {
                    p.errors += 1;
                    results.push(DestResult { path: d.clone(), status: "error".into(), error: Some(e) });
                }
            }
        }
        let mut p = job.progress.lock().unwrap();
        p.done_files += 1;
        p.results.push((item.src.clone(), results));
    }
    let mut p = job.progress.lock().unwrap();
    p.current = None;
    p.state = if job.cancel.load(Ordering::SeqCst) { "cancelled".into() } else { "done".into() };
}

#[tauri::command]
pub fn photos_copy_start(state: State<AppState>, items: Vec<CopyItem>, verify: Option<bool>) -> R<String> {
    let mut total_bytes = 0u64;
    let mut need: HashMap<PathBuf, u64> = HashMap::new();
    for it in &items {
        let src = readable(&state, &it.src)?;
        let size = fs::metadata(&src).map_err(|e| format!("Can't read {}: {e}", it.src))?.len();
        for d in &it.dests {
            let dest = writable(&state, d)?;
            total_bytes += size;
            if !dest.exists() {
                // group by the drive the file lands on
                let mut q = dest.clone();
                while !q.exists() {
                    match q.parent() {
                        Some(p) => q = p.to_path_buf(),
                        None => break,
                    }
                }
                *need.entry(q).or_default() += size;
            }
        }
    }
    // free space, per destination folder (a little slack for the file system)
    let mut by_dev: Vec<(PathBuf, u64)> = vec![];
    for (dir, bytes) in need {
        if let Some((_, b)) = by_dev.iter_mut().find(|(d, _)| same_disk(d, &dir)) {
            *b += bytes;
        } else {
            by_dev.push((dir, bytes));
        }
    }
    for (dir, bytes) in by_dev {
        if let Some(sp) = space(&dir) {
            if sp.free_bytes < bytes + (256 << 20) {
                return Err(format!(
                    "Not enough space in {}: the import needs {:.1} GB and {:.1} GB is free.",
                    dir.display(),
                    bytes as f64 / 1e9,
                    sp.free_bytes as f64 / 1e9
                ));
            }
        }
    }
    let id = format!("imp{}", now_ms() as u64);
    let job = Arc::new(ImportJob {
        progress: Mutex::new(Progress {
            state: "running".into(),
            total_files: items.len(),
            total_bytes,
            started_ms: now_ms(),
            ..Default::default()
        }),
        cancel: AtomicBool::new(false),
    });
    state.imports.lock().unwrap().insert(id.clone(), job.clone());
    let verify = verify.unwrap_or(true);
    std::thread::spawn(move || run_copy(job, items, verify));
    Ok(id)
}

#[cfg(unix)]
fn same_disk(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(x), Ok(y)) => x.dev() == y.dev(),
        _ => false,
    }
}
#[cfg(not(unix))]
fn same_disk(a: &Path, b: &Path) -> bool {
    a == b
}

#[tauri::command]
pub fn photos_copy_status(state: State<AppState>, id: String) -> R<Value> {
    let job = state.imports.lock().unwrap().get(&id).cloned().ok_or("Unknown import")?;
    let p = job.progress.lock().unwrap().clone();
    let finished = p.state != "running";
    let mut v = serde_json::to_value(&p).map_err(err)?;
    if finished {
        v["results"] = Value::Array(
            p.results.iter().map(|(src, d)| json!({ "src": src, "dests": d })).collect(),
        );
        state.imports.lock().unwrap().remove(&id);
    } else {
        v.as_object_mut().unwrap().remove("results");
    }
    Ok(v)
}

#[tauri::command]
pub fn photos_copy_cancel(state: State<AppState>, id: String) -> R<()> {
    if let Some(job) = state.imports.lock().unwrap().get(&id) {
        job.cancel.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds() {
        assert_eq!(media_kind("IMG_0001.CR3"), Some("raw"));
        assert_eq!(media_kind("DSC09999.ARW"), Some("raw"));
        assert_eq!(media_kind("a.JPG"), Some("jpeg"));
        assert_eq!(media_kind("C0001.MP4"), Some("video"));
        assert_eq!(media_kind("notes.txt"), None);
        assert!(skip_name(".Trashes") && skip_name("a.sync-conflict-20260101.jpg") && !skip_name("IMG_1.CR3"));
    }

    #[test]
    fn roots_need_depth() {
        let cfg = json!({ "photos": { "root": "/", "backup": "/home" } });
        assert!(roots_from_config(&cfg).is_empty());
        let dir = tempfile::tempdir().unwrap();
        let cfg = json!({ "photos": { "root": dir.path().to_string_lossy() } });
        let roots = roots_from_config(&cfg);
        assert_eq!(roots.len(), 1);
        assert!(inside_any(&dir.path().join("Raws/New Client/2026-01-02 Proposal"), &roots));
        assert!(!inside_any(Path::new("/etc/passwd"), &roots));
    }

    #[test]
    fn copies_verifies_skips_and_renames() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("card/DCIM/100CANON/IMG_0001.CR3");
        fs::create_dir_all(src.parent().unwrap()).unwrap();
        fs::write(&src, vec![7u8; 9_000_000]).unwrap();
        let dest = dir.path().join("lib/Raws/A/IMG_0001.CR3");
        let mut seen = 0u64;
        let r = copy_one(&src, &dest, true, &mut |n| { seen += n; true }).unwrap();
        assert!(r.starts_with("copied:"));
        assert_eq!(seen, 9_000_000);
        assert_eq!(fs::read(&dest).unwrap().len(), 9_000_000);
        assert_eq!(fs::metadata(&dest).unwrap().modified().unwrap(), fs::metadata(&src).unwrap().modified().unwrap());
        // same file again: skipped
        assert_eq!(copy_one(&src, &dest, true, &mut |_| true).unwrap(), "skipped");
        // a different file with the same name: kept, the new one gets "-2"
        let src2 = dir.path().join("card2/IMG_0001.CR3");
        fs::create_dir_all(src2.parent().unwrap()).unwrap();
        fs::write(&src2, b"other").unwrap();
        let r2 = copy_one(&src2, &dest, true, &mut |_| true).unwrap();
        assert!(r2.ends_with("IMG_0001-2.CR3"), "{r2}");
        // cancelled midway: no partial file left
        let dest3 = dir.path().join("lib/Raws/B/IMG_0001.CR3");
        assert_eq!(copy_one(&src, &dest3, true, &mut |_| false).unwrap_err(), "cancelled");
        assert!(fs::read_dir(dest3.parent().unwrap()).unwrap().next().is_none());
    }

    #[test]
    fn renames_without_replacing() {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        let a = root.join("2026/5. A WEDDING (11.21.26)");
        fs::create_dir_all(a.join("RAWS")).unwrap();
        fs::write(a.join("RAWS/x.CR3"), b"x").unwrap();
        let b = root.join("2026/5. A WEDDING (11.28.26)");
        rename_dir(&a, &b, &[root.clone()]).unwrap();
        assert!(b.join("RAWS/x.CR3").exists() && !a.exists());
        fs::create_dir_all(&a).unwrap();
        assert!(rename_dir(&a, &b, &[root.clone()]).is_err(), "never replaces a folder");
        assert!(rename_dir(&root, &root.join("x"), &[root.clone()]).is_err(), "not the library itself");
    }

    #[test]
    fn scans_media_only() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path().join("DCIM/100CANON");
        fs::create_dir_all(&d).unwrap();
        for n in ["IMG_1.CR3", "IMG_1.JPG", "MVI_2.MP4", ".IMG_3.CR3", "info.txt"] {
            fs::write(d.join(n), b"x").unwrap();
        }
        let files = scan_dir(dir.path(), 100);
        let names: Vec<_> = files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(names, vec!["DCIM/100CANON/IMG_1.CR3", "DCIM/100CANON/IMG_1.JPG", "DCIM/100CANON/MVI_2.MP4"]);
    }
}

mod license;
mod dock_icon;
mod form_factor;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressMsg {
    progress: f32,
    phase: String,
}

fn write_temp(dir: &std::path::Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let p = dir.join(name);
    std::fs::write(&p, bytes).map_err(|e| e.to_string())?;
    Ok(p)
}

/// Clips the webview has handed over once. Each lives in its own directory
/// next to the cache of its effect-independent transcodes, so changing the
/// effect neither re-sends the clip nor re-transcodes it.
struct Sources {
    root: PathBuf,
    next: AtomicU64,
    staged: Mutex<HashMap<String, PathBuf>>,
}

impl Sources {
    fn new() -> Self {
        Self {
            root: std::env::temp_dir().join(format!("dmosh-sources-{}", std::process::id())),
            next: AtomicU64::new(0),
            staged: Mutex::new(HashMap::new()),
        }
    }

    fn source(&self, id: &str) -> Result<PathBuf, String> {
        self.staged
            .lock()
            .map_err(|_| "source registry unavailable")?
            .get(id)
            .map(|dir| dir.join("source"))
            .ok_or_else(|| "this clip is no longer loaded; open it again".into())
    }
}

/// Cancel flags of running renders, by the webview's job id.
#[derive(Default)]
struct Jobs(Mutex<HashMap<String, Arc<AtomicBool>>>);

/// Receive a clip once, as a raw binary body. JSON would encode every byte
/// as a decimal number and multiply the transfer several times over.
#[tauri::command]
async fn stage_source(request: Request<'_>, sources: State<'_, Sources>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("stage_source expects the clip as raw bytes".into());
    };
    let id = sources.next.fetch_add(1, Ordering::Relaxed).to_string();
    let dir = sources.root.join(&id);
    std::fs::create_dir_all(dir.join("cache")).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("source"), bytes).map_err(|e| e.to_string())?;
    sources.staged.lock().map_err(|_| "source registry unavailable")?.insert(id.clone(), dir);
    Ok(id)
}

#[tauri::command]
async fn check_source(id: String, sources: State<'_, Sources>) -> Result<(), String> {
    let path = sources.source(&id)?;
    tauri::async_runtime::spawn_blocking(move || dmosh_core::mosh::check_source(&path))
        .await
        .map_err(|e| e.to_string())?
}

/// Laptop or desktop, asked of the OS; picks the empty-state mascot.
#[tauri::command]
fn form_factor() -> &'static str {
    form_factor::detect().as_str()
}

#[tauri::command]
fn release_source(id: String, sources: State<'_, Sources>) {
    if let Some(dir) = sources.staged.lock().ok().and_then(|mut staged| staged.remove(&id)) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[tauri::command]
fn cancel_mosh(job: String, jobs: State<'_, Jobs>) {
    if let Some(flag) = jobs.0.lock().ok().and_then(|jobs| jobs.get(&job).cloned()) {
        flag.store(true, Ordering::SeqCst);
    }
}

/// Datamosh one or two clips with the native engine. Input clips are passed as
/// raw bytes (Tauri transfers ArrayBuffers efficiently); the moshed MP4 is
/// returned as bytes. Heavy work runs off the UI thread.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn mosh(
    app: AppHandle,
    sources: State<'_, Sources>,
    jobs: State<'_, Jobs>,
    input_a: Option<Vec<u8>>,
    input_b: Option<Vec<u8>>,
    source_a: Option<String>,
    source_b: Option<String>,
    job: Option<String>,
    mut options: dmosh_core::MoshOptions,
    on_progress: Channel<ProgressMsg>,
    preview: Option<bool>,
    comparison: Option<bool>,
) -> Result<Response, String> {
    // Gate before doing any work (no-op in self-compiled builds).
    license::check(&app)?;
    let preview = preview.unwrap_or(false);
    let comparison = comparison.unwrap_or(false);
    options.comparison = comparison;
    if preview {
        // A free preview must stay a preview even if IPC is called directly.
        options.max_dimension = options.max_dimension.clamp(2, 360);
        options.keep_audio = false;
    }
    let staged_a = source_a.as_deref().map(|id| sources.source(id)).transpose()?;
    let staged_b = source_b.as_deref().map(|id| sources.source(id)).transpose()?;
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(job) = &job {
        jobs.0.lock().map_err(|_| "job registry unavailable")?.insert(job.clone(), cancel.clone());
    }
    // Transcodes are cached per staged clip; a two-clip transition is cheap
    // to redo and keeps its existing uncached path.
    let engine_job = dmosh_core::Job {
        cancel,
        cache: staged_a
            .as_ref()
            .filter(|_| staged_b.is_none() && input_b.is_none())
            .and_then(|source| source.parent().map(|dir| dir.join("cache"))),
    };
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let work = std::env::temp_dir().join(format!(
            "dmosh-job-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;

        let mut inputs = vec![match (staged_a, input_a) {
            (Some(path), _) => path,
            (None, Some(bytes)) => write_temp(&work, "a.in", &bytes)?,
            (None, None) => return Err("no input clip".into()),
        }];
        if let Some(path) = staged_b {
            inputs.push(path);
        } else if let Some(b) = input_b {
            inputs.push(write_temp(&work, "b.in", &b)?);
        }

        let progress = |p: f32, phase: &str| {
            let _ = on_progress.send(ProgressMsg { progress: p, phase: phase.to_string() });
        };
        let out = dmosh_core::mosh_job(&inputs, &options, &progress, &engine_job);
        let out = match out {
            Ok(out) => out,
            Err(error) => {
                let _ = std::fs::remove_dir_all(&work);
                return Err(error);
            }
        };
        let bytes = std::fs::read(&out).map_err(|e| e.to_string())?;
        let bytes = if comparison {
            let reference = match std::fs::read(out.with_file_name("clean-reference.mp4")) {
                Ok(reference) => reference,
                Err(error) if options.effect == "transition" && error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
                Err(error) => return Err(format!("could not read the matched clean comparison: {error}")),
            };
            let length = u32::try_from(bytes.len()).map_err(|_| "the comparison result is too large")?;
            let mut envelope = Vec::with_capacity(8 + bytes.len() + reference.len());
            envelope.extend_from_slice(b"DMCP");
            envelope.extend_from_slice(&length.to_le_bytes());
            envelope.extend_from_slice(&bytes);
            envelope.extend_from_slice(&reference);
            envelope
        } else { bytes };

        // Best-effort cleanup of both the job inputs and the engine's work dir.
        let _ = std::fs::remove_dir_all(&work);
        if let Some(parent) = out.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
        Ok(bytes)
    })
    .await
    .map_err(|e| e.to_string());
    if let Some(job) = &job {
        if let Ok(mut jobs) = jobs.0.lock() {
            jobs.remove(job);
        }
    }
    let result = result??;

    // Count a successful mosh against the trial (no-op in self-compiled builds).
    if !preview {
        license::note_use(&app);
    }
    Ok(Response::new(result))
}

/// Write the moshed bytes to a path the user chose via the native Save dialog.
#[tauri::command]
async fn write_file(path: String, data: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || std::fs::write(&path, &data).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn license_status(app: AppHandle) -> license::Status {
    license::status(&app)
}

#[tauri::command]
fn activate(app: AppHandle, key: String) -> Result<license::Status, String> {
    license::activate(&app, &key)
}

/// Only official desktop builds follow the official update channel. In
/// particular, a source-built unlocked app must never replace itself with a
/// trial build. Linux package-manager installations retain their own update
/// path; the in-app channel distributes AppImages on Linux.
#[tauri::command]
fn updater_enabled() -> bool {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    cfg!(feature = "licensed")
        && matches!(bundle_type(), Some(BundleType::App | BundleType::Nsis | BundleType::Msi | BundleType::AppImage))
}

/// Point the engine at the bundled ffmpeg sidecar (placed next to the executable
/// by Tauri's `externalBin`). An explicit `DMOSH_FFMPEG` env wins; otherwise we
/// fall through to a system `ffmpeg` on PATH (e.g. self-compiled dev runs).
fn configure_ffmpeg() {
    if std::env::var_os("DMOSH_FFMPEG").is_some() {
        return;
    }
    let name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(sidecar) = exe.parent().map(|d| d.join(name)) {
            if sidecar.exists() {
                std::env::set_var("DMOSH_FFMPEG", sidecar);
            }
        }
    }
}

/// Native app menu. Custom items emit a "menu" event the frontend acts on
/// (open/save/mosh/links); standard items (quit, copy/paste, …) are handled by
/// the OS so the license-key field and friends behave natively.
fn build_menu<R: Runtime>(handle: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let check_updates = MenuItem::with_id(
        handle,
        "check-updates",
        "Check for Updates…",
        updater_enabled(),
        None::<&str>,
    )?;
    let app_menu = Submenu::with_items(
        handle,
        "dmosh",
        true,
        &[
            &PredefinedMenuItem::about(handle, Some("dmosh"), None)?,
            &MenuItem::with_id(handle, "replay-dock", "Replay Flower Animation", cfg!(target_os = "macos"), None::<&str>)?,
            &check_updates,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::hide(handle, None)?,
            &PredefinedMenuItem::quit(handle, None)?,
        ],
    )?;
    let file = Submenu::with_items(
        handle,
        "File",
        true,
        &[
            &MenuItem::with_id(handle, "open", "Open Clip…", true, Some("CmdOrCtrl+O"))?,
            &MenuItem::with_id(handle, "export", "Export…", true, Some("CmdOrCtrl+S"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        handle,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(handle, None)?,
            &PredefinedMenuItem::redo(handle, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::cut(handle, None)?,
            &PredefinedMenuItem::copy(handle, None)?,
            &PredefinedMenuItem::paste(handle, None)?,
            &PredefinedMenuItem::select_all(handle, None)?,
        ],
    )?;
    let help = Submenu::with_items(
        handle,
        "Help",
        true,
        &[
            &MenuItem::with_id(handle, "github", "dmosh on GitHub", true, None::<&str>)?,
            &MenuItem::with_id(handle, "sponsor", "Sponsor dmosh", true, None::<&str>)?,
        ],
    )?;
    Menu::with_items(handle, &[&app_menu, &file, &edit, &help])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    configure_ffmpeg();
    let builder = tauri::Builder::default();
    #[cfg(feature = "licensed")]
    let builder = builder
        // Two app processes must not race to replace the same installation,
        // or install while another window still owns unsaved work.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            dock_icon::install(app.handle());
            Ok(())
        })
        .menu(|handle| build_menu(handle))
        .on_menu_event(|app, event| {
            let id = event.id().0.as_str();
            if id == "replay-dock" {
                dock_icon::replay(app);
                return;
            }
            if matches!(id, "open" | "export" | "github" | "sponsor" | "check-updates") {
                let _ = app.emit("menu", id);
            }
        })
        .manage(Sources::new())
        .manage(Jobs::default())
        .invoke_handler(tauri::generate_handler![mosh, stage_source, check_source, release_source, cancel_mosh, write_file, license_status, activate, updater_enabled, form_factor])
        .build(tauri::generate_context!())
        .expect("error while building dmosh")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let _ = std::fs::remove_dir_all(&app.state::<Sources>().root);
                dock_icon::shutdown(app);
            }
        });
}

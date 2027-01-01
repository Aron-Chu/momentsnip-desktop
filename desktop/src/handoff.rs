//! Only a verified export or a checked, user-selected library video enters here.
//! The editor never supplies a path or an offset. It gets a read-only file from
//! WebView2, so a long video is read from disk as it plays and never copied.
//! Older WebView2 versions can't pass a file, so there it arrives in parts.
use crate::{Shared, finished, library, lock, main_only, outside, shelf, starter, worker};
use serde::Serialize;
use std::{
    fs::File,
    io::{Read, Seek},
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, SystemTime},
};
use tauri::{Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, ipc::Response};

/// Only for a clip that has to be copied in parts. A file from disk has no limit here.
const PARTS_LIMIT: u64 = 1024 * 1024 * 1024;
const CHUNK: u64 = 1024 * 1024;
const FAILED: &str = "Tiltup couldn’t read the saved clip. Your clip is saved.";
const CLOSED: &str = "No clip is waiting. Choose a video to edit.";
const BUSY: &str =
    "Tiltup already has a clip open. Close that Tiltup window, then choose Edit in Tiltup again.";

const TOO_BIG_FOR_PARTS: &str = "Tiltup needs a newer Microsoft Edge WebView2 to open a video over 1 GB. Windows updates it by itself. Restart Windows and try again, or trim a shorter clip.";
const MOVED: &str = "This video isn’t where it was when you started. Choose it again to carry on.";

#[derive(Serialize, Clone)]
pub struct Details {
    name: String,
    size: u64,
    /// Names the clip to Momentsnip later. It means nothing anywhere else.
    from: Option<String>,
    /// The message that brings the file. Without one, the clip comes in parts.
    ticket: Option<u32>,
}

pub struct Saved {
    path: PathBuf,
    file: File,
    modified: SystemTime,
    details: Details,
}

impl Saved {
    pub fn pin(path: &Path, file: File) -> Result<Self, String> {
        let meta = file.metadata().map_err(|_| FAILED)?;
        if !meta.is_file() || meta.len() == 0 {
            return Err(FAILED.into());
        }
        let name = path
            .file_name()
            .ok_or(FAILED)?
            .to_string_lossy()
            .into_owned();
        Ok(Self {
            path: path.to_owned(),
            file,
            modified: meta.modified().map_err(|_| FAILED)?,
            details: Details {
                name,
                size: meta.len(),
                from: None,
                ticket: None,
            },
        })
    }
    pub fn know_as(&mut self, id: &str) {
        self.details.from = Some(id.to_owned());
    }
    pub fn is(&self, id: &str) -> bool {
        self.details.from.as_deref() == Some(id)
    }
    fn check(&self) -> Result<(), String> {
        let meta = self.file.metadata().map_err(|_| FAILED)?;
        if meta.len() != self.details.size || meta.modified().ok() != Some(self.modified) {
            return Err(FAILED.into());
        }
        Ok(())
    }
    fn transfer(&self) -> Result<Transfer, String> {
        self.check()?;
        let mut file = self.file.try_clone().map_err(|_| FAILED)?;
        file.rewind().map_err(|_| FAILED)?;
        Ok(Transfer {
            saved: Self {
                path: self.path.clone(),
                file,
                modified: self.modified,
                details: self.details.clone(),
            },
            remaining: self.details.size,
            started: false,
        })
    }
}

pub struct Transfer {
    saved: Saved,
    remaining: u64,
    started: bool,
}
impl Transfer {
    fn begin(&mut self) -> Result<Details, String> {
        if self.started {
            return Err(CLOSED.into());
        }
        self.started = true;
        Ok(self.saved.details.clone())
    }
    /// The same file, opened where it is now and held so nobody can change or
    /// remove it while Tiltup reads it. None when it was moved after saving.
    fn on_disk(&self) -> Option<(PathBuf, File)> {
        let path = self.saved.path.canonicalize().ok()?;
        let stamp = library::file_stamp(&self.saved.file).ok()?;
        let held = library::pin(&path, &stamp).ok()?;
        Some((path, held))
    }
    fn next(&mut self) -> Result<Vec<u8>, String> {
        if !self.started || self.remaining == 0 {
            return Err(CLOSED.into());
        }
        self.saved.check()?;
        let mut bytes = vec![0; self.remaining.min(CHUNK) as usize];
        self.saved.file.read_exact(&mut bytes).map_err(|_| FAILED)?;
        self.remaining -= bytes.len() as u64;
        if self.remaining == 0 {
            self.saved.check()?;
        }
        Ok(bytes)
    }
}

#[tauri::command]
pub async fn open_tiltup(window: WebviewWindow, state: State<'_, Shared>) -> Result<(), String> {
    show_editor(window, state, true, None)
}

// The main window keeps consent and the save receipt. Closing an editor only
// sends a notification, never opens a file or replaces an existing project.
#[tauri::command]
pub fn watch_editor_close(
    window: WebviewWindow,
    state: State<'_, Shared>,
    closed: tauri::ipc::Channel<()>,
) -> Result<bool, String> {
    main_only(&window)?;
    let mut session = lock(&state);
    // The editor may already have closed since the first open attempt.
    let occupied = window.get_webview_window("tiltup").is_some();
    session.editor_closed = occupied.then_some(closed);
    Ok(occupied)
}

#[tauri::command]
pub async fn launch_editor(window: WebviewWindow, state: State<'_, Shared>) -> Result<(), String> {
    show_editor(window, state, false, None)
}

pub(crate) fn from_library(
    window: WebviewWindow,
    state: State<'_, Shared>,
    saved: Saved,
) -> Result<(), String> {
    show_editor(window, state, true, Some(saved))
}

fn show_editor(
    window: WebviewWindow,
    state: State<'_, Shared>,
    transfer: bool,
    selected: Option<Saved>,
) -> Result<(), String> {
    main_only(&window)?;
    open_editor(window.app_handle(), state, transfer, selected)
}

// Only local launches use this path. No path, URL or previous export is consumed.
#[cfg(windows)]
pub(crate) fn open_direct(app: &tauri::AppHandle) -> Result<(), String> {
    open_editor(app, app.state::<Shared>(), false, None)
}

fn open_editor(
    app: &tauri::AppHandle,
    state: State<'_, Shared>,
    transfer: bool,
    selected: Option<Saved>,
) -> Result<(), String> {
    if let Some(editor) = app.get_webview_window("tiltup") {
        let _ = editor.unminimize();
        let _ = editor.show();
        let _ = editor.set_focus();
        return if transfer { Err(BUSY.into()) } else { Ok(()) };
    }
    {
        let mut session = lock(&state);
        if session.editor_opening
            || session.transfer.is_some()
            || session.picking
            || session.cancel.is_some()
        {
            return Err(BUSY.into());
        }
        if let Some(selected) = selected {
            session.transfer = Some(selected.transfer()?);
        } else if transfer {
            session.transfer = Some(
                session
                    .saved
                    .as_ref()
                    .ok_or("Save a clip first.")?
                    .as_ref()
                    .map_err(Clone::clone)?
                    .transfer()?,
            );
        }
        session.editor_opening = true;
    }
    let result = WebviewWindowBuilder::new(
        app,
        "tiltup",
        WebviewUrl::App(
            if transfer {
                "editor.html"
            } else {
                "editor.html#choose"
            }
            .into(),
        ),
    )
    .title("Tiltup")
    .background_color(tauri::window::Color(9, 9, 10, 255))
    .theme(Some(tauri::Theme::Dark))
    .inner_size(1150.0, 740.0)
    .min_inner_size(640.0, 520.0)
    .zoom_hotkeys_enabled(true)
    .disable_drag_drop_handler()
    .center()
    .on_navigation(|url| {
        url.host_str() == Some("tauri.localhost")
            && matches!(url.scheme(), "http" | "https")
            && url.path() == "/editor.html"
    })
    // A link never opens a window here. A listed page opens in the person's browser.
    .on_new_window(|url, _| {
        let _ = outside::page(url.as_str());
        tauri::webview::NewWindowResponse::Deny
    })
    // Saving several clips asks this once per file, and this window has nowhere to show it. Only
    // files Tiltup made itself can be downloaded at all.
    .on_permission_request(|_, kind| match kind {
        tauri::webview::PermissionKind::AutomaticDownloads => {
            tauri::webview::PermissionResponse::Allow
        }
        _ => tauri::webview::PermissionResponse::Default,
    })
    .on_download(|view, event| finished::on_download(&view, event))
    .on_web_resource_request(|request, response| {
        if let Some(policy) = worker_policy(request.uri().path()) {
            response.headers_mut().insert(
                tauri::http::header::CONTENT_SECURITY_POLICY,
                tauri::http::HeaderValue::from_static(policy),
            );
        }
    })
    .build();
    {
        let mut session = lock(&state);
        session.editor_opening = false;
        if result.is_err() && transfer {
            session.transfer = None;
        }
    }
    match result {
        Ok(editor) => {
            #[cfg(windows)]
            crate::blend_caption(&editor);
            crate::fit(&editor);
            let _ = editor.set_icon(tauri::include_image!("icons/tiltup.png"));
            let _ = editor.set_focus();
            Ok(())
        }
        Err(_) => {
            if !transfer {
                return Err("Tiltup didn’t open. Try again.".into());
            }
            Err("Tiltup didn’t open. Your clip is saved. Try Edit in Tiltup again.".into())
        }
    }
}

/// Tiltup asks for the clip that is waiting, or, when the person comes back to an
/// edit, for the one that edit was made from.
#[tauri::command]
pub async fn take_clip(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, shelf::Shelf>,
    from: Option<String>,
) -> Result<Details, String> {
    if window.label() != "tiltup" {
        return Err(CLOSED.into());
    }
    if let Some(id) = from {
        let catalog = shelf.index().map_err(|_| MOVED)?;
        let saved = worker(move || {
            let (entry, path, file) = starter::open(&catalog, &id).map_err(|_| MOVED)?;
            if entry.kind != "video" {
                return Err(MOVED.into());
            }
            let mut saved = Saved::pin(&path, file)?;
            saved.know_as(&entry.id);
            Ok(saved)
        })
        .await?;
        lock(&state).transfer = Some(saved.transfer()?);
    }
    let (mut details, on_disk) = {
        let mut session = lock(&state);
        let transfer = session.transfer.as_mut().ok_or(CLOSED)?;
        (transfer.begin()?, transfer.on_disk())
    };
    if let Some((path, held)) = on_disk {
        let ticket = next_ticket();
        if give(&window, path, ticket).await {
            details.ticket = Some(ticket);
            let mut session = lock(&state);
            session.transfer = None;
            session.editing = Some(held);
            return Ok(details);
        }
    }
    if details.size > PARTS_LIMIT {
        lock(&state).transfer = None;
        return Err(TOO_BIG_FOR_PARTS.into());
    }
    Ok(details)
}

fn next_ticket() -> u32 {
    use std::sync::atomic::{AtomicU32, Ordering};
    static NEXT: AtomicU32 = AtomicU32::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// Passes one file to the page as a read-only file handle. False when this
/// WebView2 can't, and then nothing was sent.
async fn give(window: &WebviewWindow, path: PathBuf, ticket: u32) -> bool {
    #[cfg(feature = "qa")]
    if std::env::var_os("MS_QA_PARTS").is_some() {
        return false;
    }
    let (send, sent) = mpsc::channel();
    let asked = window.with_webview(move |view| {
        let _ = send.send(post_file(&view, &path, ticket).is_ok());
    });
    asked.is_ok()
        && worker(move || {
            sent.recv_timeout(Duration::from_secs(10))
                .map_err(|_| FAILED.to_string())
        })
        .await
        .unwrap_or(false)
}

#[cfg(windows)]
fn post_file(
    view: &tauri::webview::PlatformWebview,
    path: &Path,
    ticket: u32,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_FILE_SYSTEM_HANDLE_PERMISSION_READ_ONLY, ICoreWebView2_23,
        ICoreWebView2Environment14,
    };
    use windows_core::{HSTRING, Interface};
    let text = path.to_string_lossy();
    let path = HSTRING::from(text.strip_prefix(r"\\?\").unwrap_or(&text));
    let message = HSTRING::from(format!("{{\"tiltupClip\":{ticket}}}"));
    // SAFETY: runs on the window's own thread. Every pointer is a live local or a
    // counted reference, and nothing here outlives the calls.
    unsafe {
        let host = view.environment().cast::<ICoreWebView2Environment14>()?;
        let page = view
            .controller()
            .CoreWebView2()?
            .cast::<ICoreWebView2_23>()?;
        let file = host.CreateWebFileSystemFileHandle(
            &path,
            COREWEBVIEW2_FILE_SYSTEM_HANDLE_PERMISSION_READ_ONLY,
        )?;
        let mut items = [Some(file.cast::<windows_core::IUnknown>()?)];
        let mut objects = None;
        host.CreateObjectCollection(1, items.as_mut_ptr(), &mut objects)?;
        let objects = objects.ok_or_else(windows_core::Error::empty)?;
        page.PostWebMessageAsJsonWithAdditionalObjects(&message, &objects)
    }
}

#[cfg(not(windows))]
fn post_file(_: &tauri::webview::PlatformWebview, _: &Path, _: u32) -> Result<(), ()> {
    Err(())
}

/// A worker takes its policy from its own file, not from the page. The one that
/// writes captions may fetch the speech model, which the page asks about first.
/// The page itself and every other script stay closed to all outside hosts.
fn worker_policy(path: &str) -> Option<&'static str> {
    let script = path.strip_prefix("/assets/")?.strip_suffix(".js")?;
    if script.contains('/') {
        return None;
    }
    Some(if script.starts_with("captionWorker-") {
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://huggingface.co https://*.huggingface.co https://*.hf.co"
    } else {
        "default-src 'none'; script-src 'self'; connect-src 'self'"
    })
}

#[tauri::command]
pub async fn clip_chunk(
    window: WebviewWindow,
    state: State<'_, Shared>,
) -> Result<Response, String> {
    if window.label() != "tiltup" {
        return Err(CLOSED.into());
    }
    let mut session = lock(&state);
    let data = session.transfer.as_mut().ok_or(CLOSED)?;
    let bytes = data.next();
    if data.remaining == 0 || bytes.is_err() {
        session.transfer = None
    }
    bytes.map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    #[ignore = "set MS_QA_RECORDING and MS_QA_OUTPUT to private local test paths"]
    fn recorded_clip_round_trip() {
        use crate::engine;
        let original = std::path::PathBuf::from(std::env::var_os("MS_QA_RECORDING").unwrap());
        let out = std::path::PathBuf::from(std::env::var_os("MS_QA_OUTPUT").unwrap());
        let (file, temp) =
            engine::prepare_input(&original, &std::sync::atomic::AtomicBool::new(false)).unwrap();
        assert!(temp.is_some());
        let media = engine::inspect(&file).unwrap();
        let (info, handle) = engine::export(
            &file,
            &out,
            0,
            media.duration_ms,
            engine::Mode::Precise,
            &std::sync::atomic::AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let mut transfer = Saved::pin(&out, handle).unwrap().transfer().unwrap();
        let details = transfer.begin().unwrap();
        let mut compare = File::open(&out).unwrap();
        let mut n = 0;
        while n < details.size {
            let chunk = transfer.next().unwrap();
            assert!(!chunk.is_empty());
            let mut expected = vec![0; chunk.len()];
            compare.read_exact(&mut expected).unwrap();
            assert_eq!(chunk, expected);
            n += chunk.len() as u64;
        }
        assert_eq!(n, details.size);
        println!("Verified {n} bytes, {info:?}");
        drop(temp);
        assert!(!file.exists());
    }

    #[test]
    fn ordered_and_one_shot() {
        let p =
            std::env::temp_dir().join(format!("momentsnip-{}-transfer.mp4", std::process::id()));
        let q = p.with_extension("moved");
        let mut bytes = vec![0x54; CHUNK as usize];
        bytes.push(7);
        assert!(!q.exists());
        use std::io::Write;
        File::create_new(&p).unwrap().write_all(&bytes).unwrap();
        let staged = File::open(&p).unwrap();
        fs::rename(&p, &q).unwrap();
        File::create_new(&p)
            .unwrap()
            .write_all(b"different file")
            .unwrap();
        let saved = Saved::pin(&p, staged).unwrap();
        let mut t = saved.transfer().unwrap();
        assert!(t.next().is_err());
        assert_eq!(t.begin().unwrap().size, CHUNK + 1);
        assert!(t.begin().is_err());
        assert_eq!(t.next().unwrap(), bytes[..CHUNK as usize]);
        assert_eq!(t.next().unwrap(), [7]);
        assert!(t.next().is_err());
        // Another file has its name now, so the clip isn't given by that name.
        assert!(t.on_disk().is_none());
        fs::write(&q, b"shortened").unwrap();
        assert!(saved.transfer().is_err());
        fs::remove_file(p).unwrap();
        fs::remove_file(q).unwrap();
    }
    #[test]
    fn only_the_caption_worker_may_reach_the_speech_model() {
        let open = worker_policy("/assets/captionWorker-C5YzN0E9.js").unwrap();
        assert!(open.contains("connect-src 'self' https://huggingface.co "));
        for closed in [
            "/assets/editor-DMrzp7gp.js",
            "/assets/src-captionWorker-x.js",
        ] {
            assert!(!worker_policy(closed).unwrap().contains("https:"));
        }
        for other in [
            "/editor.html",
            "/app.js",
            "/assets/a.wasm",
            "/assets/x/captionWorker-a.js",
        ] {
            assert_eq!(worker_policy(other), None);
        }
        // The page's own policy is the closed one.
        assert!(!include_str!("../tauri.conf.json").contains("huggingface"));
    }
    #[test]
    fn an_empty_file_is_refused_and_a_large_one_is_held_where_it_is() {
        let p = std::env::temp_dir().join(format!("momentsnip-{}-large.mp4", std::process::id()));
        File::create_new(&p).unwrap();
        assert!(Saved::pin(&p, File::open(&p).unwrap()).is_err());
        let size = 3 * 1024 * 1024 * 1024;
        let make = |len| {
            File::options()
                .write(true)
                .open(&p)
                .and_then(|file| file.set_len(len))
        };
        make(size).unwrap();
        let mut saved = Saved::pin(&p, File::open(&p).unwrap()).unwrap();
        saved.know_as("one");
        let mut transfer = saved.transfer().unwrap();
        let details = transfer.begin().unwrap();
        assert_eq!((details.size, details.from.as_deref()), (size, Some("one")));
        let (path, held) = transfer.on_disk().unwrap();
        assert_eq!(path, p.canonicalize().unwrap());
        // Nobody can shorten, replace or remove it while Tiltup reads it.
        assert!(make(1).is_err() && fs::remove_file(&p).is_err());
        drop(held);
        drop((transfer, saved));
        fs::remove_file(&p).unwrap();
    }
}

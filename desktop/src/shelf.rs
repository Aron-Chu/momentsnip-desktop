//! Private Desktop commands. Only the main window can choose or offer a clip.
//! IPC uses opaque catalog IDs. No webview may pass a path or a shell command.
use crate::{
    Shared, Source, clipboard, connector,
    dropped::Dropped,
    engine, handoff,
    library::{self, Entry, Library, Stamp},
    lock, main_only,
    playback::Player,
    show_in_explorer, worker,
};
use rfd::FileDialog;
use serde::Serialize;
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow, ipc::Response};

#[derive(Clone)]
pub struct Export {
    path: PathBuf,
    info: Source,
    stamp: Stamp,
}

impl Export {
    pub fn new(path: &Path, info: &Source, verified: &File) -> Option<Self> {
        Some(Self {
            // The person can save through a folder that Windows redirects.
            path: path.canonicalize().ok()?,
            info: info.clone(),
            stamp: library::file_stamp(verified).ok()?,
        })
    }
}

struct Offer {
    id: String,
    token: String,
    started: Instant,
}

impl Drop for Offer {
    fn drop(&mut self) {
        let _ = connector::revoke(&self.token);
    }
}

#[derive(Default)]
pub struct Shelf {
    library: OnceLock<Arc<Library>>,
    assistant: Mutex<Option<Offer>>,
    thumbnail: Arc<Mutex<()>>,
    pub player: Player,
    /// The video open in the trim screen, kept apart so the viewer can’t end it.
    pub source: Player,
}

impl Shelf {
    pub(super) fn catalog(&self, window: &WebviewWindow) -> Result<Arc<Library>, String> {
        main_only(window)?;
        self.index()
    }

    /// The same library for Tiltup's own commands. They check their own window,
    /// and name a clip only by an id the app gave them.
    pub(super) fn index(&self) -> Result<Arc<Library>, String> {
        // Resolve the same Windows per-user application root as the local
        // companion. The protected library and public offers stay separate.
        let base = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|dir| engine::disk::local(dir))
            .ok_or("Local clip storage is unavailable.")?
            .join("com.momentsnip.trim");
        Ok(self
            .library
            .get_or_init(|| Arc::new(Library::new(base.join("library-v1"))))
            .clone())
    }

    pub fn stop(&self) {
        self.end_offer();
        self.player.stop();
        self.source.stop();
    }

    fn end_offer(&self) {
        self.assistant
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
    }
}

fn last(window: &WebviewWindow, state: &Shared) -> Result<Export, String> {
    main_only(window)?;
    let session = lock(state);
    if session.cancel.is_some() || session.picking {
        return Err("Wait for the save to finish.".into());
    }
    session.last_export.clone().ok_or_else(|| {
        if session.exported.is_some() {
            "This file is over 8 GB, so it can’t be copied or added to the library. Use Show in folder."
        } else {
            "Save a clip first, or choose it in the library."
        }
        .into()
    })
}

#[tauri::command]
pub async fn copy_export(window: WebviewWindow, state: State<'_, Shared>) -> Result<(), String> {
    let export = last(&window, &state)?;
    worker(move || {
        let _verified = library::pin(&export.path, &export.stamp)?;
        clipboard::copy_file(&export.path)
    })
    .await
}

#[tauri::command]
pub async fn remember_export(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, Shelf>,
) -> Result<Entry, String> {
    let export = last(&window, &state)?;
    let catalog = shelf.catalog(&window)?;
    let path = export.path.clone();
    let entry = worker(move || {
        let _verified = library::pin(&export.path, &export.stamp)?;
        let info = &export.info;
        catalog.add(&export.path, info.duration, info.width, info.height)
    })
    .await?;
    // Tiltup can ask for this clip again when the person comes back to the edit.
    let mut session = lock(&state);
    if session
        .last_export
        .as_ref()
        .is_some_and(|last| last.path == path)
        && let Some(Ok(saved)) = &mut session.saved
    {
        saved.know_as(&entry.id);
    }
    Ok(entry)
}

#[derive(Serialize)]
pub struct Added {
    entries: Vec<Entry>,
    skipped: usize,
}

fn add_file(catalog: &Library, path: &Path) -> Result<Entry, String> {
    let named = |names: &[&str]| {
        path.extension()
            .is_some_and(|e| names.iter().any(|name| e.eq_ignore_ascii_case(name)))
    };
    let sound = named(&["m4a", "mp3", "wav", "flac"]);
    if !sound && !named(&["mp4"]) {
        return Err(
            "Choose an MP4, or a sound as M4A, MP3, WAV or FLAC. For a recording, trim it first and add the saved clip."
                .into(),
        );
    }
    const LOCAL: &str = "Choose a file on this computer, up to 8 GB.";
    let path = &path.canonicalize().map_err(|_| LOCAL)?;
    let stamp = library::stamp(path).map_err(|_| LOCAL)?;
    let _pin = library::pin(path, &stamp)?;
    let info = if sound {
        engine::inspect_sound(path)?
    } else {
        engine::inspect(path)?
    };
    catalog.add(path, info.duration_ms, info.width, info.height)
}

/// Add every video and sound file the user picks. One bad file doesn't stop the rest, but if
/// none could be added the first reason is shown.
#[tauri::command]
pub async fn library_add(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    drops: State<'_, Dropped>,
    dropped: Option<bool>,
) -> Result<Option<Added>, String> {
    let catalog = shelf.catalog(&window)?;
    let here = dropped.unwrap_or(false).then(|| drops.take());
    worker(move || {
        let paths = match here {
            Some(paths) => paths,
            None => FileDialog::new()
                .set_parent(&window)
                .set_title("Add to your library")
                .add_filter("Video and sound", &["mp4", "m4a", "mp3", "wav", "flac"])
                .pick_files()
                .unwrap_or_default(),
        };
        if paths.is_empty() {
            return Ok(None);
        }
        let mut added = Added {
            entries: Vec::new(),
            skipped: 0,
        };
        let mut reason = None;
        for path in &paths {
            match add_file(&catalog, path) {
                Ok(entry) => added.entries.push(entry),
                Err(why) => {
                    added.skipped += 1;
                    reason.get_or_insert(why);
                }
            }
        }
        match reason {
            Some(why) if added.entries.is_empty() => Err(why),
            _ => Ok(Some(added)),
        }
    })
    .await
}

#[tauri::command]
pub async fn library_entries(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
) -> Result<Vec<Entry>, String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || catalog.list()).await
}

/// Tiltup can add a finished video while the library is open.
#[tauri::command]
pub fn watch_library(
    window: WebviewWindow,
    state: State<'_, Shared>,
    changed: tauri::ipc::Channel<()>,
) -> Result<(), String> {
    main_only(&window)?;
    lock(&state).library_changed = Some(changed);
    Ok(())
}

#[tauri::command]
pub async fn library_restart(window: WebviewWindow, shelf: State<'_, Shelf>) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || catalog.restart()).await
}

/// The trim screen closed. Let go of its file, so it can be moved or deleted.
#[tauri::command]
pub fn rest_source(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, Shelf>,
) -> Result<(), String> {
    main_only(&window)?;
    shelf.source.stop();
    let mut session = lock(&state);
    session.drop_part();
    if session.cancel.is_none() {
        session._library_pin = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn library_folders(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
) -> Result<Vec<library::Folder>, String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || catalog.folders()).await
}

#[tauri::command]
pub async fn library_organize(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    previous: Vec<library::Folder>,
    next: Vec<library::Folder>,
) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || catalog.organize(previous, next)).await
}

#[tauri::command]
pub async fn library_favorite(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    ids: Vec<String>,
    enabled: bool,
) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || catalog.favorite(&ids, enabled)).await
}

#[tauri::command]
pub async fn library_forget(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    ids: Vec<String>,
) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    {
        let mut current = shelf
            .assistant
            .lock()
            .map_err(|_| "Close and reopen the app.")?;
        if current
            .as_ref()
            .is_some_and(|offer| ids.contains(&offer.id))
        {
            current.take();
        }
    }
    worker(move || catalog.forget(&ids)).await
}

/// Undo the last removal.
#[tauri::command]
pub async fn library_restore(window: WebviewWindow, shelf: State<'_, Shelf>) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || catalog.restore()).await
}

/// Rename the file itself. The save panel holds the clip it just saved, so nobody can swap it.
/// Let go of it for the rename, then hold it again under its new name.
#[tauri::command]
pub async fn library_rename(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, Shelf>,
    id: String,
    name: String,
) -> Result<Entry, String> {
    let catalog = shelf.catalog(&window)?;
    let held = {
        let mut session = lock(&state);
        if session.cancel.is_some() || session.picking {
            return Err("Wait for the save to finish.".into());
        }
        let mine = matches!(&session.saved, Some(Ok(saved)) if saved.is(&id));
        mine.then(|| session.saved.take()).flatten().is_some()
    };
    shelf.player.stop();
    let known = id.clone();
    let done = worker(move || catalog.rename(&id, &name)).await;
    if held {
        let mut session = lock(&state);
        if let Some(last) = &mut session.last_export
            && done.as_ref().is_ok_and(|done| done.from == last.path)
            && let Ok(done) = &done
        {
            last.path = done.to.clone();
        }
        if session.saved.is_none()
            && let Some(last) = session.last_export.clone()
        {
            let again = library::pin(&last.path, &last.stamp)
                .and_then(|file| handoff::Saved::pin(&last.path, file))
                .map(|mut saved| {
                    saved.know_as(&known);
                    saved
                });
            session.saved = Some(again);
            session.exported = Some(last.path);
        }
    }
    done.map(|done| done.entry)
}

#[tauri::command]
pub async fn library_copy(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    ids: Vec<String>,
) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || {
        let held = ids
            .iter()
            .map(|id| crate::starter::open(&catalog, id))
            .collect::<Result<Vec<_>, _>>()?;
        let paths: Vec<_> = held.iter().map(|(_, path, _)| path.as_path()).collect();
        clipboard::copy_files(&paths)
    })
    .await
}

/// Open one clip for the viewer and return the token that plays it.
#[tauri::command]
pub async fn library_play(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<String, String> {
    let catalog = shelf.catalog(&window)?;
    shelf.player.stop();
    let (file, size, media) = worker(move || {
        let (entry, path, file) = crate::starter::open(&catalog, &id)?;
        let ending = path.extension().unwrap_or_default().to_ascii_lowercase();
        let media = match entry.kind {
            "video" => "video/mp4",
            "sound" if ending == "mp3" => "audio/mpeg",
            "sound" if ending == "wav" => "audio/wav",
            "sound" if ending == "flac" => "audio/flac",
            "sound" => "audio/mp4",
            _ => return Err("Choose a video or sound file to play.".into()),
        };
        Ok((file, entry.size_bytes, media))
    })
    .await?;
    shelf.player.start(file, size, media)
}

/// Release the file, so it can be moved, renamed or deleted again.
#[tauri::command]
pub fn library_stop(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    token: Option<String>,
) -> Result<(), String> {
    main_only(&window)?;
    match token {
        Some(token) => shelf.player.end(&token),
        None => shelf.player.stop(),
    }
    Ok(())
}

#[tauri::command]
pub async fn library_reveal(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || {
        let (_, path, _verified) = crate::starter::open(&catalog, &id)?;
        show_in_explorer(&path)
    })
    .await
}

fn editable(entry: &Entry) -> Result<(), String> {
    match entry.kind {
        "video" => {}
        "sound" => return Err("Tiltup edits video. Choose a video from your library.".into()),
        _ => return Err("Choose the original video to edit this GIF.".into()),
    }
    Ok(())
}

async fn transfer(
    window: WebviewWindow,
    state: State<'_, Shared>,
    catalog: Arc<Library>,
    id: String,
) -> Result<(), String> {
    let saved = worker(move || {
        let (entry, path, verified) = crate::starter::open(&catalog, &id)?;
        editable(&entry)?;
        let mut saved = handoff::Saved::pin(&path, verified)?;
        saved.know_as(&entry.id);
        Ok(saved)
    })
    .await?;
    handoff::from_library(window, state, saved)
}

#[tauri::command]
pub async fn library_edit(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    transfer(window, state, catalog, id).await
}

#[tauri::command]
pub async fn library_thumbnail(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<Response, String> {
    let catalog = shelf.catalog(&window)?;
    let gate = shelf.thumbnail.clone();
    worker(move || {
        // Keep media decoders serialized and off the UI thread. Never return an
        // entire source video to the renderer just to draw a poster.
        let _guard = gate.lock().map_err(|_| "Preview unavailable.")?;
        if let Some(image) = crate::starter::poster(&id) {
            return image.map(Response::new);
        }
        let (entry, path, mut pinned) = catalog.open(&id)?;
        if entry.kind == "sound" {
            return Err("Sound has no picture.".into());
        }
        if entry.kind == "gif" {
            if entry.size_bytes > engine::gif::MAX_BYTES {
                return Err("GIF preview too large.".into());
            }
            let mut bytes = Vec::new();
            pinned
                .by_ref()
                .take(entry.size_bytes)
                .read_to_end(&mut bytes)
                .map_err(|_| "Preview unavailable.")?;
            if !bytes.starts_with(b"GIF89a") || bytes.len() as u64 != entry.size_bytes {
                return Err("Preview unavailable.".into());
            }
            return Ok(Response::new(bytes));
        }
        engine::thumbnail(&path, (entry.duration_ms / 3).min(1000)).map(Response::new)
    })
    .await
}

#[tauri::command]
pub async fn assistant_offer(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<(), String> {
    let catalog = shelf.catalog(&window)?;
    let entry = worker(move || catalog.open(&id).map(|(entry, _, _)| entry)).await?;
    editable(&entry)?;
    let mut current = shelf
        .assistant
        .lock()
        .map_err(|_| "Assistant unavailable.")?;
    current.take();
    let token = connector::offer(&entry.id, entry.duration_ms, entry.width, entry.height)?;
    *current = Some(Offer {
        id: entry.id,
        token,
        started: Instant::now(),
    });
    Ok(())
}

#[tauri::command]
pub fn assistant_stop(window: WebviewWindow, shelf: State<'_, Shelf>) -> Result<(), String> {
    main_only(&window)?;
    shelf.end_offer();
    Ok(())
}

// Checking is deliberate. No background polling, unsolicited foreground
// windows or automatic imports. The desktop resolves and confirms once, then
// checks the file again before delivering the bytes to the private editor.
#[tauri::command]
pub async fn assistant_check(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, Shelf>,
) -> Result<String, String> {
    let catalog = shelf.catalog(&window)?;
    let (id, ticket) = {
        let mut current = shelf
            .assistant
            .lock()
            .map_err(|_| "Assistant unavailable.")?;
        let Some(offer) = current.as_ref() else {
            return Ok("expired".into());
        };
        if offer.started.elapsed() >= Duration::from_secs(600) {
            current.take();
            return Ok("expired".into());
        }
        let Some(request) = connector::take_request(&offer.token)? else {
            return Ok("waiting".into());
        };
        if request != offer.id {
            current.take();
            return Err("This request no longer matches your clip.".into());
        }
        // The mailbox is consumed. Keep the in-memory ticket until the
        // user answers so closing the library can still cancel this review.
        (request, offer.token.clone())
    };
    let library = catalog.clone();
    let owner = window.clone();
    let approved = worker(move || {
        let (entry, _, _verified) = library.open(&id)?;
        editable(&entry)?;
        let name: String = entry.filename.chars().filter(|c| !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')).collect();
        let ok = rfd::MessageDialog::new()
            .set_parent(&owner)
            .set_title("Open this clip in Tiltup?")
            .set_description(format!("A local app requested “{name}”. Open this file in your private Tiltup editor? The assistant won’t receive the file."))
            .set_buttons(rfd::MessageButtons::YesNo)
            .show() == rfd::MessageDialogResult::Yes;
        Ok(ok.then_some(id))
    }).await;
    if !finish_review(&shelf, &ticket, Instant::now)? {
        return Ok("expired".into());
    }
    let approved = approved?;
    let Some(id) = approved else {
        return Ok("declined".into());
    };
    transfer(window, state, catalog, id).await?;
    Ok("opened".into())
}

fn finish_review(
    shelf: &Shelf,
    ticket: &str,
    now: impl FnOnce() -> Instant,
) -> Result<bool, String> {
    let mut current = shelf
        .assistant
        .lock()
        .map_err(|_| "Assistant unavailable.")?;
    let Some(offer) = current.as_ref().filter(|offer| offer.token == ticket) else {
        return Ok(false);
    };
    let valid = now().duration_since(offer.started) < Duration::from_secs(600);
    current.take();
    Ok(valid)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_open_review_expires_and_cannot_consume_a_later_offer() {
        let shelf = Shelf::default();
        // Backdating an Instant can underflow on a freshly booted Windows runner.
        let started = Instant::now();
        let publish = |token: &str| {
            *shelf.assistant.lock().unwrap() = Some(Offer {
                id: "one".into(),
                token: token.to_owned(),
                started,
            });
        };
        let finish = |ticket: &str, seconds| {
            finish_review(&shelf, ticket, || started + Duration::from_secs(seconds)).unwrap()
        };
        publish("old");
        assert!(!finish("old", 600));
        publish("cancelled");
        shelf.stop();
        assert!(!finish("cancelled", 0));
        publish("new");
        assert!(!finish("old", 0));
        assert!(finish("new", 599));
        assert!(!finish("new", 599));
    }
}

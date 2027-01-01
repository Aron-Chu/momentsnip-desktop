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
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State, WebviewWindow, ipc::Response};

#[derive(Clone)]
pub struct Export {
    path: PathBuf,
    info: Source,
    stamp: Stamp,
    site: Option<&'static str>,
}

impl Export {
    pub fn new(
        path: &Path,
        info: &Source,
        verified: &File,
        site: Option<&'static str>,
    ) -> Option<Self> {
        Some(Self {
            // The person can save through a folder that Windows redirects.
            path: path.canonicalize().ok()?,
            info: info.clone(),
            stamp: library::file_stamp(verified).ok()?,
            site,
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

/// The library's pictures made so far, the last one used at the end. Kept in memory only, so a
/// second visit doesn't start FFmpeg again for every clip.
#[derive(Default)]
struct Posters(Vec<(String, Vec<u8>)>);

impl Posters {
    const ROOM: usize = 32 * 1024 * 1024;

    fn get(&mut self, key: &str) -> Option<Vec<u8>> {
        let at = self.0.iter().position(|(k, _)| k == key)?;
        let one = self.0.remove(at);
        self.0.push(one);
        self.0.last().map(|(_, image)| image.clone())
    }

    fn keep(&mut self, key: String, image: &[u8]) {
        self.0.retain(|(k, _)| *k != key);
        self.0.push((key, image.to_vec()));
        while self.0.iter().map(|(_, i)| i.len()).sum::<usize>() > Self::ROOM {
            self.0.remove(0);
        }
    }
}

/// Where the list lies.
fn home() -> Result<PathBuf, String> {
    // Resolve the same Windows per-user application root as the local
    // companion. The protected library and public offers stay separate.
    Ok(std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|dir| engine::disk::local(dir))
        .ok_or("Local clip storage is unavailable.")?
        .join("com.momentsnip.trim")
        .join("library-v1"))
}

#[derive(Default)]
pub struct Shelf {
    library: OnceLock<Arc<Library>>,
    assistant: Mutex<Option<Offer>>,
    posters: Arc<Mutex<Posters>>,
    /// Keeps the picture makers one at a time. Pictures already made don't wait for it.
    drawing: Arc<Mutex<()>>,
    pub player: Player,
    /// Counts the clips asked for, so a slow one never replaces a newer one.
    asked: AtomicU64,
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
        let home = home()?;
        Ok(self
            .library
            .get_or_init(|| Arc::new(Library::new(home)))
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

/// A save joins as it was made. A picture, which has no length, has to fit the library as one added by
/// hand does.
pub fn add_save(catalog: &Library, path: &Path, info: &Source) -> Result<Entry, String> {
    if info.duration == 0 {
        engine::photo::inspect(path)?;
    }
    catalog.add(path, info.duration, info.width, info.height)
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
        let mut entry = add_save(&catalog, &export.path, &export.info)?;
        if let Some(site) = export.site {
            catalog.from_site(&entry.id, site);
        }
        entry.site = catalog.site(&entry.id);
        Ok(entry)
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
    skipped: Vec<Skipped>,
}

#[derive(Serialize)]
pub struct Skipped {
    name: String,
    reason: String,
}

pub(crate) fn add_file(catalog: &Library, path: &Path) -> Result<Entry, String> {
    let info = inspect(path)?;
    catalog.add(path, info.duration_ms, info.width, info.height)
}

/// Read a file the library can hold, or say why it can't.
fn inspect(path: &Path) -> Result<engine::MediaInfo, String> {
    let named = |names: &[&str]| {
        path.extension()
            .is_some_and(|e| names.iter().any(|name| e.eq_ignore_ascii_case(name)))
    };
    let sound = named(&["m4a", "mp3", "wav", "flac"]);
    let picture = named(&["png", "jpg", "jpeg", "webp"]);
    if named(&["mkv", "avi"]) {
        return Err(
            "The library can’t hold MKV or AVI. Choose Open video, save it as an MP4, then add that."
                .into(),
        );
    }
    if named(&["heic", "heif", "avif"]) {
        return Err(engine::photo::HEIC.into());
    }
    if !sound && !picture && !named(&["mp4", "mov", "m4v", "webm", "gif"]) {
        return Err(
            "Choose a video as MP4, MOV, M4V or WebM, a picture as PNG, JPG, WebP or GIF, or a sound as M4A, MP3, WAV or FLAC.".into(),
        );
    }
    const LOCAL: &str = "Choose a file on this computer, up to 8 GB.";
    let path = &path.canonicalize().map_err(|_| LOCAL)?;
    let stamp = library::stamp(path).map_err(|_| LOCAL)?;
    let _pin = library::pin(path, &stamp)?;
    if sound {
        engine::inspect_sound(path)
    } else if named(&["gif"]) {
        engine::gif::inspect(path)
    } else if picture {
        engine::photo::inspect(path)
    } else {
        // Whatever the trim screen opens can be here. The viewer says when this
        // window can't play one, and Trim makes an MP4 that it can.
        engine::open(path).map_err(|why| {
            if named(&["webm"]) && why == engine::NO_LENGTH {
                "This recording has no length yet. Choose Open video, save it, then add that."
                    .into()
            } else {
                why
            }
        })
    }
}

/// Add every video, picture and sound file the user picks. One bad file doesn't stop the rest, and each
/// one that was left out comes back with its own reason.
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
                .add_filter(
                    "Video, pictures and sound",
                    &[
                        "mp4", "mov", "m4v", "webm", "gif", "png", "jpg", "jpeg", "webp", "m4a",
                        "mp3", "wav", "flac",
                    ],
                )
                .pick_files()
                .unwrap_or_default(),
        };
        if paths.is_empty() {
            return Ok(None);
        }
        let mut added = Added {
            entries: Vec::new(),
            skipped: Vec::new(),
        };
        for path in &paths {
            match add_file(&catalog, path) {
                Ok(entry) => added.entries.push(entry),
                Err(reason) => added.skipped.push(Skipped {
                    name: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    reason,
                }),
            }
        }
        Ok(Some(added))
    })
    .await
}

/// A clip from Chrome is open in the trim screen. Add it here too, without a
/// copy and without anyone waiting for it. `held` is the file Chrome's clip was
/// checked through, so nothing that took its place since is added instead.
pub fn keep_from_chrome(
    app: &AppHandle,
    path: &Path,
    media: &engine::MediaInfo,
    held: &File,
    site: Option<&'static str>,
) {
    let Ok(stamp) = library::file_stamp(held) else {
        return;
    };
    let (app, path, media) = (app.clone(), path.to_owned(), media.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let added = app.state::<Shelf>().index().and_then(|catalog| {
            let path = path.canonicalize().map_err(|e| e.to_string())?;
            let added = catalog.add_from_chrome(
                &path,
                &stamp,
                media.duration_ms,
                media.width,
                media.height,
            )?;
            if let (Some(entry), Some(site)) = (&added, site) {
                catalog.from_site(&entry.id, site);
            }
            Ok(added)
        });
        // It is open and safe on disk whatever happens here, so a full library
        // or a busy file isn't worth stopping anyone for.
        if matches!(added, Ok(Some(_)))
            && let Some(changed) = &lock(&app.state::<Shared>()).library_changed
        {
            let _ = changed.send(());
        }
    });
}

/// Chrome has saved a file. It joins the list as one opened from Chrome does, with no window open. True when it is new.
pub fn keep_saved(path: &Path, size: u64, site: Option<&'static str>) -> Result<bool, String> {
    add_saved(&Library::new(home()?), path, size, site)
}

fn add_saved(
    catalog: &Library,
    path: &Path,
    size: u64,
    site: Option<&'static str>,
) -> Result<bool, String> {
    const GONE: &str = "The file changed or moved.";
    if !catalog.keeps_chrome() {
        return Ok(false);
    }
    let path = path.canonicalize().map_err(|_| GONE)?;
    let stamp = library::stamp(&path).map_err(|_| GONE)?;
    if stamp.bytes != size {
        return Err(GONE.into());
    }
    let media = inspect(&path)?;
    let added =
        catalog.add_from_chrome(&path, &stamp, media.duration_ms, media.width, media.height)?;
    if let (Some(entry), Some(site)) = (&added, site) {
        catalog.from_site(&entry.id, site);
    }
    Ok(added.is_some())
}

/// Use a file as it is now, after it was edited where it is.
#[tauri::command]
pub async fn library_accept(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<Entry, String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || {
        let path = catalog.place(&id)?;
        let info = inspect(&path)?;
        catalog.accept(&id, &path, (info.duration_ms, info.width, info.height))
    })
    .await
}

/// Ask where a missing file went. The window only names the card.
#[tauri::command]
pub async fn library_find(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<Option<Entry>, String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || {
        let mut dialog = FileDialog::new()
            .set_parent(&window)
            .set_title("Find the missing file");
        let place = catalog.last_place(&id)?;
        if place.is_dir() {
            dialog = dialog.set_directory(place);
        }
        let Some(path) = dialog.pick_file() else {
            return Ok(None);
        };
        catalog.relink(&id, &path).map(Some)
    })
    .await
}

/// Whether clips opened from Chrome join the library. `keep` changes it.
#[tauri::command]
pub async fn library_chrome(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    keep: Option<bool>,
) -> Result<bool, String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || match keep {
        Some(keep) => catalog.keep_chrome(keep),
        None => Ok(catalog.keeps_chrome()),
    })
    .await
}

/// What this window may not play in one clip, by name. Empty when all of it plays.
#[derive(Default, Serialize)]
pub struct Fit {
    picture: Option<&'static str>,
    sound: Option<&'static str>,
}

#[tauri::command]
pub async fn library_fit(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<Fit, String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || {
        let (entry, path, _verified) = crate::starter::open(&catalog, &id)?;
        if entry.kind != "video" {
            return Ok(Fit::default());
        }
        let info = engine::open(&path)?;
        Ok(Fit {
            picture: (!info.shows).then_some(info.format.unwrap_or("this kind of")),
            sound: info.sound.filter(|_| !info.heard),
        })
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
    let turn = shelf.asked.fetch_add(1, Ordering::Relaxed) + 1;
    let (file, size, media) = worker(move || {
        let (entry, path, file) = crate::starter::open(&catalog, &id)?;
        let ending = path.extension().unwrap_or_default().to_ascii_lowercase();
        let media = match entry.kind {
            "video" => engine::media_type(&path),
            "sound" if ending == "mp3" => "audio/mpeg",
            "sound" if ending == "wav" => "audio/wav",
            "sound" if ending == "flac" => "audio/flac",
            "sound" => "audio/mp4",
            _ => return Err("Choose a video or sound file to play.".into()),
        };
        Ok((file, entry.size_bytes, media))
    })
    .await?;
    // A preview under the pointer can take longer than the clip opened after it.
    if shelf.asked.load(Ordering::Relaxed) != turn {
        return Err("Cancelled".into());
    }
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
        "sound" | "picture" => {
            return Err("Tiltup edits video. Choose a video from your library.".into());
        }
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
    let (posters, drawing) = (shelf.posters.clone(), shelf.drawing.clone());
    worker(move || {
        // Keep media decoders serialized and off the UI thread. Never return an
        // entire source video to the renderer just to draw a poster.
        let made = || posters.lock().map_err(|_| "Preview unavailable.");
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
        // The file was opened and checked just now, so a picture kept of it is still of it.
        let key = format!("{} {} {}", entry.id, entry.added_ms, entry.size_bytes);
        if let Some(image) = made()?.get(&key) {
            return Ok(Response::new(image));
        }
        let _one = drawing.lock().map_err(|_| "Preview unavailable.")?;
        if let Some(image) = made()?.get(&key) {
            return Ok(Response::new(image));
        }
        let image = if entry.kind == "picture" {
            engine::photo::poster(&path)?
        } else {
            engine::thumbnail(&path, (entry.duration_ms / 3).min(1000))?
        };
        made()?.keep(key, &image);
        Ok(Response::new(image))
    })
    .await
}

/// One picture as it is on disk, for the viewer. The wall only gets a small copy.
#[tauri::command]
pub async fn library_picture(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<Response, String> {
    let catalog = shelf.catalog(&window)?;
    worker(move || {
        const FAILED: &str = "Couldn’t open this picture. Show in folder opens it in another app.";
        let (entry, _, file) = catalog.open(&id)?;
        if entry.kind != "picture" || entry.size_bytes > engine::photo::MAX_BYTES {
            return Err(FAILED.into());
        }
        let mut bytes = Vec::new();
        file.take(entry.size_bytes)
            .read_to_end(&mut bytes)
            .map_err(|_| FAILED)?;
        if engine::photo::ending(&bytes).is_none() {
            return Err(FAILED.into());
        }
        Ok(Response::new(bytes))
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
    fn posters_are_kept_by_file_and_the_longest_unused_goes_first() {
        let mut posters = Posters::default();
        let third = vec![1; Posters::ROOM / 3];
        for key in ["a", "b", "c"] {
            posters.keep(key.into(), &third);
        }
        assert!(posters.get("a").is_some());
        posters.keep("d".into(), &third);
        assert!(posters.get("b").is_none());
        assert!(
            posters.get("a").is_some() && posters.get("c").is_some() && posters.get("d").is_some()
        );
        // The same file again takes the place of the old picture, never a second one.
        posters.keep("d".into(), &[7]);
        assert_eq!(posters.get("d"), Some(vec![7]));
        assert_eq!(posters.0.len(), 3);
    }

    #[test]
    fn what_chrome_saved_joins_once_and_only_while_that_is_wanted() {
        // Two pictures of 8 by 6 that differ in their grey.
        const ONE: &[u8] = &[
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 8, 0, 0, 0, 6,
            8, 2, 0, 0, 0, 113, 103, 72, 172, 0, 0, 0, 15, 73, 68, 65, 84, 120, 218, 99, 224, 194,
            1, 24, 6, 82, 2, 0, 166, 133, 5, 161, 23, 114, 222, 98, 0, 0, 0, 0, 73, 69, 78, 68,
            174, 66, 96, 130,
        ];
        const TWO: &[u8] = &[
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 8, 0, 0, 0, 6,
            8, 2, 0, 0, 0, 113, 103, 72, 172, 0, 0, 0, 15, 73, 68, 65, 84, 120, 218, 99, 56, 129,
            3, 48, 12, 164, 4, 0, 247, 246, 112, 129, 51, 163, 241, 155, 0, 0, 0, 0, 73, 69, 78,
            68, 174, 66, 96, 130,
        ];
        struct Gone(PathBuf);
        impl Drop for Gone {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let dir = std::env::temp_dir().join(format!("momentsnip-saved-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let _gone = Gone(dir.clone());
        let (file, other) = (dir.join("a.png"), dir.join("b.png"));
        std::fs::write(&file, ONE).unwrap();
        std::fs::write(&other, TWO).unwrap();
        let size = |path: &Path| path.metadata().unwrap().len();
        let lib = Library::new(dir.join("library-v1"));
        let add = |path: &Path, size| add_saved(&lib, path, size, Some("X"));
        // Another file than the one Chrome spoke of, or none.
        assert!(add(&file, size(&file) + 1).is_err());
        assert!(add(&dir.join("gone.png"), 1).is_err());
        assert_eq!(add(&file, size(&file)), Ok(true));
        assert_eq!(add(&file, size(&file)), Ok(false));
        let list = lib.list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(lib.sites().len(), 1);
        // Taken off the list, it stays off.
        lib.forget(&[list[0].id.clone()]).unwrap();
        assert_eq!(add(&file, size(&file)), Ok(false));
        // Switched off in settings.
        lib.keep_chrome(false).unwrap();
        assert_eq!(add(&other, size(&other)), Ok(false));
        assert!(lib.list().unwrap().is_empty());
    }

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

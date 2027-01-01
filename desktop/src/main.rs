#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod clipboard;
mod connector;
mod convert;
mod dropped;
mod engine;
mod finished;
mod handoff;
#[cfg(windows)]
mod instance;
mod library;
mod local_edit;
mod outside;
mod phone;
mod playback;
mod sample_pack;
mod shelf;
mod starter;

/// What the trimmer opens, from the file dialog or a drop.
const VIDEOS: &[&str] = &["mp4", "mov", "m4v", "mkv", "avi", "webm"];

/// How big a window's inside may be so its frame stays on the usable part of the screen.
fn fitted(area: (u32, u32), outer: (u32, u32), inner: (u32, u32)) -> (u32, u32) {
    let side = |area: u32, outer: u32, inner: u32| {
        inner.min(area.saturating_sub(outer.saturating_sub(inner)))
    };
    (
        side(area.0, outer.0, inner.0),
        side(area.1, outer.1, inner.1),
    )
}

/// A small laptop with large text has less room than a window asks for. Without this
/// its bottom row starts under the taskbar.
fn fit(window: &WebviewWindow) {
    let (Ok(Some(screen)), Ok(outer), Ok(inner)) = (
        window.current_monitor(),
        window.outer_size(),
        window.inner_size(),
    ) else {
        return;
    };
    let area = screen.work_area();
    let size = fitted(
        (area.size.width, area.size.height),
        (outer.width, outer.height),
        (inner.width, inner.height),
    );
    if size == (inner.width, inner.height) {
        return;
    }
    let _ = window.set_size(tauri::PhysicalSize::new(size.0, size.1));
    let frame = (
        size.0 + outer.width.saturating_sub(inner.width),
        size.1 + outer.height.saturating_sub(inner.height),
    );
    let middle = |from: i32, room: u32, used: u32| from + (room.saturating_sub(used) / 2) as i32;
    let _ = window.set_position(tauri::PhysicalPosition::new(
        middle(area.position.x, area.size.width, frame.0),
        middle(area.position.y, area.size.height, frame.1),
    ));
}

#[cfg(windows)]
fn blend_caption(window: &WebviewWindow) {
    use windows_sys::Win32::{
        Graphics::Dwm::{DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DwmSetWindowAttribute},
        UI::{
            Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
            WindowsAndMessaging::{SPI_GETHIGHCONTRAST, SystemParametersInfoW},
        },
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let mut contrast = HIGHCONTRASTW {
        cbSize: size_of::<HIGHCONTRASTW>() as u32,
        ..Default::default()
    };
    // SAFETY: Both APIs use synchronous, sized buffers and the live window handle.
    unsafe {
        if SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            contrast.cbSize,
            (&raw mut contrast).cast(),
            0,
        ) == 0
        {
            return;
        }
        // COLORREF uses BGR. Restore OS defaults when contrast themes are enabled.
        let (ground, text): (u32, u32) = if contrast.dwFlags & HCF_HIGHCONTRASTON != 0 {
            (u32::MAX, u32::MAX)
        } else if window.label() == "tiltup" {
            (0x0a0909, 0xf6f4f4) // --qe-ground
        } else {
            (0x211c24, 0xf4f9fa) // --ms-ground, --ms-text
        };
        for (attr, color) in [(DWMWA_CAPTION_COLOR, ground), (DWMWA_TEXT_COLOR, text)] {
            // Older systems keep their native frame if caption styling is unavailable.
            if DwmSetWindowAttribute(hwnd.0, attr as u32, (&raw const color).cast(), 4) < 0 {
                break;
            }
        }
    }
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Only the trimmer controls exports.".into())
    }
}

use engine::{MediaInfo, Mode, online::fetch};
use rfd::FileDialog;
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{
    Manager, RunEvent, State, WebviewWindow, WindowEvent,
    ipc::{Channel, Response},
};

#[derive(Default)]
struct Session {
    // Only native code names a path. WebView IPC takes no paths or commands.
    input: Option<PathBuf>,
    // Normalized recordings live in a temporary directory. Neither picker
    // may suggest publishing a finished file beside the temporary copy.
    original: Option<PathBuf>,
    _library_pin: Option<std::fs::File>,
    // The saved clip and each containing directory remain pinned through Resume.
    chrome_pins: Vec<std::fs::File>,
    recording: Option<engine::scratch::Staging>,
    media: MediaInfo,
    // The light copy of the part now playing, and a way to stop making the next.
    part: Option<engine::scratch::Staging>,
    part_stop: Option<Arc<AtomicBool>>,
    saved: Option<Result<handoff::Saved, String>>,
    transfer: Option<handoff::Transfer>,
    // Keeps the video Tiltup is reading from being changed under it.
    editing: Option<std::fs::File>,
    editor_opening: bool,
    finished: finished::Finished,
    library_changed: Option<Channel<()>>,
    editor_closed: Option<Channel<()>>,
    exported: Option<PathBuf>,
    last_export: Option<shelf::Export>,
    // The last part cut from the open video, so the next one can go beside it.
    last_part: Option<PathBuf>,
    // The site the open video came from, when that is known.
    site: Option<&'static str>,
    cancel: Option<Arc<AtomicBool>>,
    // Asks in the window before closing stops a save.
    closing: Option<Channel<()>>,
    // The trim screen holds a cut nobody saved, so closing asks first.
    unsaved_cut: bool,
    // Reading a link saves nothing, so a newer one simply replaces it.
    look: Option<Arc<AtomicBool>>,
    // The last link that was read, and its title for the save window.
    found: Option<(String, String)>,
    picking: bool,
    pending: Option<bridge::Request>,
    waiting_clip: Option<(u64, bridge::SavedClip)>,
    /// The clip from Chrome that is open now, to know it again when Chrome sends it once more.
    from_chrome: Option<bridge::SavedClip>,
    /// Stops reading the small picture for a question that has gone.
    picture: Option<Arc<AtomicBool>>,
    receiver: Option<Channel<(u64, bridge::Review)>>,
    response: Option<(u64, std::sync::mpsc::Sender<bridge::Answer>)>,
    /// The clip the person is choosing about. Chrome no longer waits for it.
    held: Option<u64>,
    /// What came of the last clips from Chrome, by request and the ticket Chrome gave it.
    /// `Busy` is one that hasn't been decided yet.
    fates: std::collections::VecDeque<(u64, String, bridge::Answer)>,
}

impl Session {
    /// The title of this link, if it was read last.
    fn title_of(&self, url: &str) -> String {
        self.found
            .as_ref()
            .filter(|(found, _)| found == url)
            .map(|(_, title)| title.clone())
            .unwrap_or_default()
    }
    fn review(&mut self, id: u64, request: bridge::Request) -> bridge::Review {
        match request {
            bridge::Request::Link(link) => bridge::Review::Link(link),
            bridge::Request::Saved(clip) => {
                // The latest clip is the one that waits.
                self.unanswered();
                self.drop_picture();
                if let Some(ticket) = clip.ticket() {
                    self.fates
                        .push_back((id, ticket.to_owned(), bridge::Answer::Busy));
                    if self.fates.len() > 64 {
                        self.fates.pop_front();
                    }
                }
                let review = bridge::Review::Saved {
                    version: 2,
                    name: clip.name(),
                    same: self
                        .from_chrome
                        .as_ref()
                        .is_some_and(|open| open.same_file(&clip)),
                };
                self.waiting_clip = Some((id, clip));
                review
            }
        }
    }

    /// What came of the clip with this ticket. `No` covers one this window never saw.
    fn fate(&self, ticket: &str) -> bridge::Answer {
        if let Some(bridge::Request::Saved(clip)) = &self.pending
            && clip.ticket() == Some(ticket)
        {
            return bridge::Answer::Busy;
        }
        self.fates
            .iter()
            .rfind(|(_, known, _)| known == ticket)
            .map_or(bridge::Answer::No, |(.., answer)| *answer)
    }

    /// An outcome is final. An opened clip never becomes one to send again.
    fn settle(&mut self, id: u64, outcome: bridge::Answer) {
        use bridge::Answer::{Busy, Waiting};
        for (_, _, answer) in self
            .fates
            .iter_mut()
            .filter(|(known, _, answer)| *known == id && matches!(answer, Busy | Waiting))
        {
            *answer = outcome;
        }
    }

    /// Nobody will answer about these any more.
    fn unanswered(&mut self) {
        use bridge::Answer::{Busy, No, Waiting};
        for (.., answer) in &mut self.fates {
            if matches!(answer, Busy | Waiting) {
                *answer = No;
            }
        }
    }

    fn take_clip(&mut self, id: u64) -> Result<bridge::SavedClip, String> {
        self.drop_picture();
        self.waiting_clip
            .take_if(|(pending, _)| *pending == id)
            .map(|(_, clip)| clip)
            .ok_or_else(|| "That clip is no longer waiting. Send it again from Chrome.".into())
    }

    fn drop_picture(&mut self) {
        if let Some(stop) = self.picture.take() {
            stop.store(true, Ordering::Release);
        }
    }

    /// The window answers once while Chrome waits. A second no, about a clip that
    /// was held, means the person kept what they had open.
    fn answered(&mut self, id: u64, accepted: bool, why: Option<&str>) {
        let answer = match (accepted, why) {
            (true, _) => bridge::Answer::Opened,
            (_, Some("waiting")) => bridge::Answer::Waiting,
            (_, Some("busy")) => bridge::Answer::Busy,
            _ => bridge::Answer::No,
        };
        if let Some((_, result)) = self.response.take_if(|(ticket, _)| *ticket == id) {
            if answer == bridge::Answer::Waiting {
                self.held = Some(id);
            }
            // Busy here is a refusal, so the clip is one to send again.
            self.settle(
                id,
                if answer == bridge::Answer::Busy {
                    bridge::Answer::No
                } else {
                    answer
                },
            );
            let _ = result.send(answer);
        } else if !accepted && self.held.take_if(|held| *held == id).is_some() {
            self.settle(id, bridge::Answer::Kept);
            self.drop_picture();
            self.waiting_clip.take_if(|(ticket, _)| *ticket == id);
        }
    }

    /// A new save replaces the last one, but only after a name is chosen.
    /// Closing the save window leaves the last receipt working.
    fn forget_receipt(&mut self) {
        self.saved = None;
        self.last_export = None;
        self.exported = None;
    }

    fn drop_part(&mut self) {
        self.part = None;
        if let Some(stop) = self.part_stop.take() {
            stop.store(true, Ordering::Release);
        }
    }
}

type Shared = Arc<Mutex<Session>>;
fn lock(session: &Shared) -> std::sync::MutexGuard<'_, Session> {
    session.lock().unwrap_or_else(|p| p.into_inner())
}

#[derive(Clone, Serialize)]
struct Source {
    name: String,
    /// File size, for the saved card.
    bytes: Option<u64>,
    duration: u64,
    width: u32,
    height: u32,
    audio: bool,
    mp3_audio: bool,
    plays: bool,
    copies: bool,
    hdr: bool,
    format: Option<&'static str>,
    /// The name to show for the sound.
    sound: Option<&'static str>,
}

impl Source {
    fn new(path: &std::path::Path, info: MediaInfo) -> Self {
        Self {
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            bytes: std::fs::metadata(path).ok().map(|meta| meta.len()),
            duration: info.duration_ms,
            width: info.width,
            height: info.height,
            audio: info.has_audio,
            mp3_audio: info.mp3_audio,
            plays: info.plays,
            copies: info.copies,
            hdr: info.hdr,
            format: info.format,
            sound: info.sound,
        }
    }
}

async fn worker<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| "Something went wrong while working on the video. Try again.".to_string())?
}

#[tauri::command]
async fn choose(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, shelf::Shelf>,
    chrome_id: Option<u64>,
    selection_end: Option<u64>,
    library_id: Option<String>,
    dropped: Option<bool>,
    chosen: Channel<()>,
) -> Result<Option<Source>, String> {
    main_only(&window)?;
    let here = dropped
        .unwrap_or(false)
        .then(|| window.state::<dropped::Dropped>().take());
    let remembered = library_id
        .map(|id| shelf.catalog(&window).map(|catalog| (catalog, id)))
        .transpose()?;
    let cancel = Arc::new(AtomicBool::new(false));
    let chrome = {
        let mut session = lock(&state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        let clip = chrome_id.map(|id| session.take_clip(id)).transpose()?;
        session.picking = true;
        session.cancel = Some(cancel.clone());
        clip
    };
    let from_chrome = chrome.clone();
    let app = window.app_handle().clone();
    let picked = worker(move || {
        let mut pins = Vec::new();
        let mut site = None;
        let (path, pin) = if let Some(clip) = chrome {
            site = clip.site();
            let (path, held) = clip.open(&cancel)?;
            pins = held;
            (path, None)
        } else if let Some((catalog, id)) = remembered {
            let (entry, path, pin) = catalog.open(&id)?;
            if entry.kind != "video" {
                return Err("Only a video can be trimmed. Choose one from your library.".into());
            }
            site = catalog.site(&id);
            (path, Some(pin))
        } else if let Some(paths) = here {
            let Some(path) = paths.into_iter().next() else {
                return Ok(None);
            };
            // The file dialog lists only these. A dropped file can be anything.
            if !VIDEOS.iter().any(|kind| path.extension().is_some_and(|e| e.eq_ignore_ascii_case(kind))) {
                return Err("Momentsnip can trim MP4, MOV, M4V, MKV, AVI and WebM videos.".into());
            }
            (path, None)
        } else {
            let Some(path) = FileDialog::new()
                .set_parent(&window)
                .set_title("Open a video")
                .add_filter("Videos (MP4, MOV, M4V, MKV, AVI, WebM)", VIDEOS)
                .pick_file()
            else {
                return Ok(None);
            };
            // Windows checks FFmpeg the first time it runs, which takes seconds. Say what's going on.
            let _ = chosen.send(());
            (path, None)
        };
        let (input, recording) = engine::prepare_input(&path, &cancel)?;
        let media = engine::open(&input)?;
        if selection_end.is_some_and(|end| end > media.duration_ms) {
            return Err("That file is shorter than your selection. Open the same video, or change the end time.".into());
        }
        if cancel.load(Ordering::Relaxed) { return Err("Cancelled".into()); }
        Ok(Some((Source::new(&path, media.clone()), media, input, recording, path, pin, pins, site)))
    })
    .await;
    let mut session = lock(&state);
    session.picking = false;
    session.cancel = None;
    if let Some(id) = chrome_id.filter(|id| *id != 0)
        && !session
            .response
            .as_ref()
            .is_some_and(|(ticket, _)| *ticket == id)
        && session.held.take_if(|held| *held == id).is_none()
    {
        session.settle(id, bridge::Answer::No);
        return Err("Chrome stopped waiting. Send the clip again.".into());
    }
    if let Some(id) = chrome_id {
        session.settle(
            id,
            if matches!(picked, Ok(Some(_))) {
                bridge::Answer::Opened
            } else {
                bridge::Answer::No
            },
        );
    }
    Ok(picked?.map(
        |(info, media, path, recording, original, pin, pins, site)| {
            // A recording has no length until it is saved, so the library can't hold it.
            if recording.is_none()
                && let Some(held) = pins.last()
            {
                shelf::keep_from_chrome(&app, &original, &media, held, site);
            }
            session.drop_part();
            session.input = Some(path);
            session.media = media;
            session.original = Some(original);
            session._library_pin = pin;
            session.chrome_pins = pins;
            session.from_chrome = from_chrome;
            session.recording = recording;
            session.exported = None;
            session.last_export = None;
            session.last_part = None;
            session.site = site;
            session.saved = None;
            info
        },
    ))
}

#[tauri::command]
async fn copy_lead(
    window: WebviewWindow,
    at: u64,
    state: State<'_, Shared>,
) -> Result<u64, String> {
    main_only(&window)?;
    let path = lock(&state).input.clone().ok_or("Open a video first.")?;
    worker(move || engine::copy_lead(&path, at)).await
}

#[tauri::command]
async fn preview(
    window: WebviewWindow,
    at: u64,
    state: State<'_, Shared>,
) -> Result<Response, String> {
    main_only(&window)?;
    let (path, hdr) = {
        let session = lock(&state);
        let path = session.input.clone().ok_or("Open a video first.")?;
        (path, session.media.hdr)
    };
    worker(move || engine::preview(&path, at, hdr).map(Response::new)).await
}

#[tauri::command]
async fn save_clip(
    window: WebviewWindow,
    state: State<'_, Shared>,
    start: u64,
    end: u64,
    precise: bool,
    compact: Option<bool>,
    finish: Option<engine::Finish>,
    beside: Option<bool>,
    updates: Channel<f32>,
) -> Result<Option<Source>, String> {
    main_only(&window)?;
    let finish = finish.unwrap_or_default();
    let cancel = Arc::new(AtomicBool::new(false));
    let (input, original, last) = {
        let mut session = lock(&state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        let input = session.input.clone().ok_or("Open a video first.")?;
        let original = session.original.clone().ok_or("Open a video first.")?;
        session.cancel = Some(cancel.clone());
        let last = beside.unwrap_or(false).then(|| session.last_part.clone());
        (input, original, last.flatten())
    };
    let shared = state.inner().clone();
    let result = worker(move || {
        let compact = compact.unwrap_or(false);
        let suffix = if compact { "compact" } else { "clip" };
        let ending = finish.ending();
        let next = last.and_then(|last| next_part(&last, ending));
        let folder = original.parent().ok_or("Choose a different folder.")?;
        let stem = original.file_stem().unwrap_or_default().to_string_lossy();
        let name = free_name(folder, &format!("{stem}-{suffix}"), ending);
        let filter = if ending == "webm" {
            "WebM video"
        } else {
            "MP4 video"
        };
        let Some(mut output) = next.or_else(|| {
            FileDialog::new()
                .set_parent(&window)
                .set_title("Save clip as")
                .add_filter(filter, &[ending])
                .set_file_name(name)
                .set_directory(folder)
                .save_file()
        }) else {
            return Ok(None);
        };
        if output.extension().is_none() {
            output.set_extension(ending);
        }
        lock(&shared).forget_receipt();
        let mode = if compact {
            Mode::Compact
        } else if precise {
            Mode::Precise
        } else {
            Mode::FastCopy
        };
        let _ = updates.send(0.);
        let (info, verified) = engine::export_as(
            &input,
            &output,
            start,
            end,
            mode,
            finish,
            &cancel,
            |fraction| {
                let _ = updates.send(fraction);
            },
        )?;
        Ok(Some((Source::new(&output, info), output, verified)))
    })
    .await;
    let mut session = lock(&state);
    session.cancel = None;
    Ok(result?.map(|(info, path, verified)| {
        session.last_export = shelf::Export::new(&path, &info, &verified, session.site);
        session.last_part = Some(path.clone());
        // Tiltup opens the MP4s made here, and nothing else.
        session.saved = (finish.ending() == "mp4").then(|| handoff::Saved::pin(&path, verified));
        session.exported = Some(path);
        info
    }))
}

/// The first name nothing in the folder has: "goal-clip.mp4", then "goal-clip 2.mp4".
pub(crate) fn free_name(folder: &std::path::Path, stem: &str, ending: &str) -> String {
    let plain = format!("{stem}.{ending}");
    std::iter::once(plain.clone())
        .chain((2..100).map(|n| format!("{stem} {n}.{ending}")))
        .find(|name| !folder.join(name).exists())
        .unwrap_or(plain)
}

/// Where the next part goes: the folder of the last one, under its name and the next number
/// nothing there has. No folder, or no number left, means asking again. The file is still only
/// ever made new: a name taken in the meantime stops the save.
pub(crate) fn next_part(last: &std::path::Path, ending: &str) -> Option<PathBuf> {
    let folder = last.parent().filter(|folder| folder.is_dir())?;
    let stem = last.file_stem()?.to_str()?;
    // "goal 2" is followed by "goal 3", and so is a "goal 2" somebody typed.
    let (name, number) = stem
        .rsplit_once(' ')
        .and_then(|(name, n)| {
            Some((
                name,
                n.parse::<u16>().ok().filter(|n| (1..1000).contains(n))?,
            ))
        })
        .filter(|(name, _)| !name.trim().is_empty())
        .unwrap_or((stem, 1));
    (number + 1..=9999)
        .map(|n| folder.join(format!("{name} {n}.{ending}")))
        .find(|path| path.symlink_metadata().is_err())
}

/// A link has no folder of its own, so its file starts beside the last one saved.
fn beside_last(state: &Shared, dialog: FileDialog, stem: &str, ending: &str) -> FileDialog {
    let last = lock(state).exported.clone();
    match last.as_deref().and_then(|path| path.parent()) {
        Some(folder) if folder.is_dir() => dialog
            .set_directory(folder)
            .set_file_name(free_name(folder, stem, ending)),
        _ => dialog.set_file_name(format!("{stem}.{ending}")),
    }
}

/// Why a link failed, and which button can help. See `online::next_step`.
#[derive(Serialize)]
struct Refused {
    message: String,
    next: &'static str,
}
impl From<String> for Refused {
    fn from(message: String) -> Self {
        let next = engine::online::next_step(&message);
        Refused { message, next }
    }
}
impl From<&str> for Refused {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

#[tauri::command]
async fn save_online(
    window: WebviewWindow,
    state: State<'_, Shared>,
    link: String,
    start: u64,
    end: u64,
    compact: Option<bool>,
    updates: Channel<String>,
) -> Result<Option<Source>, Refused> {
    main_only(&window)?;
    let video = engine::online::parse(&link)?;
    let site = library::site_of(&video.url);
    engine::online::range(start, end)?;
    let cancel = Arc::new(AtomicBool::new(false));
    let title = {
        let mut session = lock(&state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        session.cancel = Some(cancel.clone());
        session.title_of(&video.url)
    };
    let shared = state.inner().clone();
    let result = worker(move || {
        engine::online::tools_ready()?;
        if cancel.load(Ordering::Acquire) {
            return Ok(None);
        }
        let _ = updates.send("choose".into());
        let name = fetch::file_name(&title, &video.name);
        let stem = format!("{name} {}-{}", clock(start), clock(end));
        let dialog = FileDialog::new()
            .set_parent(&window)
            .set_title("Save clip as")
            .add_filter("MP4 video", &["mp4"]);
        let Some(mut output) = beside_last(&shared, dialog, &stem, "mp4").save_file() else {
            return Ok(None);
        };
        if output.extension().is_none() {
            output.set_extension("mp4");
        }
        if cancel.load(Ordering::Acquire) {
            return Ok(None);
        }
        lock(&shared).forget_receipt();
        let _ = updates.send("saving".into());
        let (info, verified) = engine::online::save(
            &link,
            &output,
            start,
            end,
            compact.unwrap_or(false),
            &cancel,
        )?;
        Ok(Some((Source::new(&output, info), output, verified)))
    })
    .await;
    let mut session = lock(&state);
    session.cancel = None;
    Ok(result?.map(|(info, path, verified)| {
        session.last_export = shelf::Export::new(&path, &info, &verified, site);
        session.saved = Some(handoff::Saved::pin(&path, verified));
        session.exported = Some(path);
        info
    }))
}

/// The link the person just copied, read only when they choose Paste.
#[tauri::command]
fn copied_link(window: WebviewWindow) -> Result<Option<String>, String> {
    main_only(&window)?;
    clipboard::copied_link()
}

/// Read a link’s title, length and sizes. Nothing is saved.
#[tauri::command]
async fn look_up(
    window: WebviewWindow,
    state: State<'_, Shared>,
    link: String,
) -> Result<fetch::Found, Refused> {
    main_only(&window)?;
    let video = engine::online::parse(&link)?;
    let url = video.url.clone();
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut session = lock(&state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        if let Some(old) = session.look.replace(stop.clone()) {
            old.store(true, Ordering::Release);
        }
    }
    let flag = stop.clone();
    let result = worker(move || {
        engine::online::tools_ready()?;
        fetch::look(&video, &flag)
    })
    .await;
    let mut session = lock(&state);
    if session
        .look
        .take_if(|now| Arc::ptr_eq(now, &stop))
        .is_some()
    {
        session.found = result.as_ref().ok().map(|found| (url, found.title.clone()));
    }
    Ok(result?)
}

#[tauri::command]
fn look_stop(window: WebviewWindow, state: State<'_, Shared>) -> Result<(), String> {
    main_only(&window)?;
    if let Some(flag) = lock(&state).look.take() {
        flag.store(true, Ordering::Release);
    }
    Ok(())
}

/// Save a whole public video, or only its sound, where the person chooses.
#[tauri::command]
async fn download(
    window: WebviewWindow,
    state: State<'_, Shared>,
    link: String,
    want: fetch::Want,
    updates: Channel<fetch::Step>,
) -> Result<Option<Source>, Refused> {
    main_only(&window)?;
    let video = engine::online::parse(&link)?;
    let site = library::site_of(&video.url);
    let cancel = Arc::new(AtomicBool::new(false));
    let title = {
        let mut session = lock(&state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        if let Some(look) = session.look.take() {
            look.store(true, Ordering::Release);
        }
        session.cancel = Some(cancel.clone());
        session.title_of(&video.url)
    };
    let shared = state.inner().clone();
    let result = worker(move || {
        engine::online::tools_ready()?;
        if cancel.load(Ordering::Acquire) {
            return Ok(None);
        }
        let _ = updates.send(fetch::Step::Choose);
        let kind = want.extension();
        let mut name = fetch::file_name(&title, &video.name);
        if want == fetch::Want::Small {
            name += " smaller";
        }
        let dialog = FileDialog::new()
            .set_parent(&window)
            .set_title(if want.is_sound() {
                "Save sound as"
            } else {
                "Save video as"
            })
            .add_filter(
                match want {
                    fetch::Want::Sound => "M4A sound",
                    fetch::Want::Mp3 => "MP3 sound",
                    _ => "MP4 video",
                },
                &[kind],
            );
        let Some(mut output) = beside_last(&shared, dialog, &name, kind).save_file() else {
            return Ok(None);
        };
        // A title can hold a full stop, so never replace what follows it.
        if !output
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case(kind))
        {
            output.as_mut_os_string().push(format!(".{kind}"));
            if output.exists() {
                return Err("A file with that name already exists. Choose another name.".into());
            }
        }
        if cancel.load(Ordering::Acquire) {
            return Ok(None);
        }
        lock(&shared).forget_receipt();
        let (info, verified) = fetch::fetch(&video, want, &output, &cancel, |step| {
            let _ = updates.send(step);
        })?;
        Ok(Some((Source::new(&output, info), output, verified)))
    })
    .await;
    let mut session = lock(&state);
    session.cancel = None;
    Ok(result?.map(|(info, path, verified)| {
        session.last_export = shelf::Export::new(&path, &info, &verified, site);
        // Tiltup edits video. Sound is never offered to it.
        session.saved = (!want.is_sound()).then(|| handoff::Saved::pin(&path, verified));
        session.exported = Some(path);
        info
    }))
}

#[tauri::command]
fn cancel(window: WebviewWindow, state: State<'_, Shared>) {
    if main_only(&window).is_err() {
        return;
    }
    if let Some(flag) = &lock(&state).cancel {
        flag.store(true, Ordering::Release);
    }
}

#[tauri::command]
fn reveal(window: WebviewWindow, state: State<'_, Shared>) -> Result<(), String> {
    main_only(&window)?;
    let path = lock(&state).exported.clone().ok_or("Save a clip first.")?;
    if !path.is_file() {
        return Err("The saved clip has been moved or deleted.".into());
    }
    show_in_explorer(&path)
}

/// Open the clip's folder with the file selected.
pub(crate) fn show_in_explorer(path: &std::path::Path) -> Result<(), String> {
    const ERROR: &str = "Couldn’t open the clip’s folder.";
    let name = outside::quoted(path).ok_or(ERROR)?;
    outside::explorer(&format!("/select,{name}")).map_err(|_| ERROR.into())
}

/// A readable time for default file names: 95000 -> "1m35s", 95500 -> "1m35.5s".
fn clock(ms: u64) -> String {
    let (h, m, s) = (ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60);
    let mut text = String::new();
    if h > 0 {
        text += &format!("{h}h");
    }
    if h > 0 || m > 0 {
        text += &format!("{m}m");
    }
    text += &s.to_string();
    if !ms.is_multiple_of(1000) {
        text += format!(".{:03}", ms % 1000).trim_end_matches('0');
    }
    text + "s"
}

#[derive(Serialize)]
struct Setup {
    ffmpeg: bool,
    /// What is wrong with the FFmpeg on this computer.
    ffmpeg_found: Option<String>,
    link_helper: bool,
    /// "missing", "unchecked", "silent", "old" or "ok".
    ytdlp: &'static str,
    ytdlp_version: Option<String>,
    node: &'static str,
    node_major: Option<u32>,
    version: &'static str,
    /// What Set up would get, and how much each one is to download.
    wanted: Vec<(&'static str, u64)>,
}

/// Read-only setup check for the first-run cards. Asks FFmpeg and Node.js for their
/// versions. `probe` (Check again) also asks yt-dlp, which can take seconds.
#[tauri::command]
async fn setup_status(window: WebviewWindow, probe: Option<bool>) -> Result<Setup, String> {
    main_only(&window)?;
    worker(move || {
        if probe == Some(true) {
            engine::ffmpeg::ask_again();
        }
        let ffmpeg = engine::ffmpeg::find();
        let (node, node_major) = match engine::online::node_path() {
            None => ("missing", None),
            Some(path) => {
                let major = engine::online::node_major(&path);
                let ready = major.is_some_and(|major| major >= 22);
                (if ready { "ok" } else { "old" }, major)
            }
        };
        use engine::online::Helper;
        let (ytdlp, ytdlp_version) = match engine::online::helper(probe == Some(true)) {
            Ok(Helper::Ready(_)) => ("ok", None),
            // Saving asks for the version first and reports a problem there.
            Ok(Helper::Unchecked) => ("unchecked", None),
            Ok(Helper::Old((y, m, d))) => ("old", Some(format!("{y}.{m:02}.{d:02}"))),
            Ok(Helper::Silent) => ("silent", None),
            Ok(Helper::Missing) | Err(_) => ("missing", None),
        };
        Ok(Setup {
            ffmpeg: ffmpeg.is_ok(),
            ffmpeg_found: ffmpeg.err().map(|why| why.found()),
            link_helper: matches!(ytdlp, "ok" | "unchecked"),
            ytdlp,
            ytdlp_version,
            node,
            node_major,
            version: env!("CARGO_PKG_VERSION"),
            wanted: engine::setup::wanted(false)
                .iter()
                .map(|tool| (tool.id, tool.bytes))
                .collect(),
        })
    })
    .await
}

/// Gets the tools that are missing: FFmpeg alone, or the ones links need too.
/// The window sends no address, name or path.
#[tauri::command]
async fn set_up_tools(
    window: WebviewWindow,
    state: State<'_, Shared>,
    links: bool,
    updates: Channel<engine::setup::Step>,
) -> Result<(), String> {
    main_only(&window)?;
    alone(&state, move |cancel| {
        engine::setup::set_up(links, cancel, |step| {
            let _ = updates.send(step);
        })
    })
    .await
}

/// Runs a job on the tools while no save can start. Cancel stops it.
async fn alone<T: Send + 'static>(
    state: &Shared,
    run: impl FnOnce(&AtomicBool) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut session = lock(state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        // A lookup would hold yt-dlp.exe open.
        if let Some(look) = session.look.take() {
            look.store(true, Ordering::Release);
        }
        session.cancel = Some(cancel.clone());
    }
    let result = worker(move || run(&cancel)).await;
    lock(state).cancel = None;
    result
}

/// Which yt-dlp is in use. Asked only when Help or a failed link shows it.
#[tauri::command]
async fn downloader(window: WebviewWindow) -> Result<engine::refresh::Downloader, String> {
    main_only(&window)?;
    worker(engine::refresh::downloader).await
}

/// Looks for a newer official yt-dlp, or goes back to the earlier one. Only a
/// press starts either, and the window sends no address, name or path.
#[tauri::command]
async fn change_downloader(
    window: WebviewWindow,
    state: State<'_, Shared>,
    back: bool,
    updates: Channel<engine::setup::Step>,
) -> Result<engine::refresh::Refreshed, String> {
    main_only(&window)?;
    alone(&state, move |cancel| {
        let step = |step| {
            let _ = updates.send(step);
        };
        if back {
            engine::refresh::go_back(cancel, step)
        } else {
            engine::refresh::refresh(cancel, step)
        }
    })
    .await
}

#[tauri::command]
fn watch_close(
    window: WebviewWindow,
    state: State<'_, Shared>,
    asked: Channel<()>,
) -> Result<(), String> {
    main_only(&window)?;
    lock(&state).closing = Some(asked);
    Ok(())
}

#[tauri::command]
fn unsaved_cut(window: WebviewWindow, state: State<'_, Shared>, held: bool) {
    if main_only(&window).is_ok() {
        lock(&state).unsaved_cut = held;
    }
}

/// Stops the work, lets it clear its temporary files, then closes the window.
#[tauri::command]
async fn close_now(window: WebviewWindow, state: State<'_, Shared>) -> Result<(), String> {
    main_only(&window)?;
    if let Some(flag) = &lock(&state).cancel {
        flag.store(true, Ordering::Release);
    }
    let shared = state.inner().clone();
    worker(move || {
        let clock = std::time::Instant::now();
        while lock(&shared).cancel.is_some() && clock.elapsed().as_secs() < 10 {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        window
            .destroy()
            .map_err(|_| "Couldn’t close the window.".into())
    })
    .await
}

// Never pass a URL, a file path or a command line from the webview to the OS.
#[tauri::command]
fn visit_site(window: WebviewWindow, tiltup: bool) -> Result<(), String> {
    main_only(&window)?;
    let url = if tiltup {
        "https://tiltup.app/"
    } else {
        "https://momentsnip.com/"
    };
    outside::explorer(url).map_err(|_| "Couldn’t open the website in your browser.".into())
}

/// Opens the folder yt-dlp.exe goes in, creating it first. The UI never prints the path.
#[tauri::command]
fn reveal_tools(window: WebviewWindow) -> Result<(), String> {
    main_only(&window)?;
    const ERROR: &str = "Couldn’t open the Tools folder.";
    let dir = engine::online::tools_folder().map_err(|_| ERROR)?;
    std::fs::create_dir_all(&dir).map_err(|_| ERROR)?;
    let dir = outside::quoted(&dir).ok_or(ERROR)?;
    outside::explorer(&dir).map_err(|_| ERROR.into())
}

#[tauri::command]
fn take_selection(
    window: WebviewWindow,
    state: State<'_, Shared>,
) -> Result<Option<bridge::Review>, String> {
    main_only(&window)?;
    let mut session = lock(&state);
    Ok(session
        .pending
        .take()
        .map(|request| session.review(0, request)))
}

#[tauri::command]
fn selection_displayed(
    window: WebviewWindow,
    state: State<'_, Shared>,
    accepted: bool,
) -> Result<(), String> {
    main_only(&window)?;
    let answer = if accepted {
        bridge::Answer::Opened
    } else {
        bridge::Answer::No
    };
    let mut session = lock(&state);
    session.waiting_clip.take_if(|(id, _)| *id == 0);
    session.settle(0, answer);
    drop(session);
    bridge::acknowledge(answer);
    Ok(())
}

#[tauri::command]
fn receive_selections(
    window: WebviewWindow,
    state: State<'_, Shared>,
    receiver: Channel<(u64, bridge::Review)>,
) -> Result<(), String> {
    main_only(&window)?;
    lock(&state).receiver = Some(receiver);
    Ok(())
}

#[tauri::command]
fn selection_result(
    window: WebviewWindow,
    state: State<'_, Shared>,
    id: u64,
    accepted: bool,
    why: Option<String>,
) -> Result<(), String> {
    main_only(&window)?;
    lock(&state).answered(id, accepted, why.as_deref());
    Ok(())
}

/// One small picture of the clip the window is asking about. The question never waits for it. The file is checked in full
/// first, exactly as it is when it opens.
#[tauri::command]
async fn incoming_picture(
    window: WebviewWindow,
    state: State<'_, Shared>,
    id: u64,
) -> Result<Response, String> {
    main_only(&window)?;
    let stop = Arc::new(AtomicBool::new(false));
    let clip = {
        let mut session = lock(&state);
        session.drop_picture();
        let Some((waiting, clip)) = &session.waiting_clip else {
            return Err("No clip is waiting.".into());
        };
        if *waiting != id {
            return Err("A newer clip is waiting.".into());
        }
        let clip = clip.clone();
        session.picture = Some(stop.clone());
        clip
    };
    worker(move || {
        let (path, _pins) = clip.open(&stop)?;
        engine::thumbnail(&path, 1000).or_else(|_| engine::thumbnail(&path, 0))
    })
    .await
    .map(Response::new)
}

/// The pages built into the app, and nothing else.
fn own_page(url: &tauri::Url) -> bool {
    url.host_str() == Some("tauri.localhost") && matches!(url.scheme(), "http" | "https")
}

fn main() {
    let session = Shared::default();
    lock(&session).pending = bridge::startup();
    let mut context = tauri::generate_context!();
    let builder = tauri::Builder::default()
        .manage(shelf::Shelf::default())
        .manage(dropped::Dropped::default())
        .manage(phone::Phone::default())
        // A link dropped on the window never opens its page inside the app. Tiltup has its own rule.
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("stay")
                .on_navigation(|webview, url| webview.label() != "main" || own_page(url))
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("clip", |context, request, responder| {
            let (label, app) = (
                context.webview_label().to_owned(),
                context.app_handle().clone(),
            );
            tauri::async_runtime::spawn_blocking(move || {
                let shelf = app.state::<shelf::Shelf>();
                let answer = shelf.source.serve(&label, &request);
                responder.respond(if answer.status() == tauri::http::StatusCode::NOT_FOUND {
                    shelf.player.serve(&label, &request)
                } else {
                    answer
                });
            });
        });
    #[cfg(windows)]
    let builder = {
        let editor = instance::editor_requested(std::env::args_os().skip(1));
        let listener = instance::claim(lock(&session).pending.as_ref(), editor);
        // Only the copy that stays gets this far. Clear what a crash left behind.
        std::thread::spawn(engine::scratch::sweep);
        if editor {
            // Keep the trimmer config for a later launch without starting a second WebView.
            context.config_mut().app.windows[0].create = false;
        }
        builder.setup(move |app| {
            if editor {
                handoff::open_direct(app.handle()).map_err(std::io::Error::other)?;
            } else if let Some(main) = app.get_webview_window("main") {
                blend_caption(&main);
                fit(&main);
                dropped::listen(&main);
            }
            instance::serve(listener, app.handle().clone());
            let handle = app.handle().clone();
            std::thread::spawn(move || phone::clear_leftovers(&handle));
            Ok(())
        })
    };
    builder
        .manage(session)
        .invoke_handler(tauri::generate_handler![
            local_edit::local_edit_available,
            local_edit::local_edit_plan,
            choose,
            preview,
            convert::save_gif,
            convert::preview_gif,
            convert::save_sound,
            convert::save_picture,
            convert::play_source,
            shelf::copy_export,
            shelf::remember_export,
            shelf::library_add,
            shelf::library_find,
            shelf::library_accept,
            shelf::library_chrome,
            shelf::library_fit,
            starter::starter_available,
            starter::starter_entries,
            starter::starter_add,
            shelf::library_entries,
            shelf::watch_library,
            shelf::library_folders,
            shelf::library_restart,
            shelf::rest_source,
            shelf::library_organize,
            shelf::library_favorite,
            shelf::library_forget,
            shelf::library_restore,
            shelf::library_rename,
            dropped::watch_drops,
            phone::phone_open,
            phone::phone_close,
            shelf::library_copy,
            shelf::library_edit,
            shelf::library_play,
            shelf::library_stop,
            shelf::library_reveal,
            shelf::library_thumbnail,
            shelf::library_picture,
            shelf::assistant_offer,
            shelf::assistant_check,
            shelf::assistant_stop,
            copy_lead,
            save_clip,
            save_online,
            copied_link,
            look_up,
            look_stop,
            download,
            take_selection,
            selection_displayed,
            receive_selections,
            selection_result,
            incoming_picture,
            cancel,
            reveal,
            setup_status,
            set_up_tools,
            downloader,
            change_downloader,
            watch_close,
            unsaved_cut,
            close_now,
            reveal_tools,
            visit_site,
            handoff::launch_editor,
            handoff::open_tiltup,
            handoff::watch_editor_close,
            handoff::take_clip,
            handoff::clip_chunk,
            finished::watch_finished,
            finished::finished_act,
            outside::open_page
        ])
        .on_window_event(|window, event| {
            #[cfg(windows)]
            if matches!(
                event,
                WindowEvent::ThemeChanged(_) | WindowEvent::Focused(true)
            ) && let Some(view) = window.get_webview_window(window.label())
            {
                blend_caption(&view);
            }
            if window.label() == "tiltup" {
                if matches!(event, WindowEvent::Destroyed) {
                    let notify = {
                        let state = window.state::<Shared>();
                        let mut session = lock(&state);
                        session.transfer = None;
                        session.editing = None;
                        session.finished.stop();
                        session.editor_closed.take()
                    };
                    if let Some(closed) = notify {
                        let _ = closed.send(());
                    }
                }
                return;
            }
            if matches!(event, WindowEvent::Destroyed) {
                window.state::<shelf::Shelf>().stop();
                window.state::<phone::Phone>().stop();
                let state = window.state::<Shared>();
                let mut session = lock(&state);
                if let Some(look) = session.look.take() {
                    look.store(true, Ordering::Release);
                }
                // Playing copies go now, not when the last window closes.
                session.drop_part();
                session.recording = None;
                session.receiver = None;
                session.chrome_pins.clear();
                session.from_chrome = None;
                session.drop_picture();
                session.waiting_clip = None;
                session.held = None;
                session.unanswered();
                session.closing = None;
                session.response = None;
                session.editor_closed = None;
                session.library_changed = None;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Shared>();
                // Ask first. If the window can't, stop the work and let the encoder
                // remove its temporary file before the person closes again.
                let mut session = lock(&state);
                let asked = |session: &Session| {
                    session
                        .closing
                        .as_ref()
                        .is_some_and(|ask| ask.send(()).is_ok())
                };
                if let Some(flag) = &session.cancel {
                    api.prevent_close();
                    if !asked(&session) {
                        flag.store(true, Ordering::Release);
                    }
                } else if std::mem::take(&mut session.unsaved_cut) && asked(&session) {
                    // Asked once. Closing again closes, in case the window can't answer.
                    api.prevent_close();
                }
            }
        })
        .build(context)
        .expect("Could not start Momentsnip Desktop")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<phone::Phone>().stop();
                // The windows are gone. Stop what still runs, and give each job
                // a moment to clear its folder.
                let state = app.state::<Shared>();
                let mut session = lock(&state);
                for stop in [&session.cancel, &session.look].into_iter().flatten() {
                    stop.store(true, Ordering::Release);
                }
                engine::end_tools();
                session.drop_part();
                session.recording = None;
                drop(session);
                engine::scratch::settle(std::time::Duration::from_secs(3));
            }
        });
}

#[cfg(test)]
mod start_tests {
    use super::{fitted, free_name, next_part, own_page};

    #[test]
    fn a_window_never_starts_taller_than_the_screen() {
        // Room for all of it: nothing changes.
        assert_eq!(fitted((1920, 1040), (1026, 739), (1010, 700)), (1010, 700));
        // A 1366 by 768 laptop at 125%, with its taskbar.
        assert_eq!(fitted((1366, 708), (1279, 914), (1263, 875)), (1263, 669));
        assert_eq!(fitted((0, 0), (20, 40), (10, 10)), (0, 0));
    }

    #[test]
    fn the_window_keeps_to_its_own_pages() {
        for (url, ours) in [
            ("http://tauri.localhost/", true),
            ("http://tauri.localhost/index.html", true),
            ("https://www.youtube.com/watch?v=abc", false),
            ("http://tauri.localhost.example.com/", false),
            ("http://tauri.localhost@example.com/", false),
            ("file:///C:/a.html", false),
            ("data:text/html,a", false),
        ] {
            assert_eq!(own_page(&url.parse().unwrap()), ours, "{url}");
        }
    }

    #[test]
    fn a_second_save_gets_its_own_name() {
        let folder = std::env::temp_dir().join(format!("ms-names-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(free_name(&folder, "goal-clip", "mp4"), "goal-clip.mp4");
        for next in ["goal-clip 2.mp4", "goal-clip 3.mp4"] {
            std::fs::write(folder.join(free_name(&folder, "goal-clip", "mp4")), b"x").unwrap();
            assert_eq!(free_name(&folder, "goal-clip", "mp4"), next);
        }
        // Both of those are there now. The next part takes the next number that is free.
        let after = |last: &str, ending| {
            let path = next_part(&folder.join(last), ending)?;
            Some(path.file_name()?.to_str()?.to_owned())
        };
        for (last, ending, next) in [
            ("goal-clip.mp4", "mp4", "goal-clip 3.mp4"),
            ("goal-clip 2.mp4", "mp4", "goal-clip 3.mp4"),
            ("goal-clip.mp4", "gif", "goal-clip 2.gif"),
            ("Round 7.mp4", "mp4", "Round 8.mp4"),
            ("Final 2026.mp4", "mp4", "Final 2026 2.mp4"),
            ("5.mp4", "mp4", "5 2.mp4"),
            (" 5.mp4", "mp4", " 5 2.mp4"),
        ] {
            assert_eq!(after(last, ending).as_deref(), Some(next));
        }
        assert_eq!(next_part(&folder.join("gone").join("a.mp4"), "mp4"), None);
        {}
        std::fs::remove_dir_all(folder).unwrap();
    }
}

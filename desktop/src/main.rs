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
mod playback;
mod sample_pack;
mod shelf;
mod starter;

/// What the trimmer opens, from the file dialog or a drop.
const VIDEOS: &[&str] = &["mp4", "mov", "m4v", "mkv", "avi", "webm"];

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
    // Paths only come from the native pickers. IPC takes no paths or commands.
    input: Option<PathBuf>,
    // Normalized recordings live in a temporary directory. Neither picker
    // may suggest publishing a finished file beside the temporary copy.
    original: Option<PathBuf>,
    _library_pin: Option<std::fs::File>,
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
    cancel: Option<Arc<AtomicBool>>,
    // Asks in the window before closing stops a save.
    closing: Option<Channel<()>>,
    // Reading a link saves nothing, so a newer one simply replaces it.
    look: Option<Arc<AtomicBool>>,
    // The last link that was read, and its title for the save window.
    found: Option<(String, String)>,
    picking: bool,
    pending: Option<bridge::Selection>,
    receiver: Option<Channel<(u64, bridge::Selection)>>,
    response: Option<(u64, std::sync::mpsc::Sender<bool>)>,
}

impl Session {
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
    drops: State<'_, dropped::Dropped>,
    selection_end: Option<u64>,
    library_id: Option<String>,
    dropped: Option<bool>,
) -> Result<Option<Source>, String> {
    main_only(&window)?;
    let here = dropped.unwrap_or(false).then(|| drops.take());
    let remembered = library_id
        .map(|id| shelf.catalog(&window).map(|catalog| (catalog, id)))
        .transpose()?;
    {
        let mut session = lock(&state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        session.picking = true;
    }
    let cancel = Arc::new(AtomicBool::new(false));
    lock(&state).cancel = Some(cancel.clone());
    let picked = worker(move || {
        let (path, pin) = if let Some((catalog, id)) = remembered {
            let (entry, path, pin) = catalog.open(&id)?;
            if entry.kind != "video" {
                return Err("Only a video can be trimmed. Choose one from your library.".into());
            }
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
            (path, None)
        };
        let (input, recording) = engine::prepare_input(&path, &cancel)?;
        let media = engine::open(&input)?;
        if selection_end.is_some_and(|end| end > media.duration_ms) {
            return Err("That file is shorter than your selection. Open the same video, or change the end time.".into());
        }
        Ok(Some((Source::new(&path, media.clone()), media, input, recording, path, pin)))
    })
    .await;
    let mut session = lock(&state);
    session.picking = false;
    session.cancel = None;
    Ok(
        picked?.map(|(info, media, path, recording, original, pin)| {
            session.drop_part();
            session.input = Some(path);
            session.media = media;
            session.original = Some(original);
            session._library_pin = pin;
            session.recording = recording;
            session.exported = None;
            session.last_export = None;
            session.saved = None;
            info
        }),
    )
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
    updates: Channel<f32>,
) -> Result<Option<Source>, String> {
    main_only(&window)?;
    let finish = finish.unwrap_or_default();
    let cancel = Arc::new(AtomicBool::new(false));
    let (input, original) = {
        let mut session = lock(&state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        let input = session.input.clone().ok_or("Open a video first.")?;
        let original = session.original.clone().ok_or("Open a video first.")?;
        session.cancel = Some(cancel.clone());
        (input, original)
    };
    let shared = state.inner().clone();
    let result = worker(move || {
        let compact = compact.unwrap_or(false);
        let suffix = if compact { "compact" } else { "clip" };
        let ending = finish.ending();
        let name = format!(
            "{}-{suffix}.{ending}",
            original.file_stem().unwrap_or_default().to_string_lossy()
        );
        let filter = if ending == "webm" {
            "WebM video"
        } else {
            "MP4 video"
        };
        let Some(mut output) = FileDialog::new()
            .set_parent(&window)
            .set_title("Save clip as")
            .add_filter(filter, &[ending])
            .set_file_name(name)
            .set_directory(original.parent().ok_or("Choose a different folder.")?)
            .save_file()
        else {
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
        session.last_export = shelf::Export::new(&path, &info, &verified);
        // Tiltup opens the MP4s made here, and nothing else.
        session.saved = (finish.ending() == "mp4").then(|| handoff::Saved::pin(&path, verified));
        session.exported = Some(path);
        info
    }))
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
    let id = engine::online::parse(&link)?.name;
    engine::online::range(start, end)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut session = lock(&state);
        if session.picking || session.cancel.is_some() {
            return Err("Wait for the current save to finish, or cancel it.".into());
        }
        session.cancel = Some(cancel.clone());
    }
    let shared = state.inner().clone();
    let result = worker(move || {
        engine::online::tools_ready()?;
        if cancel.load(Ordering::Acquire) {
            return Ok(None);
        }
        let _ = updates.send("choose".into());
        let Some(mut output) = FileDialog::new()
            .set_parent(&window)
            .set_title("Save clip as")
            .add_filter("MP4 video", &["mp4"])
            .set_file_name(format!("{id}-{}-{}.mp4", clock(start), clock(end)))
            .save_file()
        else {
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
        session.last_export = shelf::Export::new(&path, &info, &verified);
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
        session
            .found
            .as_ref()
            .filter(|(url, _)| *url == video.url)
            .map(|(_, title)| title.clone())
            .unwrap_or_default()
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
        let Some(mut output) = FileDialog::new()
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
            )
            .set_file_name(format!("{name}.{kind}"))
            .save_file()
        else {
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
        session.last_export = shelf::Export::new(&path, &info, &verified);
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
            wanted: engine::setup::wanted(false)
                .iter()
                .map(|tool| (tool.id, tool.bytes))
                .collect(),
        })
    })
    .await
}

/// Gets every tool that is missing. The window sends no address, name or path.
#[tauri::command]
async fn set_up_tools(
    window: WebviewWindow,
    state: State<'_, Shared>,
    updates: Channel<engine::setup::Step>,
) -> Result<(), String> {
    main_only(&window)?;
    alone(&state, move |cancel| {
        engine::setup::set_up(cancel, |step| {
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
) -> Result<Option<bridge::Selection>, String> {
    main_only(&window)?;
    Ok(lock(&state).pending.take())
}

#[tauri::command]
fn selection_displayed(window: WebviewWindow, accepted: bool) -> Result<(), String> {
    main_only(&window)?;
    bridge::acknowledge(accepted);
    Ok(())
}

#[tauri::command]
fn receive_selections(
    window: WebviewWindow,
    state: State<'_, Shared>,
    receiver: Channel<(u64, bridge::Selection)>,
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
) -> Result<(), String> {
    main_only(&window)?;
    let mut session = lock(&state);
    if let Some((_, result)) = session.response.take_if(|(ticket, _)| *ticket == id) {
        let _ = result.send(accepted);
    }
    Ok(())
}

fn main() {
    let session = Shared::default();
    lock(&session).pending = bridge::startup();
    let mut context = tauri::generate_context!();
    let builder = tauri::Builder::default()
        .manage(shelf::Shelf::default())
        .manage(dropped::Dropped::default())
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
                dropped::listen(&main);
            }
            instance::serve(listener, app.handle().clone());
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
            shelf::library_copy,
            shelf::library_edit,
            shelf::library_play,
            shelf::library_stop,
            shelf::library_reveal,
            shelf::library_thumbnail,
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
            cancel,
            reveal,
            setup_status,
            set_up_tools,
            downloader,
            change_downloader,
            watch_close,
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
                let state = window.state::<Shared>();
                let mut session = lock(&state);
                if let Some(look) = session.look.take() {
                    look.store(true, Ordering::Release);
                }
                // Playing copies go now, not when the last window closes.
                session.drop_part();
                session.recording = None;
                session.receiver = None;
                session.closing = None;
                session.response = None;
                session.editor_closed = None;
                session.library_changed = None;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Shared>();
                // Ask first. If the window can't, stop the work and let the encoder
                // remove its temporary file before the person closes again.
                let session = lock(&state);
                if let Some(flag) = &session.cancel {
                    api.prevent_close();
                    if session
                        .closing
                        .as_ref()
                        .is_none_or(|ask| ask.send(()).is_err())
                    {
                        flag.store(true, Ordering::Release);
                    }
                }
            }
        })
        .build(context)
        .expect("Could not start Momentsnip Desktop")
        .run(|app, event| {
            if let RunEvent::Exit = event {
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

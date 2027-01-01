//! Save a section as a GIF, its sound or one picture, and play it in the trim
//! screen. As for clips, paths only come from the native pickers.
use crate::{Shared, Source, clock, engine, lock, main_only, shelf, worker};
use engine::{
    gif::Look,
    other::{Picture, Sound},
};
use rfd::FileDialog;
use std::{
    fs::File,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{
    State, WebviewWindow,
    ipc::{Channel, Response},
};

struct Job {
    input: PathBuf,
    original: PathBuf,
    // Where the next part goes without asking, when that is what was pressed.
    next: Option<PathBuf>,
    cancel: Arc<AtomicBool>,
}

/// Claim the one save slot.
fn begin(state: &Shared, beside: Option<bool>) -> Result<Job, String> {
    let mut session = lock(state);
    if session.picking || session.cancel.is_some() {
        return Err("Wait for the current save to finish, or cancel it.".into());
    }
    let input = session.input.clone().ok_or("Open a video first.")?;
    let original = session.original.clone().ok_or("Open a video first.")?;
    let cancel = Arc::new(AtomicBool::new(false));
    session.cancel = Some(cancel.clone());
    let next = beside
        .unwrap_or(false)
        .then(|| session.last_part.clone())
        .flatten();
    Ok(Job {
        input,
        original,
        next,
        cancel,
    })
}

type Saved = Option<(PathBuf, Source, File)>;

fn finish(state: &Shared, result: Result<Saved, String>) -> Result<Option<Source>, String> {
    let mut session = lock(state);
    session.cancel = None;
    Ok(result?.map(|(path, info, file)| {
        session.last_export = shelf::Export::new(&path, &info, &file, session.site);
        session.last_part = Some(path.clone());
        session.exported = Some(path);
        info
    }))
}

fn ask(
    window: &WebviewWindow,
    job: &Job,
    title: &str,
    kind: (&str, &[&str]),
    ending: &str,
) -> Result<Option<PathBuf>, String> {
    if let Some(path) = job
        .next
        .as_deref()
        .and_then(|last| crate::next_part(last, kind.1[0]))
    {
        return Ok(Some(path));
    }
    let original: &Path = &job.original;
    let stem = original.file_stem().unwrap_or_default().to_string_lossy();
    let folder = original.parent().ok_or("Choose a different folder.")?;
    let Some(mut path) = FileDialog::new()
        .set_parent(window)
        .set_title(title)
        .add_filter(kind.0, kind.1)
        .set_directory(folder)
        .set_file_name(crate::free_name(
            folder,
            &format!("{stem}-{ending}"),
            kind.1[0],
        ))
        .save_file()
    else {
        return Ok(None);
    };
    if path.extension().is_none() {
        path.set_extension(kind.1[0]);
    }
    Ok(Some(path))
}

fn media(duration_ms: u64, width: u32, height: u32) -> engine::MediaInfo {
    engine::MediaInfo {
        duration_ms,
        width,
        height,
        plays: true,
        ..Default::default()
    }
}

#[tauri::command]
pub async fn save_gif(
    window: WebviewWindow,
    state: State<'_, Shared>,
    start: u64,
    end: u64,
    look: Look,
    beside: Option<bool>,
    updates: Channel<f32>,
) -> Result<Option<Source>, String> {
    main_only(&window)?;
    let job = begin(&state, beside)?;
    let shared = state.inner().clone();
    let result = worker(move || {
        let kind = ("GIF animation", &["gif"][..]);
        let Some(path) = ask(&window, &job, "Save looping GIF", kind, "clip")? else {
            return Ok(None);
        };
        lock(&shared).forget_receipt();
        let _ = updates.send(0.);
        let made = engine::gif::export(&job.input, &path, start, end, look, &job.cancel, |part| {
            let _ = updates.send(part);
        })?;
        let info = Source::new(&path, media(made.duration_ms, made.width, made.height));
        Ok(Some((path, info, made.file)))
    })
    .await;
    finish(&state, result)
}

/// Make the same GIF in memory, so the page can show its real look and size.
#[tauri::command]
pub async fn preview_gif(
    window: WebviewWindow,
    state: State<'_, Shared>,
    start: u64,
    end: u64,
    look: Look,
    updates: Channel<f32>,
) -> Result<Response, String> {
    main_only(&window)?;
    let job = begin(&state, None)?;
    let result = worker(move || {
        engine::gif::preview(&job.input, start, end, look, &job.cancel, |part| {
            let _ = updates.send(part);
        })
        .map(Response::new)
    })
    .await;
    lock(&state).cancel = None;
    result
}

#[tauri::command]
pub async fn save_sound(
    window: WebviewWindow,
    state: State<'_, Shared>,
    start: u64,
    end: u64,
    kind: Sound,
    beside: Option<bool>,
    updates: Channel<f32>,
) -> Result<Option<Source>, String> {
    main_only(&window)?;
    let job = begin(&state, beside)?;
    let shared = state.inner().clone();
    let result = worker(move || {
        let (name, ending) = kind.name();
        let filter = (name, &[ending][..]);
        let Some(path) = ask(&window, &job, "Save sound as", filter, "sound")? else {
            return Ok(None);
        };
        lock(&shared).forget_receipt();
        let _ = updates.send(0.);
        let (info, file) =
            engine::other::sound_only(&job.input, &path, start, end, kind, &job.cancel, |part| {
                let _ = updates.send(part);
            })?;
        Ok(Some((path.clone(), Source::new(&path, info), file)))
    })
    .await;
    finish(&state, result)
}

#[tauri::command]
pub async fn save_picture(
    window: WebviewWindow,
    state: State<'_, Shared>,
    at: u64,
    kind: Picture,
    beside: Option<bool>,
) -> Result<Option<Source>, String> {
    main_only(&window)?;
    let job = begin(&state, beside)?;
    let shared = state.inner().clone();
    let result = worker(move || {
        let title = "Save picture as";
        let Some(path) = ask(&window, &job, title, kind.name(), &clock(at))? else {
            return Ok(None);
        };
        if job.cancel.load(Ordering::Acquire) {
            return Ok(None);
        }
        lock(&shared).forget_receipt();
        let (width, height, file) =
            engine::other::picture(&job.input, &path, at, kind, &job.cancel)?;
        let info = Source::new(&path, media(0, width, height));
        Ok(Some((path, info, file)))
    })
    .await;
    finish(&state, result)
}

/// What the page may play now: a token, never a path, and the part it covers.
#[derive(serde::Serialize)]
pub struct Part {
    key: String,
    from: u64,
    to: u64,
}

/// Play the open video in the trim screen. A format the window can't play gets
/// a light copy of the part that was asked for.
#[tauri::command]
pub async fn play_source(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, shelf::Shelf>,
    from: u64,
    to: u64,
) -> Result<Part, String> {
    main_only(&window)?;
    let stop = Arc::new(AtomicBool::new(false));
    let (path, media) = {
        let mut session = lock(&state);
        let path = session.input.clone().ok_or("Open a video first.")?;
        if let Some(old) = session.part_stop.replace(stop.clone()) {
            old.store(true, Ordering::Release);
        }
        (path, session.media.clone())
    };
    let flag = stop.clone();
    let made = worker(move || {
        let fail = |_| "Couldn’t open that file. Check that it still exists, then open it again.";
        let (stage, file, media, from, to) = if media.plays {
            let file = File::open(&path).map_err(fail)?;
            let kind = engine::media_type(&path);
            (None, file, kind, 0, media.duration_ms)
        } else {
            let (stage, file, to) = engine::playing_copy(&path, from, to, &media, &flag)?;
            (Some(stage), file, "video/mp4", from, to)
        };
        let size = file.metadata().map_err(fail)?.len();
        Ok((stage, file, size, media, from, to))
    })
    .await;
    let mut session = lock(&state);
    // Something newer was opened or asked for while this was being made.
    if session
        .part_stop
        .take_if(|now| Arc::ptr_eq(now, &stop))
        .is_none()
    {
        return Err("Cancelled".into());
    }
    let (stage, file, size, media, from, to) = made?;
    let key = shelf.source.start(file, size, media)?;
    session.part = stage;
    Ok(Part { key, from, to })
}

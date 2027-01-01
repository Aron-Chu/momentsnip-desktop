//! Videos made in Tiltup. The browser part writes them to the person's
//! downloads. This remembers which ones, checks each, and lets the finish card
//! act on it by number. The page never learns or sends a path.
use crate::{Shared, clipboard, engine, library, lock, outside, shelf, show_in_explorer, worker};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{Manager, State, WebviewWindow, ipc::Channel, webview::DownloadEvent};

const GONE: &str =
    "This video was moved, changed or deleted since it was saved. Download it again.";
/// Enough for a long evening. The files themselves stay whatever happens here.
const KEPT: usize = 50;

struct Made {
    id: u32,
    path: PathBuf,
    stamp: library::Stamp,
}

#[derive(Default)]
pub struct Finished {
    made: Vec<Made>,
    count: u32,
    watcher: Option<Channel<News>>,
}

#[derive(Clone, Serialize)]
pub struct News {
    /// Missing when the file isn't on disk, whatever the page was told before.
    id: Option<u32>,
    name: String,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Act {
    Show,
    Open,
    Copy,
    Keep,
}

fn tiltup_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "tiltup" {
        Ok(())
    } else {
        Err(GONE.into())
    }
}

fn is_video(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("mp4"))
}

fn on_disk(path: &Path) -> Option<(PathBuf, library::Stamp)> {
    let path = path.canonicalize().ok()?;
    let stamp = library::stamp(&path).ok()?;
    Some((path, stamp))
}

/// Only files the editor made itself may be written. Runs on the window thread,
/// so checking the finished file moves to a worker.
pub fn on_download(view: &tauri::Webview, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested {
            url, destination, ..
        } => {
            // The hidden proof must never write to the person's own downloads.
            #[cfg(feature = "qa")]
            if let Some(folder) = std::env::var_os("MS_QA_DOWNLOADS")
                && let Some(name) = destination.file_name()
            {
                *destination = PathBuf::from(folder).join(name);
            }
            let _ = destination;
            url.scheme() == "blob"
        }
        DownloadEvent::Finished { path, success, .. } => {
            let app = view.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let Some(path) = path.filter(|path| is_video(path)) else {
                    return;
                };
                // Checking the file can wait on the disk, so it comes before the lock.
                let ready = success.then(|| on_disk(&path)).flatten();
                let state = app.state::<Shared>();
                let mut session = lock(&state);
                let news = session.finished.add(&path, ready);
                if let Some(watcher) = &session.finished.watcher {
                    let _ = watcher.send(news);
                }
            });
            true
        }
        _ => true,
    }
}

/// Tiltup hears about each video once Windows says it is on disk.
#[tauri::command]
pub fn watch_finished(
    window: WebviewWindow,
    state: State<'_, Shared>,
    news: Channel<News>,
) -> Result<(), String> {
    tiltup_only(&window)?;
    lock(&state).finished.watcher = Some(news);
    Ok(())
}

#[tauri::command]
pub async fn finished_act(
    window: WebviewWindow,
    state: State<'_, Shared>,
    shelf: State<'_, shelf::Shelf>,
    id: u32,
    act: Act,
) -> Result<Option<String>, String> {
    tiltup_only(&window)?;
    let (path, stamp) = lock(&state)
        .finished
        .made
        .iter()
        .find(|made| made.id == id)
        .map(|made| (made.path.clone(), made.stamp.clone()))
        .ok_or(GONE)?;
    let catalog = shelf.index()?;
    let kept = worker(move || {
        // Still exactly the file that was saved.
        let _held = library::pin(&path, &stamp).map_err(|_| GONE)?;
        match act {
            Act::Show => show_in_explorer(&path)?,
            Act::Copy => clipboard::copy_file(&path)?,
            Act::Open => {
                let name = outside::quoted(&path).ok_or(GONE)?;
                outside::explorer(&name).map_err(|_| "Couldn’t open the video.")?;
            }
            Act::Keep => {
                let info = engine::inspect(&path)?;
                let entry = catalog.add(&path, info.duration_ms, info.width, info.height)?;
                return Ok(Some(entry.id));
            }
        }
        Ok(None)
    })
    .await?;
    if kept.is_some()
        && let Some(changed) = &lock(&state).library_changed
    {
        let _ = changed.send(());
    }
    Ok(kept)
}

impl Finished {
    /// `ready` is empty when the file isn't there, so nothing claims it was saved.
    fn add(&mut self, path: &Path, ready: Option<(PathBuf, library::Stamp)>) -> News {
        let id = ready.map(|(path, stamp)| {
            self.count += 1;
            self.made.retain(|made| made.path != path);
            if self.made.len() == KEPT {
                self.made.remove(0);
            }
            let id = self.count;
            self.made.push(Made { id, path, stamp });
            id
        });
        News {
            id,
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        }
    }
    pub fn stop(&mut self) {
        self.watcher = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_finished_video_counts_only_while_it_is_on_disk() {
        let dir = std::env::temp_dir().join(format!("momentsnip-finished-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("Night sky.mp4");
        let mut finished = Finished::default();

        // The browser part says it finished, but nothing is there.
        let news = finished.add(&file, on_disk(&file));
        assert_eq!((news.id, news.name.as_str()), (None, "Night sky.mp4"));
        assert!(finished.made.is_empty());

        fs::write(&file, b"first").unwrap();
        assert_eq!(finished.add(&file, on_disk(&file)).id, Some(1));
        // Saved again over the same name. The older card must not act on the newer file.
        fs::write(&file, b"second, longer").unwrap();
        assert_eq!(finished.add(&file, on_disk(&file)).id, Some(2));
        assert_eq!(finished.made.len(), 1);
        let made = &finished.made[0];
        assert!(library::pin(&made.path, &made.stamp).is_ok());
        fs::write(&file, b"changed by another app").unwrap();
        assert!(library::pin(&made.path, &made.stamp).is_err());

        for n in 0..KEPT + 5 {
            let file = dir.join(format!("{n}.mp4"));
            fs::write(&file, b"x").unwrap();
            finished.add(&file, on_disk(&file));
        }
        assert_eq!(finished.made.len(), KEPT);
        assert!(is_video(Path::new("a.MP4")) && !is_video(Path::new("a.exe")));
        fs::remove_dir_all(dir).unwrap();
    }
}

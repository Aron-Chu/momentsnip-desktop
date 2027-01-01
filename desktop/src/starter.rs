//! The separate Samples view never indexes a clip just because it was seen.
//! Pin the selected file and check its packaged hash before using it.
use crate::{
    library::{self, Entry, Library},
    main_only,
    sample_pack::{Catalog, Sample},
    shelf::Shelf,
    worker,
};
use serde::Serialize;
use std::{fs::File, path::PathBuf};
use tauri::{State, WebviewWindow};

const ERROR: &str = "This sample pack is missing or changed. Extract a matching copy of Samples.";
const PREFIX: &str = "sample:";

#[derive(Serialize)]
pub struct Starter {
    #[serde(flatten)]
    clip: Entry,
    title: String,
    credit: String,
    source: String,
    category: String,
    tags: String,
}

fn entry(item: &Sample, size_bytes: u64) -> Entry {
    let kind = if item.format() == "gif" {
        "gif"
    } else {
        "video"
    };
    Entry {
        id: format!("{PREFIX}{}", item.id),
        filename: item.file.clone(),
        duration_ms: u64::from(item.seconds) * 1000,
        width: item.width,
        height: item.height,
        size_bytes,
        added_ms: 0,
        kind,
        favorite: false,
        status: "ready",
        labels: vec![kind, item.shape(), "short"],
        folder: None,
        site: None,
    }
}

fn select<'a>(entries: &'a [Sample], id: &str) -> Result<&'a Sample, String> {
    let key = id.strip_prefix(PREFIX).ok_or(ERROR)?;
    entries
        .iter()
        .find(|s| s.id == key)
        .ok_or_else(|| ERROR.into())
}

#[tauri::command]
pub async fn starter_available(window: WebviewWindow) -> Result<bool, String> {
    main_only(&window)?;
    worker(|| Ok(Catalog::locate().is_ok())).await
}

#[tauri::command]
pub async fn starter_entries(window: WebviewWindow) -> Result<Vec<Starter>, String> {
    main_only(&window)?;
    worker(|| {
        let pack = Catalog::load().map_err(|_| ERROR)?;
        pack.entries
            .iter()
            .map(|item| {
                let length = pack
                    .folder
                    .join(&item.file)
                    .metadata()
                    .map_err(|_| ERROR)?
                    .len();
                Ok(Starter {
                    clip: entry(item, length),
                    title: item.title.clone(),
                    credit: item.credit.clone(),
                    source: item.source.clone(),
                    category: item.category.clone(),
                    tags: item.tags.clone(),
                })
            })
            .collect()
    })
    .await
}

pub fn poster(id: &str) -> Option<Result<Vec<u8>, String>> {
    id.strip_prefix(PREFIX)?;
    Some((|| {
        let pack = Catalog::locate().map_err(|_| ERROR)?;
        pack.bytes(select(&pack.entries, id)?, true)
            .map_err(|_| ERROR.to_string())
    })())
}

fn open_sample(id: &str) -> Result<(Entry, PathBuf, File), String> {
    let pack = Catalog::locate().map_err(|_| ERROR)?;
    let item = select(&pack.entries, id)?;
    let path = pack.folder.join(&item.file);
    let expected = library::stamp(&path).map_err(|_| ERROR)?;
    let pin = library::pin(&path, &expected)?;
    let bytes = pack.bytes(item, false).map_err(|_| ERROR)?;
    Ok((entry(item, bytes.len() as u64), path, pin))
}

// Used for explicit Copy file and Edit in Tiltup. The assistant offer, removal
// and favorite commands still require a real ID from the protected index.
pub fn open(library: &Library, id: &str) -> Result<(Entry, PathBuf, File), String> {
    if id.starts_with(PREFIX) {
        open_sample(id)
    } else {
        library.open(id)
    }
}

#[tauri::command]
pub async fn starter_add(
    window: WebviewWindow,
    shelf: State<'_, Shelf>,
    id: String,
) -> Result<Entry, String> {
    let library = shelf.catalog(&window)?;
    worker(move || {
        let (clip, path, _pin) = open_sample(&id)?;
        library.add(&path, clip.duration_ms, clip.width, clip.height)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sample_ids_are_separate_from_offers_and_never_paths() {
        let entries: Vec<Sample> = serde_json::from_str(include_str!("samples.json")).unwrap();
        let gif = select(&entries, "sample:coast-loop").unwrap();
        assert_eq!(gif.file, "coast.gif");
        assert_eq!(entry(gif, 1).labels, ["gif", "landscape", "short"]);
        assert_eq!(select(&entries, "sample:otter").unwrap().file, "otter.mp4");
        for invalid in [
            "",
            "..",
            "file:///foo",
            "sample:../x",
            "sample:otter.mp4",
            "sample:otter?x",
            "abcdef",
        ] {
            assert!(select(&entries, invalid).is_err());
        }
        assert!(poster("personal-id").is_none());
    }
}

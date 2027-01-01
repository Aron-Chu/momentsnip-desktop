//! Only native-picked, verified sample or successfully exported media can be added. Paths stay
//! inside a Windows user-protected index. An IPC id is never a path component.
use crate::engine::disk;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    hash::{BuildHasher, RandomState},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

const INDEX: &str = "clips-v1.bin";
const LIMIT: usize = 500;
const INDEX_BYTES: u64 = 2 * 1024 * 1024;
const UNAVAILABLE: &str = "Couldn’t read the local clip library. Your files are unchanged.";
const SAVE: &str = "Couldn’t save the local clip library. Your files are unchanged.";
const UNKNOWN: &str = "This clip is no longer in the library.";
const INVALID: &str = "Choose a local video, sound file or GIF up to 8 GB.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub filename: String,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub size_bytes: u64,
    pub added_ms: u64,
    pub kind: &'static str,
    pub favorite: bool,
    pub status: &'static str,
    pub labels: Vec<&'static str>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct Stamp {
    bytes: u64,
    modified: SystemTime,
    identity: [u64; 4],
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Clip {
    id: String,
    path: PathBuf,
    stamp: Stamp,
    duration_ms: u64,
    width: u32,
    height: u32,
    added_ms: u64,
    favorite: bool,
}

/// Folder membership is metadata. Names never become filesystem paths or
/// assistant resources. Keeping this inside the encrypted index makes a bulk
/// edit atomic with respect to a clip being forgotten or replaced.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Folder {
    id: String,
    name: String,
    parent: String,
    members: Vec<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Catalog {
    clips: Vec<Clip>,
    folders: Vec<Folder>,
}

/// What one removal took off the list, so it can be undone.
struct Forgotten {
    at: usize,
    clip: Clip,
    folders: Vec<String>,
}

pub(crate) struct Renamed {
    pub from: PathBuf,
    pub to: PathBuf,
    pub entry: Entry,
}

/// A name Windows keeps exactly as it was typed, without the part after the last dot.
fn file_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    let device = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || device
            .strip_prefix("COM")
            .or(device.strip_prefix("LPT"))
            .is_some_and(|n| n.chars().count() == 1 && "123456789¹²³".contains(n));
    if name.is_empty() || name.chars().count() > 120 || name.ends_with('.') || reserved {
        return Err("Use a name of 1 to 120 characters that Windows accepts.".into());
    }
    if name.chars().any(|c| {
        c.is_control()
            || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    }) {
        return Err("A file name can’t contain \\ / : * ? \" < > |".into());
    }
    Ok(name)
}

impl Catalog {
    fn valid_folders(&self) -> bool {
        use std::collections::HashSet;
        if self.folders.len() > 100 {
            return false;
        }
        let known: HashSet<_> = self.clips.iter().map(|c| &c.id).collect();
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        self.folders.iter().all(|folder| {
            if folder.id.len() != 32
                || !folder.id.bytes().all(|b| b.is_ascii_hexdigit())
                || !ids.insert(&folder.id)
                || folder.name.is_empty()
                || folder.name.trim() != folder.name
                || folder.name.chars().count() > 60 || folder.name.chars().any(|c| {
                c.is_control()
                    || matches!(c, '/' | '\\' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            }) || !names.insert((&folder.parent, folder.name.to_lowercase()))
                || folder.members.len() > LIMIT
            {
                return false;
            }
            let mut members = HashSet::new();
            if !folder
                .members
                .iter()
                .all(|id| known.contains(id) && members.insert(id))
            {
                return false;
            }
            let mut current = folder;
            for _ in 0..4 {
                if current.parent.is_empty() {
                    return true;
                }
                let Some(parent) = self.folders.iter().find(|f| f.id == current.parent) else {
                    return false;
                };
                current = parent;
            }
            false
        })
    }
    fn unfile(&mut self, id: &str) {
        for f in &mut self.folders {
            f.members.retain(|m| m != id);
        }
    }
}

fn kind(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp4" | "mov" | "m4v" | "webm" => Some("video"),
        "gif" => Some("gif"),
        "m4a" | "mp3" | "wav" | "flac" => Some("sound"),
        _ => None,
    }
}

// Check each parent before descending. A junction in a previously local
// directory must not silently turn a refresh into a network file access.
fn regular_path(path: &Path) -> io::Result<()> {
    if !disk::local(path)
        || path
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    for part in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let meta = fs::symlink_metadata(part)?;
        #[cfg(windows)]
        let redirected = std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0;
        #[cfg(not(windows))]
        let redirected = meta.is_symlink();
        if redirected {
            return Err(io::ErrorKind::InvalidInput.into());
        }
    }
    Ok(())
}

pub(crate) fn stamp(path: &Path) -> io::Result<Stamp> {
    regular_path(path)?;
    let file = File::open(path)?;
    file_stamp(&file)
}

pub(crate) fn file_stamp(file: &File) -> io::Result<Stamp> {
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > 8 * 1024 * 1024 * 1024 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(Stamp {
        bytes: meta.len(),
        modified: meta.modified()?,
        identity: platform::identity(file)?,
    })
}

impl Clip {
    fn status(&self) -> &'static str {
        // An unplugged drive hides its own clips. The rest of the library stays usable.
        if !disk::local(&self.path) {
            return "missing";
        }
        match stamp(&self.path) {
            Ok(current) if current == self.stamp => "ready",
            Err(e) if e.kind() == io::ErrorKind::NotFound => "missing",
            _ => "changed",
        }
    }

    fn entry(&self) -> Entry {
        let kind = kind(&self.path).expect("validated clip");
        let mut labels = vec![kind];
        if kind != "sound" {
            labels.push(match self.width.cmp(&self.height) {
                std::cmp::Ordering::Less => "portrait",
                std::cmp::Ordering::Greater => "landscape",
                std::cmp::Ordering::Equal => "square",
            });
        }
        if self.duration_ms <= 60_000 {
            labels.push("short");
        }
        Entry {
            id: self.id.clone(),
            filename: self
                .path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            duration_ms: self.duration_ms,
            width: self.width,
            height: self.height,
            size_bytes: self.stamp.bytes,
            added_ms: self.added_ms,
            favorite: self.favorite,
            kind,
            labels,
            status: self.status(),
        }
    }
}

fn identifier() -> String {
    format!(
        "{:016x}{:016x}",
        RandomState::new().hash_one("clip"),
        RandomState::new().hash_one("library")
    )
}

pub struct Library {
    directory: PathBuf,
    gate: Mutex<()>,
    forgotten: Mutex<Vec<Forgotten>>,
}

impl Library {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            gate: Mutex::new(()),
            forgotten: Mutex::default(),
        }
    }

    fn read_index(&self) -> Result<Vec<u8>, String> {
        let path = self.directory.join(INDEX);
        match regular_path(&path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(UNAVAILABLE.into()),
            Ok(()) => (),
        }
        let mut data = Vec::new();
        File::open(path)
            .and_then(|f| f.take(INDEX_BYTES + 1).read_to_end(&mut data))
            .map_err(|_| UNAVAILABLE)?;
        if data.is_empty() || data.len() as u64 > INDEX_BYTES {
            return Err(UNAVAILABLE.into());
        }
        Ok(data)
    }

    fn decode(data: &mut [u8]) -> Result<Catalog, String> {
        if data.is_empty() {
            return Ok(Catalog::default());
        }
        let clear = platform::protect(data, false).ok_or(UNAVAILABLE)?;
        let catalog: Catalog = if clear.first() == Some(&b'[') {
            Catalog {
                clips: serde_json::from_slice(&clear).map_err(|_| UNAVAILABLE)?,
                folders: vec![],
            }
        } else {
            serde_json::from_slice(&clear).map_err(|_| UNAVAILABLE)?
        };
        if catalog.clips.len() > LIMIT
            || !catalog.valid_folders()
            || catalog
                .clips
                .iter()
                .any(|c| kind(&c.path).is_none() || !disk::drive_path(&c.path))
        {
            return Err(UNAVAILABLE.into());
        }
        Ok(catalog)
    }

    fn load(&self) -> Result<Catalog, String> {
        Self::decode(&mut self.read_index()?)
    }

    fn save(&self, catalog: &Catalog, original: &[u8]) -> Result<(), String> {
        // Preserve the old representation when no folders exist.
        let mut json = if catalog.folders.is_empty() {
            serde_json::to_vec(&catalog.clips)
        } else {
            serde_json::to_vec(catalog)
        }
        .map_err(|_| SAVE)?;
        let data = platform::protect(&mut json, true).ok_or(SAVE)?;
        if data.len() as u64 > INDEX_BYTES {
            return Err(SAVE.into());
        }
        fs::create_dir_all(&self.directory)
            .and_then(|_| regular_path(&self.directory))
            .map_err(|_| SAVE)?;
        let temp = self.directory.join(format!("{}.tmp", identifier()));
        let mut file = File::create_new(&temp).map_err(|_| SAVE)?;
        let result = file.write_all(&data).and_then(|_| file.sync_all());
        drop(file);
        result
            .and_then(|_| {
                let index = self.directory.join(INDEX);
                if original.is_empty() {
                    // First publication must never replace a file created during Add.
                    disk::publish(&temp, &index).map_err(|_| io::ErrorKind::AlreadyExists.into())
                } else if self.read_index().is_ok_and(|current| current == original) {
                    fs::rename(&temp, index)
                } else {
                    Err(io::ErrorKind::InvalidData.into())
                }
            })
            .map_err(|_| {
                let _ = fs::remove_file(temp);
                SAVE.to_owned()
            })
    }

    fn edit<T>(&self, change: impl FnOnce(&mut Catalog) -> Result<T, String>) -> Result<T, String> {
        let _guard = self.gate.lock().map_err(|_| SAVE)?;
        let original = self.read_index()?;
        let mut clips = Self::decode(&mut original.clone())?;
        let result = change(&mut clips)?;
        self.save(&clips, &original)?;
        Ok(result)
    }

    pub fn add(
        &self,
        path: &Path,
        duration_ms: u64,
        width: u32,
        height: u32,
    ) -> Result<Entry, String> {
        // Sound has no picture size. Everything else must have one.
        let sized = match kind(path).ok_or(INVALID)? {
            "sound" => width == 0 && height == 0,
            _ => width > 0 && height > 0,
        };
        if !sized || duration_ms == 0 {
            return Err(INVALID.into());
        }
        // Remember where the file really is, so a folder that Windows redirects
        // to another drive works. A redirect to a network drive is still refused.
        let path = path.canonicalize().map_err(|_| INVALID)?;
        regular_path(&path).map_err(|_| INVALID)?;
        kind(&path).ok_or(INVALID)?;
        self.edit(|catalog| {
            let stamp = stamp(&path).map_err(|_| INVALID)?;
            let mut id = identifier();
            let mut favorite = false;
            if let Some(i) = catalog.clips.iter().position(|c| c.path == path) {
                let old = catalog.clips.remove(i);
                if old.stamp == stamp {
                    id = old.id;
                    favorite = old.favorite;
                } else {
                    catalog.unfile(&old.id);
                }
            }
            let clips = &mut catalog.clips;
            if clips.len() >= LIMIT {
                return Err("Library full. Remove a clip from the library first.".into());
            }
            let added_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| SAVE)?
                .as_millis() as u64;
            clips.insert(
                0,
                Clip {
                    id,
                    path,
                    stamp,
                    duration_ms,
                    width,
                    height,
                    added_ms,
                    favorite,
                },
            );
            Ok(clips[0].entry())
        })
    }

    /// Start again when the list can't be read. The old list is renamed, never
    /// deleted, and a list that can be read is left as it is.
    pub fn restart(&self) -> Result<(), String> {
        let _guard = self.gate.lock().map_err(|_| SAVE)?;
        if self.load().is_ok() {
            return Ok(());
        }
        let index = self.directory.join(INDEX);
        regular_path(&index).map_err(|_| SAVE)?;
        (0..100)
            .map(|n| self.directory.join(format!("clips-v1.unreadable-{n}.bin")))
            .find(|kept| disk::publish(&index, kept).is_ok())
            .map(|_| ())
            .ok_or_else(|| SAVE.into())
    }

    pub fn list(&self) -> Result<Vec<Entry>, String> {
        Ok(self.load()?.clips.iter().map(Clip::entry).collect())
    }

    pub fn folders(&self) -> Result<Vec<Folder>, String> {
        Ok(self.load()?.folders)
    }

    pub fn organize(&self, previous: Vec<Folder>, next: Vec<Folder>) -> Result<(), String> {
        self.edit(|catalog| {
            if catalog.folders != previous {
                return Err("The folders changed. Reopen the library and try again.".into());
            }
            catalog.folders = next;
            if !catalog.valid_folders() {
                return Err("Check the folder name and selected clips. Reopen the library if a clip changed.".into());
            }
            Ok(())
        })
    }

    pub fn favorite(&self, ids: &[String], enabled: bool) -> Result<(), String> {
        self.edit(|catalog| {
            for id in ids {
                catalog
                    .clips
                    .iter_mut()
                    .find(|c| c.id == *id)
                    .ok_or(UNKNOWN)?
                    .favorite = enabled;
            }
            Ok(())
        })
    }

    /// Take clips off the list. The files stay, and the last removal can be undone until the app closes.
    pub fn forget(&self, ids: &[String]) -> Result<(), String> {
        let gone = self.edit(|catalog| {
            let mut gone = Vec::new();
            for id in ids {
                let at = catalog
                    .clips
                    .iter()
                    .position(|c| c.id == *id)
                    .ok_or(UNKNOWN)?;
                let folders = catalog
                    .folders
                    .iter()
                    .filter(|f| f.members.contains(id))
                    .map(|f| f.id.clone())
                    .collect();
                gone.push(Forgotten {
                    at,
                    clip: catalog.clips.remove(at),
                    folders,
                });
                catalog.unfile(id);
            }
            Ok(gone)
        })?;
        *self.forgotten.lock().map_err(|_| SAVE)? = gone;
        Ok(())
    }

    /// Undo the last removal: the same places, folders and stars. A file that was added again since
    /// then keeps its new entry.
    pub fn restore(&self) -> Result<(), String> {
        let mut forgotten = self.forgotten.lock().map_err(|_| SAVE)?;
        self.edit(|catalog| {
            for gone in forgotten.iter().rev() {
                if catalog.clips.len() >= LIMIT {
                    return Err("Library full. Remove a clip from the library first.".into());
                }
                if catalog.clips.iter().any(|c| c.path == gone.clip.path) {
                    continue;
                }
                let at = gone.at.min(catalog.clips.len());
                catalog.clips.insert(at, gone.clip.clone());
                for folder in &mut catalog.folders {
                    if gone.folders.contains(&folder.id) {
                        folder.members.push(gone.clip.id.clone());
                    }
                }
            }
            Ok(())
        })?;
        forgotten.clear();
        Ok(())
    }

    /// Rename the file itself, in the folder it is in. This never replaces another file.
    pub fn rename(&self, id: &str, name: &str) -> Result<Renamed, String> {
        const BUSY: &str =
            "Couldn’t rename this file. Close it in the trimmer and in other apps, then try again.";
        const TAKEN: &str = "Another file in that folder already has this name.";
        let name = file_name(name)?;
        let mut moved = None;
        let done = self.edit(|catalog| {
            let at = catalog
                .clips
                .iter()
                .position(|c| c.id == id)
                .ok_or(UNKNOWN)?;
            let clip = &catalog.clips[at];
            if clip.status() != "ready" {
                return Err("This file was moved or changed. Choose it again to add it.".into());
            }
            let from = clip.path.clone();
            let kept = from.extension().unwrap_or_default().to_string_lossy();
            let to = from.with_file_name(format!("{name}.{kept}"));
            if to != from {
                let same =
                    to.to_string_lossy().to_lowercase() == from.to_string_lossy().to_lowercase();
                if !same && to.try_exists().unwrap_or(true)
                    || catalog.clips.iter().any(|c| c.path == to)
                {
                    return Err(TAKEN.into());
                }
                disk::publish(&from, &to).map_err(|_| BUSY)?;
                moved = Some((from.clone(), to.clone()));
                if stamp(&to).ok().as_ref() != Some(&clip.stamp) {
                    return Err(BUSY.into());
                }
                catalog.clips[at].path = to.clone();
            }
            let clip = &catalog.clips[at];
            Ok(Renamed {
                from,
                to,
                entry: clip.entry(),
            })
        });
        // The list and the file must agree. If the list couldn't be saved, the file gets its old name back.
        if done.is_err()
            && let Some((from, to)) = moved
        {
            let _ = disk::publish(&to, &from);
        }
        done
    }

    pub fn open(&self, id: &str) -> Result<(Entry, PathBuf, File), String> {
        let clip = self
            .load()?
            .clips
            .into_iter()
            .find(|c| c.id == id)
            .ok_or(UNKNOWN)?;
        match clip.status() {
            "ready" => {
                let file = pin(&clip.path, &clip.stamp)?;
                Ok((clip.entry(), clip.path, file))
            }
            "missing" => Err("File missing. Choose it again to add it.".into()),
            _ => Err("This file changed or can’t be opened. Choose it again to add it.".into()),
        }
    }

    #[cfg(test)]
    pub fn resolve(&self, id: &str) -> Result<PathBuf, String> {
        self.open(id).map(|(_, path, _)| path)
    }
}

/// Revalidate the open file object. Hold it against replacement or writing
/// while copying a reference, making a thumbnail, or handing it to Tiltup.
pub(crate) fn pin(path: &Path, expected: &Stamp) -> Result<File, String> {
    const CHANGED: &str = "The file changed or is busy. Open it again before continuing.";
    regular_path(path).map_err(|_| CHANGED)?;
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1).custom_flags(0x00200000); // FILE_SHARE_READ, OPEN_REPARSE_POINT
    }
    let file = options.open(path).map_err(|_| CHANGED)?;
    if file_stamp(&file).map_err(|_| CHANGED)? != *expected {
        return Err(CHANGED.into());
    }
    Ok(file)
}

#[cfg(windows)]
mod platform {
    use std::{ffi::c_void, fs::File, io, os::windows::io::AsRawHandle, ptr};

    #[repr(C)]
    struct Blob {
        len: u32,
        data: *mut u8,
    }

    #[repr(C)]
    #[derive(Default)]
    struct FileInfo {
        attributes: u32,
        created: [u32; 2],
        accessed: [u32; 2],
        written: [u32; 2],
        volume: u32,
        size: [u32; 2],
        links: u32,
        index_high: u32,
        index_low: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandle(handle: *mut c_void, info: *mut FileInfo) -> i32;
        fn LocalFree(data: *mut u8) -> *mut u8;
    }

    #[link(name = "crypt32")]
    unsafe extern "system" {
        fn CryptProtectData(
            input: *const Blob,
            description: *const u16,
            entropy: *const Blob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            output: *mut Blob,
        ) -> i32;
        fn CryptUnprotectData(
            input: *const Blob,
            description: *mut *mut u16,
            entropy: *const Blob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            output: *mut Blob,
        ) -> i32;
    }

    pub fn identity(file: &File) -> io::Result<[u64; 4]> {
        let mut info = FileInfo::default();
        // SAFETY: the file owns the handle and the C output struct lives through this call.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok([
            info.volume.into(),
            (u64::from(info.index_high) << 32) | u64::from(info.index_low),
            info.created[0].into(),
            info.created[1].into(),
        ])
    }

    // Current-user DPAPI. Domain separation prevents unrelated DPAPI data
    // from being accepted here. Never prompt for another account's keys.
    pub fn protect(bytes: &mut [u8], encrypt: bool) -> Option<Vec<u8>> {
        let mut context = *b"Momentsnip/Desktop/Library/v1";
        let entropy = Blob {
            len: context.len() as u32,
            data: context.as_mut_ptr(),
        };
        let input = Blob {
            len: bytes.len().try_into().ok()?,
            data: bytes.as_mut_ptr(),
        };
        let mut output = Blob {
            len: 0,
            data: ptr::null_mut(),
        };
        // SAFETY: both input slices and output descriptor outlive this call.
        // Success returns a LocalAlloc buffer, copied then freed exactly once.
        unsafe {
            let ok = if encrypt {
                CryptProtectData(
                    &input,
                    ptr::null(),
                    &entropy,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    1,
                    &mut output,
                )
            } else {
                CryptUnprotectData(
                    &input,
                    ptr::null_mut(),
                    &entropy,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    1,
                    &mut output,
                )
            };
            if ok == 0 || output.data.is_null() {
                return None;
            }
            let result = std::slice::from_raw_parts(output.data, output.len as usize).to_vec();
            LocalFree(output.data);
            Some(result)
        }
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn identity(_: &std::fs::File) -> std::io::Result<[u64; 4]> {
        Err(std::io::ErrorKind::Unsupported.into())
    }
    pub fn protect(_: &mut [u8], _: bool) -> Option<Vec<u8>> {
        None
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("catalog-test-{}", identifier()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn library(&self) -> Library {
            Library::new(self.0.join("private"))
        }
        fn file(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            fs::write(&path, b"fixture").unwrap();
            path
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn persistence_order_labels_and_forget() {
        let dir = Fixture::new();
        let first = dir.file("first.webm");
        let second = dir.file("second.GIF");
        let lib = dir.library();
        assert!(lib.list().unwrap().is_empty());
        let id = lib.add(&first, 60_001, 1280, 720).unwrap().id;
        lib.favorite(std::slice::from_ref(&id), true).unwrap();
        assert_eq!(lib.add(&first, 60_001, 1280, 720).unwrap().id, id);
        let gif = lib.add(&second, 60_000, 360, 640).unwrap();
        let reopened = dir.library();
        let entries = reopened.list().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, gif.id);
        assert_eq!(entries[0].labels, ["gif", "portrait", "short"]);
        assert_eq!(entries[1].labels, ["video", "landscape"]);
        assert!(entries[1].favorite);
        assert_eq!(
            reopened.resolve(&id).unwrap(),
            first.canonicalize().unwrap()
        );
        let json = serde_json::to_string(&entries).unwrap();
        assert!(!json.contains("catalog-test-"));
        assert!(json.contains("durationMs"));
        reopened.forget(std::slice::from_ref(&id)).unwrap();
        assert!(reopened.resolve(&id).is_err());
        assert!(first.exists());
        // Undo puts it back where it was, still a favorite, and only once.
        reopened.restore().unwrap();
        let entries = dir.library().list().unwrap();
        assert_eq!(entries[1].id, id);
        assert!(entries[1].favorite);
        reopened.restore().unwrap();
        assert_eq!(reopened.list().unwrap().len(), 2);
    }

    #[test]
    fn undo_returns_folders_and_leaves_a_file_added_again() {
        let dir = Fixture::new();
        let lib = dir.library();
        let mut ids: Vec<_> = ["a.mp4", "b.mp4", "c.mp4"]
            .iter()
            .map(|name| lib.add(&dir.file(name), 1000, 1280, 720).unwrap().id)
            .collect();
        ids.reverse();
        let folder = Folder {
            id: "1".repeat(32),
            name: "Travel".into(),
            parent: String::new(),
            members: ids.clone(),
        };
        lib.organize(vec![], vec![folder]).unwrap();
        lib.forget(&ids[..2]).unwrap();
        assert_eq!(lib.folders().unwrap()[0].members, ids[2..]);
        lib.restore().unwrap();
        let now: Vec<_> = lib.list().unwrap().into_iter().map(|e| e.id).collect();
        assert_eq!(now, ids);
        assert_eq!(lib.folders().unwrap()[0].members.len(), 3);
        // Added again by hand before the undo: the new entry stays, and there is no second one.
        lib.forget(&ids[..1]).unwrap();
        let again = lib.add(&dir.0.join("c.mp4"), 1000, 1280, 720).unwrap().id;
        lib.restore().unwrap();
        let now: Vec<_> = lib.list().unwrap().into_iter().map(|e| e.id).collect();
        assert_eq!(now.len(), 3);
        assert_eq!(now[0], again);
        // One unknown clip stops the whole batch.
        assert!(lib.forget(&[ids[1].clone(), "nope".into()]).is_err());
        assert_eq!(lib.list().unwrap().len(), 3);
    }

    #[cfg(windows)]
    #[test]
    fn rename_moves_the_file_and_never_replaces_one() {
        let dir = Fixture::new();
        let lib = dir.library();
        let first = dir.file("first.mp4");
        let other = dir.file("other.mp4");
        let id = lib.add(&first, 1000, 1280, 720).unwrap().id;
        lib.favorite(std::slice::from_ref(&id), true).unwrap();
        for bad in [
            "",
            "  ",
            "a/b",
            "a\\b",
            "a:b",
            "nul",
            "COM1.x",
            "end.",
            "x\u{202e}y",
        ] {
            assert!(lib.rename(&id, bad).is_err(), "{bad:?}");
        }
        assert!(lib.rename(&id, "other").is_err());
        assert!(first.exists() && other.exists());
        let done = lib.rename(&id, " Night tide 流星 ").unwrap();
        assert_eq!(done.entry.filename, "Night tide 流星.mp4");
        assert!(done.entry.favorite && done.entry.status == "ready");
        assert!(!first.exists() && done.to.exists());
        // Only the capitals change.
        let done = lib.rename(&id, "NIGHT tide 流星").unwrap();
        assert_eq!(done.entry.filename, "NIGHT tide 流星.mp4");
        assert_eq!(lib.resolve(&id).unwrap(), done.to);
        // A file someone is reading keeps its name.
        let held = pin(&done.to, &stamp(&done.to).unwrap()).unwrap();
        assert!(lib.rename(&id, "later").is_err());
        drop(held);
        assert_eq!(dir.library().resolve(&id).unwrap(), done.to);
        assert!(lib.rename(&id, "later").is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn an_unplugged_drive_only_hides_its_own_clips() {
        let dir = Fixture::new();
        let lib = dir.library();
        let kept = lib.add(&dir.file("kept.mp4"), 9_000, 1280, 720).unwrap().id;
        let away = lib.add(&dir.file("away.mp4"), 9_000, 1280, 720).unwrap().id;
        let gone = ('D'..='Z')
            .map(|letter| PathBuf::from(format!(r"{letter}:\Clips\away.mp4")))
            .find(|path| !disk::local(path))
            .expect("one free drive letter");
        lib.edit(|catalog| {
            let clip = catalog.clips.iter_mut().find(|c| c.id == away).unwrap();
            clip.path = gone;
            Ok(())
        })
        .unwrap();
        let entries = dir.library().list().unwrap();
        let status = |id: &str| entries.iter().find(|e| e.id == id).unwrap().status;
        assert_eq!(status(&kept), "ready");
        assert_eq!(status(&away), "missing");
        assert!(lib.resolve(&kept).is_ok());
        assert!(lib.resolve(&away).is_err());
        // Edits still work, and a network path is still refused outright.
        lib.favorite(std::slice::from_ref(&away), true).unwrap();
        lib.edit(|catalog| {
            catalog.clips[0].path = r"\\server\share\away.mp4".into();
            Ok(())
        })
        .unwrap();
        assert!(dir.library().list().is_err());
    }

    #[test]
    fn sound_is_kept_without_a_shape() {
        let dir = Fixture::new();
        let lib = dir.library();
        lib.add(&dir.file("walk.M4A"), 90_000, 0, 0).unwrap();
        lib.add(&dir.file("walk.mp3"), 9_000, 0, 0).unwrap();
        let entries = dir.library().list().unwrap();
        assert_eq!(entries[0].labels, ["sound", "short"]);
        assert_eq!(entries[1].labels, ["sound"]);
        assert_eq!(entries[1].kind, "sound");
    }

    #[test]
    fn changed_missing_and_replaced() {
        let dir = Fixture::new();
        let path = dir.file("test.mp4");
        let lib = dir.library();
        let id = lib.add(&path, 1, 2, 2).unwrap().id;
        let modified = path.metadata().unwrap().modified().unwrap();
        fs::rename(&path, dir.0.join("moved.mp4")).unwrap();
        assert_eq!(lib.list().unwrap()[0].status, "missing");
        assert!(lib.resolve(&id).is_err());
        dir.file("test.mp4");
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert_eq!(lib.list().unwrap()[0].status, "changed");
        assert!(lib.resolve(&id).is_err());
        let new_id = lib.add(&path, 1, 2, 2).unwrap().id;
        assert_ne!(new_id, id);
        assert!(lib.resolve(&id).is_err());
        fs::write(&path, b"changed size").unwrap();
        assert!(lib.resolve(&new_id).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_redirected_folder_is_remembered_by_its_real_place() {
        let dir = Fixture::new();
        let real = dir.0.join("real");
        fs::create_dir(&real).unwrap();
        fs::write(real.join("a.mp4"), b"fixture").unwrap();
        let link = dir.0.join("link");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([&link, &real])
            .output()
            .unwrap();
        assert!(made.status.success());
        let lib = dir.library();
        let id = lib.add(&link.join("a.mp4"), 10, 2, 2).unwrap().id;
        assert_eq!(
            lib.resolve(&id).unwrap(),
            real.join("a.mp4").canonicalize().unwrap()
        );
        fs::remove_dir(&link).unwrap();
        assert_eq!(lib.list().unwrap()[0].status, "ready");
    }

    #[test]
    fn invalid_index_never_overwritten() {
        let dir = Fixture::new();
        let lib = dir.library();
        let path = dir.file("fixture.mp4");
        let id = lib.add(&path, 10, 1, 2).unwrap().id;
        let index = lib.directory.join(INDEX);
        let mut data = fs::read(&index).unwrap();
        assert!(!String::from_utf8_lossy(&data).contains("fixture.mp4"));
        let last = data.len() - 1;
        data[last] ^= 1;
        fs::write(&index, &data).unwrap();
        assert!(lib.resolve(&id).is_err());
        assert!(lib.add(&path, 10, 1, 2).is_err());
        assert_eq!(data, fs::read(&index).unwrap());
        fs::write(&index, vec![0; INDEX_BYTES as usize + 1]).unwrap();
        assert!(lib.list().is_err());
        // Starting again keeps every unreadable list, and leaves a good one alone.
        fs::write(&index, &data).unwrap();
        lib.restart().unwrap();
        assert!(lib.list().unwrap().is_empty());
        assert_eq!(
            fs::read(lib.directory.join("clips-v1.unreadable-0.bin")).unwrap(),
            data
        );
        lib.add(&path, 10, 1, 2).unwrap();
        lib.restart().unwrap();
        assert_eq!(lib.list().unwrap().len(), 1);
        fs::write(&index, b"broken").unwrap();
        lib.restart().unwrap();
        assert_eq!(
            fs::read(lib.directory.join("clips-v1.unreadable-1.bin")).unwrap(),
            b"broken"
        );
    }

    #[test]
    fn folders_survive_v1_upgrade_and_follow_clip_identity() {
        let dir = Fixture::new();
        let lib = dir.library();
        let path = dir.file("sky.mp4");
        let id = lib.add(&path, 8000, 1280, 720).unwrap().id;
        lib.favorite(std::slice::from_ref(&id), true).unwrap();
        let root = Folder {
            id: identifier(),
            name: "Work".into(),
            parent: String::new(),
            members: vec![id.clone()],
        };
        let child = Folder {
            id: identifier(),
            name: "Picks".into(),
            parent: root.id.clone(),
            members: vec![id.clone()],
        };
        let folders = vec![root, child];
        lib.organize(vec![], folders.clone()).unwrap();
        assert!(lib.organize(vec![], vec![]).is_err());
        let lib = dir.library();
        assert_eq!(lib.add(&path, 8000, 1280, 720).unwrap().id, id);
        assert!(lib.list().unwrap()[0].favorite);
        assert_eq!(lib.folders().unwrap(), folders);
        assert!(!String::from_utf8_lossy(&lib.read_index().unwrap()).contains("Picks"));
        fs::write(&path, "replacement bytes").unwrap();
        let fresh = lib.add(&path, 9000, 1280, 720).unwrap().id;
        assert_ne!(id, fresh);
        let mut empty = folders.clone();
        for item in &mut empty {
            item.members.clear();
        }
        assert_eq!(lib.folders().unwrap(), empty);
        let mut next = empty.clone();
        next[0].members.push(fresh.clone());
        lib.organize(empty.clone(), next).unwrap();
        lib.forget(std::slice::from_ref(&fresh)).unwrap();
        assert_eq!(lib.folders().unwrap(), empty);
        assert!(path.exists());
    }

    #[test]
    fn invalid_folder_batches_never_overwrite_the_library() {
        let dir = Fixture::new();
        let lib = dir.library();
        let clip = lib.add(&dir.file("first.mp4"), 8000, 1280, 720).unwrap().id;
        let base = Folder {
            id: identifier(),
            name: "Selects".into(),
            parent: String::new(),
            members: vec![clip.clone()],
        };
        let before = lib.read_index().unwrap();
        for invalid in [
            Folder {
                name: "../other".into(),
                ..base.clone()
            },
            Folder {
                parent: base.id.clone(),
                ..base.clone()
            },
            Folder {
                members: vec![identifier()],
                ..base.clone()
            },
            Folder {
                members: vec![clip.clone(), clip],
                ..base.clone()
            },
            Folder {
                name: "xy\u{202e}mp4".into(),
                ..base.clone()
            },
        ] {
            assert!(lib.organize(vec![], vec![invalid]).is_err());
        }
        assert!(
            lib.organize(
                vec![],
                vec![
                    base.clone(),
                    Folder {
                        id: identifier(),
                        name: "SELECTS".into(),
                        ..base
                    }
                ]
            )
            .is_err()
        );
        assert_eq!(lib.read_index().unwrap(), before);
    }

    #[test]
    fn conflicting_index_is_preserved() {
        let dir = Fixture::new();
        let lib = dir.library();
        fs::create_dir(&lib.directory).unwrap();
        let index = lib.directory.join(INDEX);
        fs::write(&index, b"other file").unwrap();
        assert!(lib.save(&Catalog::default(), &[]).is_err());
        assert!(lib.save(&Catalog::default(), b"previous index").is_err());
        assert_eq!(fs::read(index).unwrap(), b"other file");
    }

    #[test]
    fn refuse_unrecognized_inputs() {
        let dir = Fixture::new();
        let lib = dir.library();
        assert!(lib.add(&dir.file("file.txt"), 1, 1, 1).is_err());
        assert!(lib.add(&dir.file("file.mp4"), 0, 1, 1).is_err());
        assert!(lib.add(&dir.file("file.mp4"), 1, 0, 0).is_err());
        assert!(lib.add(&dir.file("file.m4a"), 1, 1, 1).is_err());
        assert!(lib.resolve("..\\file.mp4").is_err());
        assert!(lib.forget(&["unknown".into()]).is_err());
        assert!(!lib.directory.exists());
    }
}

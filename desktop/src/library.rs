//! Only native-picked, verified sample or successfully exported media can be added. Paths stay
//! inside a Windows user-protected index. An IPC id is never a path component.
use crate::engine::disk;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    hash::{BuildHasher, RandomState},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

const INDEX: &str = "clips-v1.bin";
// An older copy of the app can’t read a list with a picture in it. So the first picture starts this
// list, and the older one stays as it was for that copy.
const PICTURES: &str = "clips-v2.bin";
const LIMIT: usize = 500;
// Beside the index, never in it: an older copy of the app must still read the index.
const CHROME: &str = "chrome-v1.bin";
// Which site a clip came from, by its id. Also beside the index, for the same reason.
const PLACES: &str = "sites-v1.bin";
/// The only names a clip’s site can have, and the addresses they stand for. No link is ever kept.
const SITES: [(&str, &[&str]); 8] = [
    ("YouTube", &["youtube.com", "youtu.be"]),
    ("Twitch", &["twitch.tv"]),
    ("Kick", &["kick.com"]),
    ("X", &["x.com", "twitter.com"]),
    ("Instagram", &["instagram.com"]),
    ("TikTok", &["tiktok.com"]),
    ("Reddit", &["reddit.com", "redd.it"]),
    ("Vimeo", &["vimeo.com"]),
];
const INDEX_BYTES: u64 = 2 * 1024 * 1024;
const UNAVAILABLE: &str = "Couldn’t read the local clip library. Your files are unchanged.";
const SAVE: &str = "Couldn’t save the local clip library. Your files are unchanged.";
const UNKNOWN: &str = "This clip is no longer in the library.";
const INVALID: &str = "Choose a local video, GIF, sound file or picture up to 8 GB.";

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
    /// Only for a missing file: the name of the folder it was in, never the whole path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// The site it came from, when that is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site: Option<&'static str>,
}

/// The site a link belongs to, by name.
pub fn site_of(link: &str) -> Option<&'static str> {
    let host = link
        .strip_prefix("https://")?
        .split(['/', '?', '#'])
        .next()?;
    let of = |home: &&str| {
        host.strip_suffix(*home)
            .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
    };
    SITES
        .iter()
        .find(|(_, homes)| homes.iter().any(of))
        .map(|(name, _)| *name)
}

/// A site named from outside, by its name or its address (`twitch.tv`), as one of ours or not at all.
pub fn site_named(name: &str) -> Option<&'static str> {
    SITES
        .iter()
        .find(|(site, homes)| *site == name || homes.contains(&name))
        .map(|(site, _)| *site)
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct Stamp {
    pub(crate) bytes: u64,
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

/// What to do with the clips Chrome sends.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Chrome {
    keep: bool,
    /// Files that were taken off the list. Opening one again doesn't put it back.
    removed: Vec<Stamp>,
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
pub(crate) fn file_name(name: &str) -> Result<&str, String> {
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
        "png" | "jpg" | "jpeg" | "webp" => Some("picture"),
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
        let status = self.status();
        let folder = (status == "missing").then(|| self.path.parent()?.file_name());
        let mut labels = vec![kind];
        if kind != "sound" {
            labels.push(match self.width.cmp(&self.height) {
                std::cmp::Ordering::Less => "portrait",
                std::cmp::Ordering::Greater => "landscape",
                std::cmp::Ordering::Equal => "square",
            });
        }
        if kind != "picture" && self.duration_ms <= 60_000 {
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
            status,
            folder: folder.flatten().map(|n| n.to_string_lossy().into_owned()),
            site: None,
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
    /// Each removal since the app opened, newest last.
    forgotten: Mutex<Vec<Vec<Forgotten>>>,
    chrome: Mutex<()>,
    places: Mutex<()>,
}

impl Library {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            gate: Mutex::new(()),
            forgotten: Mutex::default(),
            chrome: Mutex::new(()),
            places: Mutex::new(()),
        }
    }

    /// The list in use. One that can't be reached is still the one in use, so nothing starts again beside it.
    fn index(&self) -> PathBuf {
        let newer = self.directory.join(PICTURES);
        match regular_path(&newer) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => self.directory.join(INDEX),
            _ => newer,
        }
    }

    fn read_index(&self) -> Result<Vec<u8>, String> {
        let path = self.index();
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
                let used = self.index();
                let index = if catalog
                    .clips
                    .iter()
                    .any(|c| kind(&c.path) == Some("picture"))
                {
                    self.directory.join(PICTURES)
                } else {
                    used.clone()
                };
                let same = original.is_empty()
                    || self.read_index().is_ok_and(|current| current == original);
                if same && (original.is_empty() || index != used) {
                    // A first list must never replace a file created during Add.
                    disk::publish(&temp, &index).map_err(|_| io::ErrorKind::AlreadyExists.into())
                } else if same {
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

    /// Chrome's saves are added without the window, by a second process. This keeps the two from writing at once.
    /// Windows lets go of it when a process ends. Where it can't be had, the check before each write still holds.
    fn alone(&self) -> Option<File> {
        let _ = fs::create_dir_all(self.directory.parent()?);
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.directory.with_extension("lock"))
            .ok()?;
        file.lock().ok()?;
        Some(file)
    }

    fn edit<T>(&self, change: impl FnOnce(&mut Catalog) -> Result<T, String>) -> Result<T, String> {
        let _guard = self.gate.lock().map_err(|_| SAVE)?;
        let _alone = self.alone();
        let original = self.read_index()?;
        let mut clips = Self::decode(&mut original.clone())?;
        let result = change(&mut clips)?;
        self.save(&clips, &original)?;
        Ok(result)
    }

    fn read_chrome(&self) -> Chrome {
        let path = self.directory.join(CHROME);
        let fresh = Chrome {
            keep: true,
            removed: Vec::new(),
        };
        if matches!(regular_path(&path), Err(e) if e.kind() == io::ErrorKind::NotFound) {
            return fresh;
        }
        // A choice that can't be read may have been no, so nothing is added.
        regular_path(&path)
            .ok()
            .and_then(|_| File::open(&path).ok())
            .and_then(|file| {
                let mut data = Vec::new();
                file.take(INDEX_BYTES).read_to_end(&mut data).ok()?;
                platform::protect(&mut data, false)
            })
            .and_then(|clear| serde_json::from_slice(&clear).ok())
            .unwrap_or(Chrome {
                keep: false,
                ..fresh
            })
    }

    fn change_chrome(&self, change: impl FnOnce(&mut Chrome)) -> Result<bool, String> {
        const FAILED: &str = "Couldn’t save this choice. Try again.";
        let _guard = self.chrome.lock().map_err(|_| FAILED)?;
        let _alone = self.alone();
        let mut chrome = self.read_chrome();
        change(&mut chrome);
        let extra = chrome.removed.len().saturating_sub(2 * LIMIT);
        chrome.removed.drain(..extra);
        let mut json = serde_json::to_vec(&chrome).map_err(|_| FAILED)?;
        self.write_beside(CHROME, &mut json)
            .ok_or_else(|| FAILED.to_owned())?;
        Ok(chrome.keep)
    }

    /// Write one of the small files kept beside the index, whole or not at all.
    fn write_beside(&self, name: &str, json: &mut [u8]) -> Option<()> {
        let data = platform::protect(json, true)?;
        let temp = self.directory.join(format!("{}.tmp", identifier()));
        fs::create_dir_all(&self.directory)
            .and_then(|_| regular_path(&self.directory))
            .and_then(|_| {
                let mut file = File::create_new(&temp)?;
                file.write_all(&data)?;
                file.sync_all()
            })
            .and_then(|_| fs::rename(&temp, self.directory.join(name)))
            .map_err(|_| {
                let _ = fs::remove_file(&temp);
            })
            .ok()
    }

    /// The site of each clip that has one. Nothing means the list is there but can’t be opened
    /// just now, so it mustn’t be written over. A damaged list starts again.
    fn read_sites(&self) -> Option<BTreeMap<String, String>> {
        let path = self.directory.join(PLACES);
        let mut data = Vec::new();
        match File::open(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Some(BTreeMap::new());
            }
            Err(_) => return None,
            Ok(file) => {
                regular_path(&path).ok()?;
                file.take(INDEX_BYTES).read_to_end(&mut data).ok()?;
            }
        }
        Some(
            platform::protect(&mut data, false)
                .and_then(|clear| serde_json::from_slice(&clear).ok())
                .unwrap_or_default(),
        )
    }

    /// The same for showing. A list that can’t be read only means no site is shown.
    pub(crate) fn sites(&self) -> BTreeMap<String, String> {
        self.read_sites().unwrap_or_default()
    }

    /// The site a clip came from.
    pub fn site(&self, id: &str) -> Option<&'static str> {
        site_named(self.sites().get(id)?)
    }

    /// Note the site a clip came from. The clip is already safe in the library, so failing
    /// here is never worth stopping anyone for. Clips that have gone are dropped from the notes.
    pub fn from_site(&self, id: &str, site: &'static str) {
        let Ok(_guard) = self.places.lock() else {
            return;
        };
        // Taken before the lock file, as in `restore`. The other way round, the two can wait for
        // each other forever.
        let forgotten = self.forgotten.lock().unwrap_or_else(|e| e.into_inner());
        let _alone = self.alone();
        let Some(mut sites) = self.read_sites() else {
            return;
        };
        if sites.get(id).is_some_and(|known| known == site) {
            return;
        }
        let Ok(catalog) = self.load() else { return };
        // A clip that was just taken off the list can still come back.
        sites.insert(id.to_owned(), site.to_owned());
        sites.retain(|id, _| {
            catalog.clips.iter().any(|clip| clip.id == *id)
                || forgotten.iter().flatten().any(|gone| gone.clip.id == *id)
        });
        if let Ok(mut json) = serde_json::to_vec(&sites) {
            self.write_beside(PLACES, &mut json);
        }
    }

    /// Whether clips opened from Chrome join the library.
    pub fn keeps_chrome(&self) -> bool {
        self.read_chrome().keep
    }

    pub fn keep_chrome(&self, keep: bool) -> Result<bool, String> {
        self.change_chrome(|chrome| chrome.keep = keep)
    }

    /// Add the clip Chrome sent, unless it's here already, the person took it off
    /// the list, or they don't want this. Nobody asked for it just now, so a clip
    /// that is here keeps its place.
    pub fn add_from_chrome(
        &self,
        path: &Path,
        stamp: &Stamp,
        duration_ms: u64,
        width: u32,
        height: u32,
    ) -> Result<Option<Entry>, String> {
        let chrome = self.read_chrome();
        if !chrome.keep
            || chrome.removed.contains(stamp)
            || self.load()?.clips.iter().any(|clip| clip.stamp == *stamp)
        {
            return Ok(None);
        }
        let _pin = pin(path, stamp)?;
        self.add(path, duration_ms, width, height).map(Some)
    }

    pub fn add(
        &self,
        path: &Path,
        duration_ms: u64,
        width: u32,
        height: u32,
    ) -> Result<Entry, String> {
        // Sound has no picture size and a picture has no length. Everything else must have both.
        let (sized, timed) = (width > 0 && height > 0, duration_ms > 0);
        let whole = match kind(path).ok_or(INVALID)? {
            "sound" => timed && width == 0 && height == 0,
            "picture" => sized && !timed,
            _ => sized && timed,
        };
        if !whole {
            return Err(INVALID.into());
        }
        // Remember where the file really is, so a folder that Windows redirects
        // to another drive works. A redirect to a network drive is still refused.
        let path = path.canonicalize().map_err(|_| INVALID)?;
        regular_path(&path).map_err(|_| INVALID)?;
        kind(&path).ok_or(INVALID)?;
        let mut added = None;
        let entry = self.edit(|catalog| {
            let stamp = stamp(&path).map_err(|_| INVALID)?;
            added = Some(stamp.clone());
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
        })?;
        // Adding it by hand takes back an earlier removal.
        if let Some(stamp) = added
            && self.read_chrome().removed.contains(&stamp)
        {
            let _ = self.change_chrome(|chrome| chrome.removed.retain(|gone| *gone != stamp));
        }
        Ok(entry)
    }

    /// Start again when the list can't be read. The old list is renamed, never
    /// deleted, and a list that can be read is left as it is.
    pub fn restart(&self) -> Result<(), String> {
        let _guard = self.gate.lock().map_err(|_| SAVE)?;
        let _alone = self.alone();
        // Under a list with pictures there can be an older one. It takes over if it can be read.
        while self.load().is_err() {
            let index = self.index();
            regular_path(&index).map_err(|_| SAVE)?;
            let name = index.file_stem().unwrap_or_default().to_string_lossy();
            (0..100)
                .map(|n| self.directory.join(format!("{name}.unreadable-{n}.bin")))
                .find(|kept| disk::publish(&index, kept).is_ok())
                .ok_or(SAVE)?;
        }
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<Entry>, String> {
        let clips = self.load()?.clips;
        let sites = self.sites();
        Ok(clips
            .iter()
            .map(|clip| Entry {
                site: sites.get(&clip.id).and_then(|name| site_named(name)),
                ..clip.entry()
            })
            .collect())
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

    /// Take clips off the list. The files stay, and each removal can be undone, newest first, until the app closes.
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
        // The list is saved. If this isn't, a clip Chrome sends again may come back.
        let _ = self.change_chrome(|chrome| {
            for Forgotten { clip, .. } in &gone {
                chrome.removed.retain(|old| *old != clip.stamp);
                chrome.removed.push(clip.stamp.clone());
            }
        });
        self.forgotten.lock().map_err(|_| SAVE)?.push(gone);
        Ok(())
    }

    /// Undo the last removal: the same places, folders and stars. A file that was added again since
    /// then keeps its new entry.
    pub fn restore(&self) -> Result<(), String> {
        let mut forgotten = self.forgotten.lock().map_err(|_| SAVE)?;
        self.edit(|catalog| {
            for gone in forgotten.last().into_iter().flatten().rev() {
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
        let back: Vec<_> = forgotten
            .pop()
            .into_iter()
            .flatten()
            .map(|gone| gone.clip.stamp)
            .collect();
        if !back.is_empty() {
            let _ = self.change_chrome(|chrome| chrome.removed.retain(|gone| !back.contains(gone)));
        }
        Ok(())
    }

    /// Rename the file itself, in the folder it is in. This never replaces another file.
    pub fn rename(&self, id: &str, name: &str) -> Result<Renamed, String> {
        const BUSY: &str =
            "Couldn’t rename this file. Close it in the trimmer and in other apps, then try again.";
        const TAKEN: &str = "Another file in that folder already has this name.";
        let name = file_name(name)?;
        // The file keeps its own ending. One typed here would only be added to the name.
        let typed = Path::new(name);
        let name = match typed.file_stem().and_then(|stem| stem.to_str()) {
            Some(stem) if kind(typed).is_some() => file_name(stem)?,
            _ => name,
        };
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

    /// The folder a missing file was in, or the nearest one above it that is still there.
    pub fn last_place(&self, id: &str) -> Result<PathBuf, String> {
        let catalog = self.load()?;
        let clip = catalog.clips.iter().find(|c| c.id == id).ok_or(UNKNOWN)?;
        Ok(clip
            .path
            .ancestors()
            .skip(1)
            .find(|p| disk::local(p) && p.is_dir())
            .unwrap_or(Path::new(""))
            .to_owned())
    }

    /// Point a missing clip at its file again. Its folders and star stay. Only the same file will do:
    /// the same kind and size, last changed at the same time. A copy on another drive keeps all three.
    pub fn relink(&self, id: &str, path: &Path) -> Result<Entry, String> {
        const OTHER: &str =
            "That isn’t the same file. To keep it as well, choose Add files instead.";
        const LISTED: &str = "That file is already in your library.";
        let path = path.canonicalize().map_err(|_| INVALID)?;
        let found = stamp(&path).map_err(|_| INVALID)?;
        self.edit(|catalog| {
            if catalog.clips.iter().any(|c| c.id != id && c.path == path) {
                return Err(LISTED.into());
            }
            let clip = catalog
                .clips
                .iter_mut()
                .find(|c| c.id == id)
                .ok_or(UNKNOWN)?;
            let old = &clip.stamp;
            // Some drives keep the time only to two seconds.
            let apart = found
                .modified
                .duration_since(old.modified)
                .unwrap_or_else(|e| e.duration());
            if kind(&path) != kind(&clip.path)
                || found.bytes != old.bytes
                || apart > std::time::Duration::from_secs(2)
            {
                return Err(OTHER.into());
            }
            clip.path = path;
            clip.stamp = found;
            Ok(clip.entry())
        })
    }

    /// The file was edited where it is, and the person says to use it as it is now. Its folders and
    /// star stay. Anything else at that path is still a new clip.
    pub fn accept(
        &self,
        id: &str,
        path: &Path,
        (duration_ms, width, height): (u64, u32, u32),
    ) -> Result<Entry, String> {
        let now = stamp(path).map_err(|_| INVALID)?;
        self.edit(|catalog| {
            let clip = catalog
                .clips
                .iter_mut()
                .find(|c| c.id == id && c.path == path)
                .ok_or(UNKNOWN)?;
            clip.stamp = now;
            clip.duration_ms = duration_ms;
            clip.width = width;
            clip.height = height;
            Ok(clip.entry())
        })
    }

    /// Where a listed file is, whether or not it changed since.
    pub fn place(&self, id: &str) -> Result<PathBuf, String> {
        let clip = self.load()?.clips.into_iter().find(|c| c.id == id);
        Ok(clip.ok_or(UNKNOWN)?.path)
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
            "missing" => Err("This file isn’t where it was. Choose Find on its card to show Momentsnip where it went.".into()),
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
    fn undo_and_a_new_site_never_wait_for_each_other() {
        let dir = Fixture::new();
        let (kept, gone) = (dir.file("a.mp4"), dir.file("b.mp4"));
        let lib = std::sync::Arc::new(dir.library());
        let kept = lib.add(&kept, 1000, 1280, 720).unwrap().id;
        let gone = lib.add(&gone, 1000, 1280, 720).unwrap().id;
        let (done, finished) = std::sync::mpsc::channel();
        for noting in [true, false] {
            let (lib, done) = (lib.clone(), done.clone());
            let id = if noting { kept.clone() } else { gone.clone() };
            std::thread::spawn(move || {
                for turn in 0..60 {
                    if noting {
                        lib.from_site(&id, if turn % 2 == 0 { "Twitch" } else { "Kick" });
                    } else {
                        lib.forget(std::slice::from_ref(&id)).unwrap();
                        lib.restore().unwrap();
                    }
                }
                done.send(()).unwrap();
            });
        }
        for _ in 0..2 {
            finished
                .recv_timeout(std::time::Duration::from_secs(40))
                .expect("waiting for each other");
        }
        assert_eq!(lib.list().unwrap().len(), 2);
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
    fn a_picture_starts_a_newer_list_and_leaves_the_older_one() {
        let dir = Fixture::new();
        let lib = dir.library();
        let video = dir.file("film.mp4");
        lib.add(&video, 1000, 1280, 720).unwrap();
        let (old, new) = (lib.directory.join(INDEX), lib.directory.join(PICTURES));
        let kept = fs::read(&old).unwrap();
        for (path, length, width) in [("a.png", 1000, 800), ("b.jpg", 0, 0)] {
            assert!(lib.add(&dir.file(path), length, width, 600).is_err());
        }
        assert!(!new.exists());
        let entry = lib.add(&dir.file("shot.PNG"), 0, 800, 600).unwrap();
        assert_eq!(entry.labels, ["picture", "landscape"]);
        assert_eq!(fs::read(&old).unwrap(), kept);
        assert_eq!(dir.library().list().unwrap().len(), 2);
        // It stays in use when the last picture is gone, so nothing comes back from the older list.
        lib.forget(&[entry.id]).unwrap();
        lib.add(&dir.file("later.mp4"), 1000, 1280, 720).unwrap();
        assert_eq!(fs::read(&old).unwrap(), kept);
        assert_eq!(dir.library().list().unwrap().len(), 2);
        // Damaged, it is put aside, and the older list is there again.
        fs::write(&new, b"damaged").unwrap();
        assert!(lib.list().is_err());
        assert!(lib.add(&video, 1000, 1280, 720).is_err());
        lib.restart().unwrap();
        assert_eq!(
            fs::read(lib.directory.join("clips-v2.unreadable-0.bin")).unwrap(),
            b"damaged"
        );
        assert_eq!(lib.list().unwrap().len(), 1);
        // A first list that already has a picture is a newer one from the start.
        let other = Library::new(dir.0.join("other"));
        other.add(&dir.0.join("shot.PNG"), 0, 800, 600).unwrap();
        assert!(!other.directory.join(INDEX).exists());
        assert_eq!(other.list().unwrap().len(), 1);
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
        // Two removals come back one at a time, newest first.
        let all: Vec<_> = lib.list().unwrap().into_iter().map(|e| e.id).collect();
        lib.forget(&all[..1]).unwrap();
        lib.forget(&all[1..2]).unwrap();
        lib.restore().unwrap();
        assert_eq!(lib.list().unwrap()[0].id, all[1]);
        lib.restore().unwrap();
        let now: Vec<_> = lib.list().unwrap().into_iter().map(|e| e.id).collect();
        assert_eq!(now, all);
        lib.restore().unwrap();
        assert_eq!(lib.list().unwrap().len(), 3);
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
    fn a_typed_ending_is_not_added_twice() {
        let temp = Fixture::new();
        let library = temp.library();
        let id = library
            .add(&temp.file("one.mp4"), 1000, 100, 100)
            .unwrap()
            .id;
        for (typed, name) in [
            ("still.png", "still.mp4"),
            ("goal.MP4", "goal.mp4"),
            ("round 2.5", "round 2.5.mp4"),
        ] {
            assert_eq!(library.rename(&id, typed).unwrap().entry.filename, name);
        }
        assert!(
            library
                .rename(&id, ".mp4")
                .is_ok_and(|r| r.entry.filename == ".mp4.mp4")
        );
    }

    #[test]
    fn a_moved_file_is_found_again_and_another_is_refused() {
        let temp = Fixture::new();
        let library = temp.library();
        let from = temp.file("one.mp4");
        let id = library.add(&from, 1000, 100, 100).unwrap().id;
        library.favorite(std::slice::from_ref(&id), true).unwrap();
        assert!(library.list().unwrap()[0].folder.is_none());
        let away = from.parent().unwrap().join("away");
        fs::create_dir(&away).unwrap();
        let to = away.join("new name.mp4");
        fs::rename(&from, &to).unwrap();
        let gone = &library.list().unwrap()[0];
        assert_eq!(gone.status, "missing");
        assert_eq!(
            gone.folder.as_deref(),
            from.parent().unwrap().file_name().unwrap().to_str()
        );
        assert!(library.last_place(&id).unwrap().is_dir());

        let other = away.join("other.mp4");
        fs::write(&other, b"something else entirely").unwrap();
        assert!(library.relink(&id, &other).is_err());
        let found = library.relink(&id, &to).unwrap();
        assert_eq!((found.status, found.favorite), ("ready", true));
        assert_eq!(
            (found.id, found.filename.as_str()),
            (id.clone(), "new name.mp4")
        );
        // A file that has its own card can't stand in for another.
        let two = library
            .add(&temp.file("two.mp4"), 1000, 100, 100)
            .unwrap()
            .id;
        assert!(library.relink(&two, &to).is_err());
    }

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

    #[test]
    fn an_edited_file_keeps_its_star_and_folders() {
        let dir = Fixture::new();
        let path = dir.file("a.mp4");
        let lib = dir.library();
        let id = lib.add(&path, 1, 2, 2).unwrap().id;
        lib.favorite(std::slice::from_ref(&id), true).unwrap();
        let folder = Folder {
            id: "1".repeat(32),
            name: "Travel".into(),
            parent: String::new(),
            members: vec![id.clone()],
        };
        lib.organize(vec![], vec![folder]).unwrap();
        fs::write(&path, b"edited since").unwrap();
        assert_eq!(lib.list().unwrap()[0].status, "changed");
        let place = lib.place(&id).unwrap();
        assert!(lib.accept(&id, &dir.file("b.mp4"), (9, 4, 4)).is_err());
        let entry = lib.accept(&id, &place, (9, 4, 4)).unwrap();
        assert_eq!((entry.status, entry.favorite), ("ready", true));
        assert_eq!((entry.duration_ms, entry.width), (9, 4));
        assert_eq!(lib.folders().unwrap()[0].members, [id.clone()]);
        assert!(lib.resolve(&id).is_ok());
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

    /// Every clip the list has, as the last version of the app stored it.
    fn stored(lib: &Library) -> serde_json::Value {
        let mut data = lib.read_index().unwrap();
        serde_json::from_slice(&platform::protect(&mut data, false).unwrap()).unwrap()
    }

    #[test]
    fn a_library_from_the_last_version_reads_and_writes_the_same() {
        let dir = Fixture::new();
        let names = ["a.mp4", "b.gif", "c.wav"];
        let clips: Vec<_> = names
            .iter()
            .enumerate()
            .map(|(i, name)| {
                let path = dir.file(name).canonicalize().unwrap();
                let size = if i == 2 { 0 } else { 640 };
                serde_json::json!({
                    "id": i.to_string().repeat(32), "path": path, "stamp": stamp(&path).unwrap(),
                    "duration_ms": 5000, "width": size, "height": size, "added_ms": 7 + i,
                    "favorite": i == 1
                })
            })
            .collect();
        let folders = serde_json::json!([{
            "id": "f".repeat(32), "name": "Kept", "parent": "", "members": ["0".repeat(32)]
        }]);
        // The first versions stored a plain list, later ones added folders.
        for old in [
            serde_json::json!(clips),
            serde_json::json!({"clips": clips, "folders": folders}),
        ] {
            let lib = dir.library();
            let _ = fs::remove_dir_all(&lib.directory);
            fs::create_dir(&lib.directory).unwrap();
            let data = platform::protect(&mut serde_json::to_vec(&old).unwrap(), true).unwrap();
            fs::write(lib.directory.join(INDEX), &data).unwrap();
            let now: Vec<_> = lib
                .list()
                .unwrap()
                .into_iter()
                .map(|e| e.filename)
                .collect();
            assert_eq!(now, names);
            assert!(lib.list().unwrap().iter().all(|e| e.status == "ready"));
            assert_eq!(lib.folders().unwrap().len(), usize::from(old.is_object()));
            // Looking at it, or at the choice about Chrome, writes nothing.
            assert!(lib.keeps_chrome());
            assert_eq!(fs::read(lib.directory.join(INDEX)).unwrap(), data);
            assert_eq!(fs::read_dir(&lib.directory).unwrap().count(), 1);
            // What this version writes has nothing the last one would refuse.
            let new = dir.file("d.mp4");
            let stamp = stamp(&new).unwrap();
            assert!(
                lib.add_from_chrome(&new, &stamp, 9, 2, 2)
                    .unwrap()
                    .is_some()
            );
            let after = stored(&lib);
            assert_eq!(after.is_object(), old.is_object());
            let after = if after.is_object() {
                assert_eq!(after.as_object().unwrap().len(), 2);
                &after["clips"]
            } else {
                &after
            };
            let keys =
                |v: &serde_json::Value| v.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
            assert_eq!(keys(&after[0]), keys(&clips[0]));
            assert_eq!(after.as_array().unwrap()[1..], clips);
        }
    }

    #[test]
    fn a_clip_from_chrome_is_kept_once_and_never_put_back() {
        let dir = Fixture::new();
        let lib = dir.library();
        let path = dir.file("chrome.mp4");
        let sent = |lib: &Library| {
            lib.add_from_chrome(&path, &stamp(&path).unwrap(), 5000, 1080, 1920)
                .unwrap()
                .map(|entry| entry.id)
        };
        let count = || dir.library().list().unwrap().len();
        let id = sent(&lib).expect("added");
        // Sent again, or already added by hand: the same entry, where it was.
        let other = lib.add(&dir.file("other.mp4"), 5000, 2, 2).unwrap().id;
        assert!(sent(&lib).is_none());
        let order: Vec<_> = lib.list().unwrap().into_iter().map(|e| e.id).collect();
        assert_eq!(order, [other, id.clone()]);
        // Taken off the list, it stays off, after a restart and under another name too.
        lib.forget(std::slice::from_ref(&id)).unwrap();
        assert!(sent(&lib).is_none() && sent(&dir.library()).is_none());
        let renamed = dir.0.join("renamed.mp4");
        fs::rename(&path, &renamed).unwrap();
        let same = stamp(&renamed).unwrap();
        assert!(
            lib.add_from_chrome(&renamed, &same, 1, 2, 2)
                .unwrap()
                .is_none()
        );
        fs::rename(&renamed, &path).unwrap();
        assert_eq!(count(), 1);
        // Undo takes the removal back.
        lib.restore().unwrap();
        assert_eq!(count(), 2);
        assert!(!lib.read_chrome().removed.contains(&same));
        // So does adding it by hand.
        lib.forget(std::slice::from_ref(&id)).unwrap();
        lib.add(&path, 5000, 1080, 1920).unwrap();
        assert!(lib.read_chrome().removed.is_empty());
        // Another file in its place is another clip.
        let id = lib.list().unwrap()[0].id.clone();
        lib.forget(&[id]).unwrap();
        fs::write(&path, b"another recording").unwrap();
        assert!(sent(&lib).is_some());
        // The file that was checked is the only one that may be added.
        let checked = stamp(&path).unwrap();
        fs::write(&path, b"swapped after the check").unwrap();
        assert!(
            lib.add_from_chrome(&path, &checked, 1, 2, 2)
                .is_ok_and(|e| e.is_none())
        );
        let third = dir.file("third.mp4");
        assert!(
            lib.add_from_chrome(&third, &checked, 1, 2, 2)
                .is_ok_and(|e| e.is_none())
        );
        assert_eq!(count(), 2);
    }

    /// Two libraries over one folder stand for the window and for what Chrome starts.
    #[test]
    fn two_writers_lose_nothing() {
        let dir = Fixture::new();
        let writers: Vec<_> = (0..4)
            .map(|n| {
                let lib = dir.library();
                let files: Vec<_> = (0..12).map(|i| dir.file(&format!("{n}-{i}.mp4"))).collect();
                std::thread::spawn(move || {
                    for path in files {
                        let id = lib.add(&path, 5000, 2, 2).unwrap().id;
                        lib.from_site(&id, "X");
                    }
                })
            })
            .collect();
        for writer in writers {
            writer.join().unwrap();
        }
        let lib = dir.library();
        assert_eq!(lib.list().unwrap().len(), 48);
        assert_eq!(lib.sites().len(), 48);
    }

    #[test]
    fn a_site_is_kept_by_name_beside_the_list() {
        for (link, site) in [
            ("https://www.youtube.com/watch?v=abc", Some("YouTube")),
            ("https://clips.twitch.tv/Here-1", Some("Twitch")),
            ("https://x.com/a/status/1", Some("X")),
            ("https://netflix.com/a", None),
            ("https://x.com.example.test/a", None),
            ("https://example.test/https://x.com/", None),
            ("http://x.com/", None),
        ] {
            assert_eq!(site_of(link), site, "{link}");
        }
        assert_eq!(site_named("Twitch"), Some("Twitch"));
        assert_eq!(site_named("https://twitch.tv/somebody"), None);

        let dir = Fixture::new();
        let lib = dir.library();
        let (one, two) = (dir.file("one.mp4"), dir.file("two.mp4"));
        let one = lib.add(&one, 9000, 100, 100).unwrap().id;
        let two = lib.add(&two, 9000, 100, 100).unwrap().id;
        let index = fs::read(lib.index()).unwrap();
        lib.from_site(&one, "Twitch");
        lib.from_site(&two, "X");
        // The list itself is as it was, so an older copy of the app still reads it.
        assert_eq!(fs::read(lib.index()).unwrap(), index);
        assert_eq!(fs::read_dir(&lib.directory).unwrap().count(), 2);
        let shown = |lib: &Library| {
            lib.list()
                .unwrap()
                .into_iter()
                .map(|e| (e.id, e.site))
                .collect::<Vec<_>>()
        };
        let both = [(two.clone(), Some("X")), (one.clone(), Some("Twitch"))];
        assert_eq!(shown(&dir.library()), both);
        // Taking a clip off the list and putting it back keeps its site, whatever happens between.
        lib.forget(std::slice::from_ref(&one)).unwrap();
        lib.from_site(&two, "Kick");
        lib.restore().unwrap();
        assert_eq!(lib.site(&one), Some("Twitch"));
        // After the app closes there is no way back, so the next note clears it out.
        lib.forget(std::slice::from_ref(&one)).unwrap();
        let later = dir.library();
        later.from_site(&two, "X");
        assert_eq!(later.site(&one), None);
        // While something else holds the notes they are left alone, not started again without the older ones.
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let path = later.directory.join(PLACES);
            let held = fs::OpenOptions::new()
                .read(true)
                .share_mode(4)
                .open(&path)
                .unwrap();
            later.from_site(&two, "Kick");
            assert_eq!(later.site(&two), None);
            drop(held);
            assert_eq!(later.site(&two), Some("X"));
        }
        // Notes nobody can read cost the names, and nothing else.
        fs::write(later.directory.join(PLACES), b"broken").unwrap();
        assert_eq!(shown(&later), [(two.clone(), None)]);
        later.from_site(&two, "Reddit");
        assert_eq!(later.site(&two), Some("Reddit"));
    }

    #[test]
    fn clips_from_chrome_can_be_left_out() {
        let dir = Fixture::new();
        let lib = dir.library();
        let path = dir.file("chrome.mp4");
        let sent = || {
            let lib = dir.library();
            lib.add_from_chrome(&path, &stamp(&path).unwrap(), 5000, 2, 2)
        };
        assert!(!lib.keep_chrome(false).unwrap());
        assert!(!dir.library().keeps_chrome());
        assert!(sent().unwrap().is_none());
        // Removing something doesn't turn it back on.
        let id = lib.add(&path, 5000, 2, 2).unwrap().id;
        lib.forget(&[id]).unwrap();
        assert!(!lib.keeps_chrome());
        // A choice that can't be read isn't taken as a yes, and doesn't touch the list.
        lib.keep_chrome(true).unwrap();
        fs::write(lib.directory.join(CHROME), b"broken").unwrap();
        assert!(!lib.keeps_chrome());
        assert!(sent().unwrap().is_none());
        assert!(lib.list().unwrap().is_empty());
        assert!(lib.keep_chrome(true).unwrap());
        assert!(sent().unwrap().is_some());
        let private = fs::read(lib.directory.join(CHROME)).unwrap();
        assert!(!String::from_utf8_lossy(&private).contains("keep"));
        assert_eq!(fs::read_dir(&lib.directory).unwrap().count(), 2);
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

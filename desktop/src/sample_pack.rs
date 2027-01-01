//! Optional read-only catalog. No caller-supplied value is used as a file path.
//! The only file names, metadata and expected hashes come from our build.
use crate::connector;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read},
    path::PathBuf,
};

#[derive(Deserialize)]
pub(crate) struct Sample {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) category: String,
    pub(crate) tags: String,
    pub(crate) file: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) seconds: u32,
    pub(crate) credit: String,
    pub(crate) source: String,
    media: String,
    poster: String,
}

impl Sample {
    pub(crate) fn format(&self) -> &'static str {
        if self.file.ends_with(".gif") {
            "gif"
        } else {
            "mp4"
        }
    }
    pub(crate) fn shape(&self) -> &'static str {
        if self.height > self.width {
            "portrait"
        } else {
            "landscape"
        }
    }
}

pub struct Catalog {
    pub(crate) entries: Vec<Sample>,
    pub(crate) folder: PathBuf,
    _held: Vec<File>,
}

// Pin the two directories below the installed binary on Windows. Reject
// junctions, symbolic links and a missing pack. Never enumerate the directory.
#[cfg(windows)]
fn hold(dir: &std::path::Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    let f = connector::open_options()
        .access_mode(0x80)
        .share_mode(3)
        .custom_flags(0x02200000)
        .open(dir)?;
    connector::check(&f, true)?;
    Ok(f)
}

#[cfg(not(windows))]
fn hold(_: &std::path::Path) -> io::Result<File> {
    Err(io::ErrorKind::Unsupported.into())
}

impl Catalog {
    pub fn locate() -> io::Result<Self> {
        let mut folder = std::env::current_exe()?;
        folder.pop();
        folder.push("Samples");
        let samples = hold(&folder)?;
        folder.push("media");
        let media = hold(&folder)?;
        let entries = serde_json::from_str(include_str!("samples.json"))?;
        let catalog = Self {
            entries,
            folder,
            _held: vec![samples, media],
        };
        Ok(catalog)
    }

    pub fn load() -> io::Result<Self> {
        let catalog = Self::locate()?;
        for item in &catalog.entries {
            catalog.bytes(item, true)?;
            catalog.bytes(item, false)?;
        }
        Ok(catalog)
    }

    // Verify again on every read, including after a successful initial check.
    // Return the same bytes we checked. Never reopen a path to serve the file.
    pub(crate) fn bytes(&self, item: &Sample, preview: bool) -> io::Result<Vec<u8>> {
        let (file, hash, max) = if preview {
            (format!("{}.webp", item.id), &item.poster, 256 * 1024)
        } else {
            (item.file.clone(), &item.media, 3 * 1024 * 1024)
        };
        let f = connector::open_options()
            .read(true)
            .open(self.folder.join(file))?;
        connector::check(&f, false)?;
        let mut bytes = Vec::new();
        f.take(max + 1).read_to_end(&mut bytes)?;
        use std::fmt::Write;
        let mut actual = String::with_capacity(64);
        for byte in Sha256::digest(&bytes) {
            write!(&mut actual, "{byte:02x}").expect("writing to String");
        }
        if bytes.len() as u64 > max || actual != *hash {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_has_distinct_safe_keys_and_sources() {
        let items: Vec<Sample> = serde_json::from_str(include_str!("samples.json")).unwrap();
        let mut ids = std::collections::HashSet::new();
        let mut files = std::collections::HashSet::new();
        assert_eq!(items.len(), 12);
        for item in &items {
            assert!(ids.insert(&item.id) && files.insert(&item.file));
            assert!(item.id.bytes().all(|c| c.is_ascii_lowercase() || c == b'-'));
            assert_eq!(
                item.file,
                format!("{}.{}", item.id.trim_end_matches("-loop"), item.format())
            );
            assert!(
                item.source.starts_with("https://www.usgs.gov/")
                    || item.source.starts_with("https://www.eso.org/")
            );
            assert!(
                [&item.poster, &item.media]
                    .iter()
                    .all(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            );
        }
    }
}

//! A newer yt-dlp, when the person asks for one. Sites change, and the tested
//! build can stop reading them. The newest official release is used only if it
//! matches the SHA-256 list published with it, starts, and isn't older. The one
//! it replaces is kept, and comes back if the new one fails.
use super::*;
use online::{TESTED_HELPER, helper_version};
use serde::Serialize;
use setup::{Step, bring, checked, fingerprint};

type Version = (u32, u32, u32);

const NAME: &str = "yt-dlp.exe";
const KEPT: &str = "yt-dlp.old.exe";
const FOLDER: &str = "Couldn’t use the Momentsnip Tools folder. Close other apps that use yt-dlp, then try again. The one you had is still in place.";
const LIST: &str = "Couldn’t read yt-dlp’s official list of files. Check your connection, then try again. The one you have is unchanged.";

/// Always the newest release of the project itself. The page never sends these.
struct Release<'a> {
    sums: &'a str,
    file: &'a str,
}
const OFFICIAL: Release = Release {
    sums: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS",
    file: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
};
/// The list is about 2 KB and the program about 24 MB.
const LIST_MOST: u64 = 64 * 1024;
const FILE_MOST: u64 = 96 * 1024 * 1024;

#[derive(Debug, PartialEq, Serialize)]
pub struct Refreshed {
    /// False when the newest official one is already here.
    changed: bool,
    version: String,
}

/// What Help shows. Asking starts yt-dlp once, which can take a few seconds.
#[derive(Debug, PartialEq, Serialize)]
pub struct Downloader {
    version: Option<String>,
    tested: bool,
    kept: bool,
}

fn words((y, m, d): Version) -> String {
    format!("{y}.{m:02}.{d:02}")
}

pub fn downloader() -> Result<Downloader> {
    let folder = online::tools_folder()?;
    let version = helper_version(&folder.join(NAME));
    Ok(Downloader {
        version: version.map(words),
        tested: version == Some(TESTED_HELPER),
        kept: folder.join(KEPT).is_file(),
    })
}

pub fn refresh(cancel: &AtomicBool, step: impl FnMut(Step)) -> Result<Refreshed> {
    newer(
        &OFFICIAL,
        &online::tools_folder()?,
        &helper_version,
        cancel,
        step,
    )
}

/// The one the last refresh replaced, or the tested one if that isn't here.
pub fn go_back(cancel: &AtomicBool, step: impl FnMut(Step)) -> Result<Refreshed> {
    let folder = online::tools_folder()?;
    let (now, kept) = (folder.join(NAME), folder.join(KEPT));
    if disk::local(&kept) && kept.is_file() {
        fs::rename(&kept, &now).map_err(|_| FOLDER)?;
    } else {
        setup::tested_downloader(cancel, step)?;
    }
    let version = helper_version(&now)
        .ok_or("yt-dlp is in place, but it didn’t start. Your antivirus may be holding it. Try again in a minute.")?;
    Ok(Refreshed {
        changed: true,
        version: words(version),
    })
}

/// The one line for `yt-dlp.exe`. Two different ones mean the list can't be trusted.
fn published(list: &[u8]) -> Option<String> {
    let mut found = std::str::from_utf8(list).ok()?.lines().filter_map(|line| {
        let (hash, name) = line.split_once(char::is_whitespace)?;
        (name.trim_start().trim_start_matches('*').trim_end() == NAME).then_some(hash)
    });
    let hash = found.next()?;
    (found.next().is_none() && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| hash.to_ascii_lowercase())
}

fn newer(
    release: &Release,
    folder: &Path,
    version: &dyn Fn(&Path) -> Option<Version>,
    cancel: &AtomicBool,
    mut step: impl FnMut(Step),
) -> Result<Refreshed> {
    let now = folder.join(NAME);
    if !disk::local(folder) || !now.is_file() {
        return Err("yt-dlp isn’t set up. Choose Set up on the link screen.".into());
    }
    let mut tell = |phase, done, total| {
        step(Step {
            tool: "yt-dlp",
            phase,
            done,
            total,
        })
    };
    let job = Staging::new(folder)?;
    let list = job.folder().join("clip.sums");
    bring("yt-dlp", release.sums, LIST_MOST, &list, cancel, |_, _| {})
        .map_err(|why| if why == "Cancelled" { why } else { LIST.into() })?;
    let hash = published(&fs::read(&list).map_err(|_| LIST)?).ok_or(LIST)?;
    let mine = fingerprint(&now, cancel)?.ok_or(FOLDER)?.2;
    let current = version(&now);
    if let (true, Some(current)) = (mine == hash, current) {
        return Ok(Refreshed {
            changed: false,
            version: words(current),
        });
    }
    if disk::free(folder)? < FILE_MOST * 2 + RESERVE {
        return Err(format!(
            "A newer yt-dlp needs about {} MB free on this drive for a moment. Free some space, then try again.",
            (FILE_MOST * 2 + RESERVE) / 1_000_000
        ));
    }
    let fresh = job.folder().join("clip.yt-dlp.exe");
    tell("downloading", 0, 0);
    bring(
        "yt-dlp",
        release.file,
        FILE_MOST,
        &fresh,
        cancel,
        |done, total| tell("downloading", done, total),
    )?;
    tell("checking", 0, 0);
    // Nobody can change it from the check to the first start.
    let held = checked("yt-dlp", None, &hash, &fresh, cancel)?;
    let found = version(&fresh).ok_or(
        "The newer yt-dlp matched the official file but didn’t start, so the one you had is still in place. Your antivirus may be holding it.",
    )?;
    drop(held);
    if found < TESTED_HELPER || current.is_some_and(|current| found < current) {
        // An official release older than a nightly build someone put here.
        return Ok(Refreshed {
            changed: false,
            version: words(current.unwrap_or(TESTED_HELPER)),
        });
    }
    cancelled(cancel)?;
    // A copy first, then two replacements. There is always a yt-dlp.exe in place.
    let spare = job.folder().join("clip.old.exe");
    fs::copy(&now, &spare).map_err(|_| FOLDER)?;
    fs::rename(&spare, folder.join(KEPT)).map_err(|_| FOLDER)?;
    fs::rename(&fresh, &now).map_err(|_| FOLDER)?;
    if version(&now) != Some(found) {
        fs::rename(folder.join(KEPT), &now).map_err(|_| {
            "The newer yt-dlp didn’t start, and the one you had couldn’t be put back. Choose Go back to the tested version."
        })?;
        return Err("The newer yt-dlp didn’t start in the Tools folder, so Momentsnip put back the one you had.".into());
    }
    Ok(Refreshed {
        changed: true,
        version: words(found),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{
        io::{BufRead, Write},
        net::TcpListener,
    };

    const OLD: &[u8] = b"2026.12.12 the one in place";

    /// A stand-in for the release page. Its programs are text that starts with a version.
    fn serve(sums: String, file: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let lines: Vec<_> = BufReader::new(stream.try_clone().unwrap())
                    .lines()
                    .map_while(|l| l.ok())
                    .take_while(|l| !l.is_empty())
                    .collect();
                let body = if lines.first().is_some_and(|l| l.contains("/sums")) {
                    sums.as_bytes()
                } else {
                    &file
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(body);
            }
        });
        base
    }
    fn hash(body: &[u8]) -> String {
        Sha256::digest(body)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }
    fn list(hash: &str) -> String {
        format!(
            "{}  yt-dlp\n{hash}  yt-dlp.exe\n{}  yt-dlp_x86.exe\n",
            "a".repeat(64),
            "b".repeat(64)
        )
    }
    fn read(path: &Path) -> Option<Version> {
        let text = fs::read_to_string(path).ok()?;
        let mut parts = text.split(' ').next()?.split('.').map(|n| n.parse().ok());
        Some((parts.next()??, parts.next()??, parts.next()??))
    }
    fn folder(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("moment-refresh-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(NAME), OLD).unwrap();
        dir
    }
    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
    fn go(
        dir: &Path,
        sums: String,
        file: &[u8],
        version: &dyn Fn(&Path) -> Option<Version>,
    ) -> Result<Refreshed> {
        let base = serve(sums, file.to_vec());
        let release = Release {
            sums: &format!("{base}/sums"),
            file: &format!("{base}/file"),
        };
        newer(&release, dir, version, &AtomicBool::new(false), |_| {})
    }

    #[test]
    fn a_newer_official_build_replaces_the_old_one_and_keeps_it() {
        let dir = folder("good");
        let new = b"2027.01.05 newer";
        let done = go(&dir, list(&hash(new)), new, &read).unwrap();
        assert_eq!(
            done,
            Refreshed {
                changed: true,
                version: "2027.01.05".into()
            }
        );
        assert_eq!(names(&dir), [NAME, KEPT]);
        assert_eq!(fs::read(dir.join(NAME)).unwrap(), new);
        assert_eq!(fs::read(dir.join(KEPT)).unwrap(), OLD);
        // Asking again changes nothing, and doesn't fetch the program again.
        let again = go(&dir, list(&hash(new)), b"never read", &read).unwrap();
        assert!(!again.changed);
        assert_eq!(fs::read(dir.join(KEPT)).unwrap(), OLD);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn anything_unofficial_broken_or_older_leaves_the_old_one_alone() {
        let new = b"2027.01.05 newer";
        let good = list(&hash(new));
        let cases: [(&str, String, &[u8]); 6] = [
            ("changed", good.clone(), b"2027.01.05 tampered"),
            ("no-line", list("zz"), new),
            ("two-lines", format!("{good}{good}"), new),
            ("html", "<html>Not found</html>".into(), new),
            ("huge-list", "x".repeat(200_000), new),
            ("no-version", list(&hash(b"hello")), b"hello"),
        ];
        for (name, sums, file) in cases {
            let dir = folder(name);
            let error = go(&dir, sums, file, &read).unwrap_err();
            assert!(error.contains("yt-dlp"), "{name}: {error}");
            assert_eq!(names(&dir), [NAME], "{name}");
            assert_eq!(fs::read(dir.join(NAME)).unwrap(), OLD, "{name}");
            fs::remove_dir_all(dir).unwrap();
        }
        let dir = folder("older");
        let old = b"2025.01.05 older";
        assert!(!go(&dir, list(&hash(old)), old, &read).unwrap().changed);
        assert_eq!(names(&dir), [NAME]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_new_one_that_stops_working_in_place_is_undone() {
        let dir = folder("undo");
        let new = b"2027.01.05 newer";
        // It answers while it is being checked, then not from its final place.
        let held = |path: &Path| {
            read(path).filter(|v| path.file_name().unwrap() != NAME || *v < (2027, 1, 1))
        };
        let error = go(&dir, list(&hash(new)), new, &held).unwrap_err();
        assert!(error.contains("put back"), "{error}");
        assert_eq!(names(&dir), [NAME]);
        assert_eq!(fs::read(dir.join(NAME)).unwrap(), OLD);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_the_project_itself_is_asked() {
        for url in [OFFICIAL.sums, OFFICIAL.file] {
            assert!(url.starts_with("https://github.com/yt-dlp/yt-dlp/releases/latest/download/"));
        }
    }
}

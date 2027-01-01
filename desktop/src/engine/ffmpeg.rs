//! Which FFmpeg the app may run. It opens files from strangers, so an old copy
//! that some other program left on PATH isn't good enough.
use super::*;
use std::{fmt::Write as _, sync::Mutex, time::SystemTime};

/// The release line every save is tested with. Set up gets 9.0.2.
pub const NEEDED: (u32, u32) = (9, 0);
/// Set up writes down what it put in the Tools folder, in the usual sha256sum
/// format. A folder without the list holds the person's own copy.
pub(super) const LIST: &str = "FFmpeg-SHA256.txt";
const PROGRAMS: [&str; 2] = ["ffmpeg", "ffprobe"];

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Problem {
    Missing,
    /// It gave this version, which is older than `NEEDED`.
    Old(String),
    /// It printed something else, or nothing in time.
    Unknown,
    /// ffmpeg and ffprobe are from two different releases.
    Mixed,
    /// The Tools folder no longer holds what Set up put there.
    Changed,
}

impl Problem {
    /// The words beside FFmpeg in the list of tools.
    pub fn found(&self) -> String {
        let (major, minor) = NEEDED;
        match self {
            Self::Missing => "Not found".into(),
            Self::Old(version) => {
                format!("Version {version} found. Needs {major}.{minor} or later.")
            }
            Self::Unknown => {
                format!("Couldn’t check the version. Needs {major}.{minor} or later.")
            }
            Self::Mixed => "ffmpeg and ffprobe are different versions.".into(),
            Self::Changed => "Changed since it was set up.".into(),
        }
    }

    pub(super) fn message(&self) -> String {
        const FIX: &str = "Go to the start screen and choose Set up.";
        let (major, minor) = NEEDED;
        match self {
            Self::Missing => format!("FFmpeg isn’t set up. {FIX}"),
            Self::Old(version) => format!(
                "Momentsnip needs FFmpeg {major}.{minor} or later. This computer has {version}. {FIX}"
            ),
            Self::Unknown => format!(
                "Momentsnip needs FFmpeg {major}.{minor} or later, and couldn’t check the version of this one. {FIX}"
            ),
            Self::Mixed => format!(
                "The ffmpeg and ffprobe on this computer are different versions, so they weren’t used. {FIX}"
            ),
            Self::Changed => format!(
                "The FFmpeg in the Tools folder isn’t the one that was set up, so it wasn’t used. {FIX}"
            ),
        }
    }
}

type Stamp = [(u64, SystemTime); 2];
type Checked = (PathBuf, Stamp, std::result::Result<(), Problem>);
static SEEN: Mutex<Vec<Checked>> = Mutex::new(Vec::new());

/// The first folder with an FFmpeg the app may use. Each one is asked once, and
/// again when its files change.
pub fn find() -> std::result::Result<PathBuf, Problem> {
    find_in(tool_folders())
}

/// A first start can wait for an antivirus scan. Ask those again.
pub fn ask_again() {
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    seen.retain(|(_, _, answer)| *answer != Err(Problem::Unknown));
}

fn find_in(folders: Vec<PathBuf>) -> std::result::Result<PathBuf, Problem> {
    let mut first = None;
    for folder in folders {
        let Some(stamp) = stamps(&folder) else {
            continue;
        };
        // Held through the check, so two callers never start it twice.
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        let known = seen
            .iter()
            .find(|(path, when, _)| *path == folder && *when == stamp)
            .map(|(_, _, answer)| answer.clone());
        let answer = known.unwrap_or_else(|| {
            let answer = check(&folder);
            seen.retain(|(path, _, _)| *path != folder);
            seen.push((folder.clone(), stamp, answer.clone()));
            answer
        });
        match answer {
            Ok(()) => return Ok(folder),
            Err(why) => _ = first.get_or_insert(why),
        }
    }
    Err(first.unwrap_or(Problem::Missing))
}

fn program(folder: &Path, name: &str) -> PathBuf {
    folder.join(name).with_extension(env::consts::EXE_EXTENSION)
}

/// `None` unless the folder holds both programs.
fn stamps(folder: &Path) -> Option<Stamp> {
    let stamp = |name| {
        let meta = fs::metadata(program(folder, name)).ok()?;
        meta.is_file()
            .then_some((meta.len(), meta.modified().ok()?))
    };
    Some([stamp(PROGRAMS[0])?, stamp(PROGRAMS[1])?])
}

fn check(folder: &Path) -> std::result::Result<(), Problem> {
    // The list comes first, so a file that was swapped is never started.
    if !as_listed(folder) {
        return Err(Problem::Changed);
    }
    let ask = |name: &str| {
        let mut cmd = Command::new(program(folder, name));
        cmd.arg("-version").env_remove("FFREPORT");
        let text = online::first_line(cmd, Duration::from_secs(10))?;
        version(&text, name)
    };
    // One that hangs is enough to know: the second isn't waited for.
    let both = ask(PROGRAMS[0]).and_then(|one| Some((one, ask(PROGRAMS[1])?)));
    let Some((ffmpeg, ffprobe)) = both else {
        return Err(Problem::Unknown);
    };
    if ffmpeg.0 < NEEDED || ffprobe.0 < NEEDED {
        let older = if ffprobe.0 < ffmpeg.0 {
            ffprobe
        } else {
            ffmpeg
        };
        let number = |c: char| c.is_ascii_digit() || c == '.';
        let end = older.1.find(|c| !number(c)).unwrap_or(older.1.len());
        return Err(Problem::Old(older.1[..end].into()));
    }
    if ffmpeg.1 != ffprobe.1 {
        return Err(Problem::Mixed);
    }
    Ok(())
}

/// Reads `ffmpeg version 9.0.2-essentials_build Copyright…`. Some builds put an
/// `n` before the number. A daily build has a date there and is not a release.
fn version(text: &str, name: &str) -> Option<((u32, u32), String)> {
    let build = text.strip_prefix(name)?.strip_prefix(" version ")?;
    let build = build.split_whitespace().next()?;
    let build = build.strip_prefix('n').unwrap_or(build);
    let (major, rest) = build.split_once('.')?;
    let digits = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    let number = (major.parse().ok()?, rest[..digits].parse().ok()?);
    Some((number, build.into()))
}

fn as_listed(folder: &Path) -> bool {
    let Ok(file) = fs::File::open(folder.join(LIST)) else {
        return true;
    };
    let mut list = String::new();
    let go = AtomicBool::new(false);
    file.take(1024).read_to_string(&mut list).is_ok()
        && PROGRAMS.iter().all(|name| {
            let path = program(folder, name);
            let hash = setup::fingerprint(&path, &go).ok().flatten().map(|f| f.2);
            let named = path.file_name().and_then(|n| n.to_str());
            list.lines().any(|line| {
                line.split_once(" *")
                    .is_some_and(|(sum, file)| Some(sum) == hash.as_deref() && Some(file) == named)
            })
        })
}

/// The list for files that are about to go in the Tools folder.
pub(super) fn list(files: &[(PathBuf, &str)], cancel: &AtomicBool) -> Result<String> {
    let mut text = String::new();
    for (from, name) in files {
        let print =
            setup::fingerprint(from, cancel)?.ok_or("Couldn’t unpack FFmpeg. Try again.")?;
        let _ = writeln!(text, "{} *{name}", print.2);
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Stands in for either program. It prints the text file with its own name,
    /// or waits a minute if that says so, and notes that it ran.
    const FAKE: &str = r#"fn main() {
        let me = std::env::current_exe().unwrap();
        std::fs::write(me.with_extension("ran"), "").unwrap();
        let text = std::fs::read_to_string(me.with_extension("txt")).unwrap();
        if text == "wait" { std::thread::sleep(std::time::Duration::from_secs(60)); }
        println!("{text}");
    }"#;

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str, ffmpeg: &str, ffprobe: &str) -> Self {
            static BUILT: Mutex<Option<Vec<u8>>> = Mutex::new(None);
            let dir = env::temp_dir().join(format!("moment-ffmpeg-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir(&dir).unwrap();
            let mut built = BUILT.lock().unwrap();
            let bytes = built.get_or_insert_with(|| {
                let (source, made) = (dir.join("fake.rs"), dir.join("fake.exe"));
                fs::write(&source, FAKE).unwrap();
                let status = Command::new("rustc")
                    .arg("-o")
                    .arg(&made)
                    .arg(&source)
                    .status();
                assert!(status.unwrap().success());
                fs::read(made).unwrap()
            });
            for (name, says) in PROGRAMS.iter().zip([ffmpeg, ffprobe]) {
                fs::write(program(&dir, name), &bytes).unwrap();
                fs::write(dir.join(name).with_extension("txt"), says).unwrap();
            }
            Self(dir)
        }
        fn pair(name: &str, build: &str) -> Self {
            Self::new(name, &says("ffmpeg", build), &says("ffprobe", build))
        }
        fn ask(&self) -> std::result::Result<(), Problem> {
            find_in(vec![self.0.clone()]).map(|found| assert_eq!(found, self.0))
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn says(name: &str, build: &str) -> String {
        format!("{name} version {build} Copyright (c) 2000-2026")
    }

    #[test]
    fn reads_release_numbers_only() {
        let read = |text: &str| version(text, "ffmpeg").map(|v| v.0);
        let full = "ffmpeg version 9.0-full_build-www.gyan.dev Copyright (c)";
        assert_eq!(read(full), Some((9, 0)));
        assert_eq!(
            read("ffmpeg version 9.0.2-essentials_build C"),
            Some((9, 0))
        );
        assert_eq!(read("ffmpeg version n10.1-win64-gpl C"), Some((10, 1)));
        assert_eq!(read("ffmpeg version 4.4.1\r\n"), Some((4, 4)));
        for other in [
            "",
            "ffmpeg version",
            "ffprobe version 9.0 Copyright",
            "ffmpeg version 2026-12-20-git-0123456789-essentials_build",
            "ffmpeg version N-118000-g0123456789 Copyright",
            "ffmpeg version .9 Copyright",
            "FFMPEG VERSION 9.0",
            "yt-dlp 2026.12.12",
        ] {
            assert_eq!(read(other), None, "{other:?}");
        }
    }

    #[test]
    fn an_old_a_strange_and_a_mixed_ffmpeg_are_refused() {
        let good = Dir::pair("good", "9.0.2-essentials_build");
        let old = Dir::pair("old", "4.4.1-full_build");
        let junk = Dir::new("junk", "hello", "hello");
        let mixed = Dir::new("mixed", &says("ffmpeg", "9.1"), &says("ffprobe", "9.0.2"));
        assert_eq!(good.ask(), Ok(()));
        assert_eq!(old.ask(), Err(Problem::Old("4.4.1".into())));
        assert_eq!(junk.ask(), Err(Problem::Unknown));
        assert_eq!(mixed.ask(), Err(Problem::Mixed));
        // A good one further along is used, and a bad one never hides it.
        let all = [&old, &junk, &good].map(|dir| dir.0.clone());
        assert_eq!(find_in(all.to_vec()), Ok(good.0.clone()));
        assert_eq!(
            find_in(all[..2].to_vec()),
            Err(Problem::Old("4.4.1".into()))
        );
        assert_eq!(find_in(vec![env::temp_dir()]), Err(Problem::Missing));
        for problem in [Problem::Missing, Problem::Unknown, Problem::Mixed] {
            assert!(problem.message().ends_with("choose Set up."));
        }
    }

    #[test]
    fn a_stuck_ffmpeg_is_stopped_and_asked_once() {
        let stuck = Dir::new("stuck", "wait", "wait");
        let clock = Instant::now();
        assert_eq!(stuck.ask(), Err(Problem::Unknown));
        assert!((10..19).contains(&clock.elapsed().as_secs()));
        let clock = Instant::now();
        assert_eq!(stuck.ask(), Err(Problem::Unknown));
        // Starting it again would take 10 s. Another test's check can hold this one up for less.
        assert!(clock.elapsed() < Duration::from_secs(10));
        // Nothing holds it any more, so it can be replaced.
        fs::remove_file(program(&stuck.0, "ffmpeg")).unwrap();
        assert_eq!(stuck.ask(), Err(Problem::Missing));
    }

    #[test]
    fn a_file_swapped_after_set_up_is_refused_without_being_started() {
        let dir = Dir::pair("listed", "9.0.2-essentials_build");
        let files = ["ffmpeg.exe", "ffprobe.exe"].map(|name| (dir.0.join(name), name));
        let lines = list(&files, &AtomicBool::new(false)).unwrap();
        fs::write(dir.0.join(LIST), lines).unwrap();
        assert_eq!(dir.ask(), Ok(()));
        let ran = dir.0.join("ffmpeg.ran");
        fs::remove_file(&ran).unwrap();
        let mut other = fs::read(&files[0].0).unwrap();
        other.push(0);
        fs::write(&files[0].0, other).unwrap();
        assert_eq!(dir.ask(), Err(Problem::Changed));
        assert!(!ran.exists());
    }
}

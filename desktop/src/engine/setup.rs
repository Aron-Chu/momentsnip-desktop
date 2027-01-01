//! Gets FFmpeg, yt-dlp and Node.js when the person asks. Each file comes from
//! its own project's release page. Nothing runs until it matches the size and
//! SHA-256 those projects published, which are fixed here.
use super::*;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::os::windows::fs::OpenOptionsExt;

const BLOCKED: &str = "The tools were downloaded, but one of them didn’t start. Your antivirus may be holding it. Try again in a minute.";

pub struct Tool {
    /// The name the window uses.
    pub id: &'static str,
    pub name: &'static str,
    url: &'static str,
    pub bytes: u64,
    sha256: &'static str,
    /// Where each file goes in the Tools folder. For a single program, the
    /// download is the file. Otherwise it is a path inside the archive.
    files: &'static [(&'static str, &'static str)],
}

static TOOLS: [Tool; 3] = [
    Tool {
        id: "ffmpeg",
        name: "FFmpeg",
        url: "https://github.com/GyanD/codexffmpeg/releases/download/9.0.2/ffmpeg-9.0.2-essentials_build.zip",
        bytes: 114_768_076,
        sha256: "60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba",
        files: &[
            (
                "ffmpeg-9.0.2-essentials_build/LICENSE",
                "FFmpeg-LICENSE.txt",
            ),
            ("ffmpeg-9.0.2-essentials_build/bin/ffmpeg.exe", "ffmpeg.exe"),
            (
                "ffmpeg-9.0.2-essentials_build/bin/ffprobe.exe",
                "ffprobe.exe",
            ),
        ],
    },
    Tool {
        id: "ytdlp",
        name: "yt-dlp",
        url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe",
        bytes: 23_676_803,
        sha256: "4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6",
        files: &[("", "yt-dlp.exe")],
    },
    Tool {
        id: "node",
        name: "Node.js",
        url: "https://nodejs.org/dist/v24.24.0/win-x64/node.exe",
        bytes: 91_081_032,
        sha256: "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e",
        files: &[("", "node.exe")],
    },
];

/// Bytes are for the whole job, so one bar covers every tool.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Step {
    pub tool: &'static str,
    pub phase: &'static str,
    pub done: u64,
    pub total: u64,
}

/// The tools this computer still needs. With `run` false nothing starts yt-dlp.
pub fn wanted(run: bool) -> Vec<&'static Tool> {
    if run {
        ffmpeg::ask_again();
    }
    TOOLS
        .iter()
        .filter(|tool| match tool.id {
            "ffmpeg" => tool_dir().is_err(),
            "node" => online::node_ready().is_err(),
            _ => !matches!(
                online::helper(run),
                Ok(online::Helper::Ready(_) | online::Helper::Unchecked)
            ),
        })
        .collect()
}

/// Puts the tested yt-dlp back, even when the one in place works.
pub(super) fn tested_downloader(cancel: &AtomicBool, step: impl FnMut(Step)) -> Result<()> {
    install(&[&TOOLS[1]], &online::tools_folder()?, cancel, step)
}

/// Trimming needs FFmpeg alone. The other two are only for links, so they wait until someone uses one.
fn needed(links: bool) -> Vec<&'static Tool> {
    if !links {
        ffmpeg::ask_again();
    }
    let mut tools = wanted(links);
    tools.retain(|tool| links || tool.id == "ffmpeg");
    tools
}

pub fn set_up(links: bool, cancel: &AtomicBool, step: impl FnMut(Step)) -> Result<()> {
    install(&needed(links), &online::tools_folder()?, cancel, step)?;
    // A first start can wait for an antivirus scan, so do it here, not in a save.
    if !needed(links).is_empty() {
        return Err(BLOCKED.into());
    }
    Ok(())
}

fn install(
    tools: &[&Tool],
    folder: &Path,
    cancel: &AtomicBool,
    mut step: impl FnMut(Step),
) -> Result<()> {
    const FOLDER: &str = "Couldn’t use the Momentsnip Tools folder. Check that this account can save files on this computer.";
    if !disk::local(folder) {
        return Err(FOLDER.into());
    }
    fs::create_dir_all(folder).map_err(|_| FOLDER)?;
    let total: u64 = tools.iter().map(|tool| tool.bytes).sum();
    // An archive and the programs from it are on disk together for a moment.
    if disk::free(folder)? < total * 3 + RESERVE {
        return Err(format!(
            "Setting up needs about {} MB free on this drive for a moment. Free some space, then try again.",
            (total * 3 + RESERVE) / 1_000_000
        ));
    }
    let mut before = 0;
    for tool in tools {
        let mut tell = |phase, done: u64| {
            step(Step {
                tool: tool.name,
                phase,
                done: before + done.min(tool.bytes),
                total,
            });
        };
        let job = Staging::new(folder)?;
        let file = job.folder().join("clip.download");
        tell("downloading", 0);
        bring(tool.name, tool.url, tool.bytes, &file, cancel, |done, _| {
            tell("downloading", done)
        })?;
        tell("checking", tool.bytes);
        // Nobody can change the file while this is open, from the check to the unpacking.
        let held = checked(tool.name, Some(tool.bytes), tool.sha256, &file, cancel)?;
        let ready = if tool.files[0].0.is_empty() {
            vec![(file.clone(), tool.files[0].1)]
        } else {
            unpack(tool, &job, cancel)?
        };
        drop(held);
        cancelled(cancel)?;
        let stuck = |_| {
            format!(
                "Couldn’t put {} in the Tools folder. Close other apps that use it, then try again.",
                tool.name
            )
        };
        let list = folder.join(ffmpeg::LIST);
        let mut lines = None;
        if tool.id == "ffmpeg" {
            lines = Some(ffmpeg::list(&ready, cancel)?);
            // The old list goes first and the new one comes last, so stopping
            // in between never leaves a list that is wrong about good files.
            if list.is_file() {
                fs::remove_file(&list).map_err(stuck)?;
            }
        }
        for (from, name) in ready {
            fs::rename(&from, folder.join(name)).map_err(stuck)?;
        }
        if let Some(lines) = lines {
            fs::write(&list, lines).map_err(stuck)?;
        }
        before += tool.bytes;
    }
    Ok(())
}

/// `most` is the largest answer worth taking. `told` gets the bytes so far and
/// the size the site gave, or zero.
pub(super) fn bring(
    name: &str,
    url: &str,
    most: u64,
    file: &Path,
    cancel: &AtomicBool,
    mut told: impl FnMut(u64, u64),
) -> Result<()> {
    let helper = parts_helper()
        .ok_or("A part of Momentsnip is missing. Unpack its folder again, then try again.")?;
    let mut cmd = Command::new(helper);
    cmd.arg("-o")
        .arg(file)
        .args(["--", url])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    quiet(&mut cmd);
    let failed = || {
        format!(
            "Couldn’t download {name}. Check your connection, then try again. Tools that are ready stay ready."
        )
    };
    let mut child = launch(&mut cmd).map_err(|_| failed())?;
    let stdout = child.stdout.take().expect("piped helper output");
    let done = std::sync::atomic::AtomicU64::new(0);
    let total = std::sync::atomic::AtomicU64::new(0);
    let status = thread::scope(|scope| {
        scope.spawn(|| {
            for line in std::io::BufRead::lines(BufReader::new(stdout)).map_while(|l| l.ok()) {
                let mut words = line.split(' ').skip(1).map(|n| n.parse().ok());
                if let Some(n) = words.next().flatten() {
                    total.store(words.next().flatten().unwrap_or(0), Ordering::Relaxed);
                    done.store(n, Ordering::Relaxed);
                }
            }
        });
        let mut moved = (Instant::now(), 0);
        loop {
            let now = done.load(Ordering::Relaxed);
            if now != moved.1 {
                moved = (Instant::now(), now);
                told(now, total.load(Ordering::Relaxed));
            }
            let stopped = if let Err(why) = cancelled(cancel) {
                why
            } else if now > most || moved.0.elapsed() > Duration::from_secs(120) {
                failed()
            } else {
                match child.try_wait() {
                    Ok(Some(status)) => return Ok(status),
                    Ok(None) => {
                        thread::sleep(Duration::from_millis(100));
                        continue;
                    }
                    Err(_) => failed(),
                }
            };
            online::stop(&mut child);
            return Err(stopped);
        }
    })?;
    if status.success() {
        Ok(())
    } else {
        Err(failed())
    }
}

/// Opens the file so nobody else can change it, and returns it only if it matches.
pub(super) fn checked(
    name: &str,
    size: Option<u64>,
    sha256: &str,
    path: &Path,
    cancel: &AtomicBool,
) -> Result<fs::File> {
    let wrong = || {
        format!(
            "The {name} download didn’t match the official file, so it was deleted. Try again. If it happens again, your network may be changing downloads."
        )
    };
    let (file, bytes, found) = fingerprint(path, cancel)?.ok_or_else(wrong)?;
    if size.is_some_and(|size| size != bytes) || found != sha256 {
        return Err(wrong());
    }
    Ok(file)
}

/// The open file, its size and its SHA-256. `None` when it can't be read.
pub(super) fn fingerprint(
    path: &Path,
    cancel: &AtomicBool,
) -> Result<Option<(fs::File, u64, String)>> {
    let Ok(mut file) = fs::OpenOptions::new()
        .read(true)
        .share_mode(1) // FILE_SHARE_READ
        .open(path)
    else {
        return Ok(None);
    };
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 1 << 20];
    let mut bytes = 0;
    loop {
        cancelled(cancel)?;
        match file.read(&mut buffer) {
            Err(_) => return Ok(None),
            Ok(0) => break,
            Ok(n) => {
                bytes += n as u64;
                hash.update(&buffer[..n]);
            }
        }
    }
    let found: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Ok(Some((file, bytes, found)))
}

/// Windows' own tar reads ZIP files. The names are ours, not the archive's, and
/// each file goes straight into the job folder, so nothing lands anywhere else.
fn unpack(tool: &Tool, job: &Staging, cancel: &AtomicBool) -> Result<Vec<(PathBuf, &'static str)>> {
    let failed = || format!("Couldn’t unpack {}. Try again.", tool.name);
    let tar =
        PathBuf::from(env::var_os("SystemRoot").ok_or_else(failed)?).join(r"System32\tar.exe");
    let mut found = Vec::new();
    for (from, name) in tool.files {
        let path = job.folder().join(format!("clip.{name}"));
        let mut cmd = Command::new(&tar);
        cmd.current_dir(job.folder())
            .args(["-xOf", "clip.download", from])
            .stdin(Stdio::null())
            .stdout(fs::File::create_new(&path).map_err(|_| failed())?)
            .stderr(Stdio::null());
        quiet(&mut cmd);
        let mut child = launch(&mut cmd).map_err(|_| failed())?;
        drop(cmd); // It holds the new file open.
        let clock = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None)
                    if cancelled(cancel).is_ok() && clock.elapsed() < Duration::from_secs(120) =>
                {
                    thread::sleep(Duration::from_millis(50))
                }
                _ => {
                    online::stop(&mut child);
                    cancelled(cancel)?;
                    return Err(failed());
                }
            }
        };
        if !status.success() || fs::metadata(&path).map_or(0, |meta| meta.len()) == 0 {
            return Err(failed());
        }
        found.push((path, *name));
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, Write},
        net::TcpListener,
    };

    fn text(value: String) -> &'static str {
        Box::leak(value.into_boxed_str())
    }

    /// Serves one made-up file, whole, a little at a time.
    fn tool(body: Vec<u8>, id: &'static str, files: &'static [(&str, &str)]) -> Tool {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = text(format!("http://{}/x", listener.local_addr().unwrap()));
        let sha256 = text(
            Sha256::digest(&body)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect(),
        );
        let bytes = body.len() as u64;
        thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let lines = BufReader::new(stream.try_clone().unwrap()).lines();
                let _ = lines
                    .map_while(|l| l.ok())
                    .take_while(|l| !l.is_empty())
                    .count();
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                for piece in body.chunks(64 * 1024) {
                    if stream.write_all(piece).is_err() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
            }
        });
        Tool {
            id,
            name: id,
            url,
            bytes,
            sha256,
            files,
        }
    }

    fn folder(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("moment-setup-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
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

    #[test]
    fn puts_checked_tools_in_place_and_leaves_nothing_else() {
        let dir = folder("good");
        fs::create_dir_all(dir.join("zip/pack/bin")).unwrap();
        fs::write(dir.join("zip/pack/bin/a.exe"), b"program").unwrap();
        fs::write(dir.join("zip/pack/LICENSE"), b"terms").unwrap();
        fs::write(dir.join("zip/pack/extra.exe"), b"not wanted").unwrap();
        let made = Command::new(r"C:\Windows\System32\tar.exe")
            .current_dir(dir.join("zip"))
            .args(["-a", "-cf", "made.zip", "pack"])
            .status()
            .unwrap();
        assert!(made.success());
        let zip = fs::read(dir.join("zip/made.zip")).unwrap();
        assert!(zip.starts_with(b"PK"));
        let archive = tool(
            zip,
            "ffmpeg",
            &[("pack/LICENSE", "terms.txt"), ("pack/bin/a.exe", "a.exe")],
        );
        let single = tool(vec![7; 900_000], "single", &[("", "b.exe")]);
        let tools = dir.join("Tools é");
        fs::create_dir_all(&tools).unwrap();
        fs::write(tools.join("b.exe"), b"an older copy").unwrap();
        fs::write(tools.join(ffmpeg::LIST), b"an older list").unwrap();
        let mut steps = Vec::new();
        let go = AtomicBool::new(false);
        install(&[&archive, &single], &tools, &go, |s| steps.push(s)).unwrap();
        assert_eq!(names(&tools), [ffmpeg::LIST, "a.exe", "b.exe", "terms.txt"]);
        let list = fs::read_to_string(tools.join(ffmpeg::LIST)).unwrap();
        let hash = |text: &str| list.lines().find(|l| l.ends_with(text)).unwrap()[..64].to_owned();
        assert_eq!(
            hash(" *a.exe"),
            fingerprint(&tools.join("a.exe"), &AtomicBool::new(false))
                .unwrap()
                .unwrap()
                .2
        );
        assert_eq!(fs::read(tools.join("a.exe")).unwrap(), b"program");
        assert_eq!(fs::read(tools.join("b.exe")).unwrap(), vec![7; 900_000]);
        assert!(steps.is_sorted_by_key(|s| s.done), "{steps:?}");
        let last = steps.last().unwrap();
        assert_eq!((last.done, last.phase), (last.total, "checking"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_that_does_not_match_is_never_kept() {
        let dir = folder("wrong");
        let go = AtomicBool::new(false);
        let mut changed = tool(vec![1; 5000], "x", &[("", "x.exe")]);
        changed.sha256 = TOOLS[0].sha256;
        let error = install(&[&changed], &dir, &go, |_| {}).unwrap_err();
        assert!(error.contains("didn’t match"), "{error}");
        let mut short = tool(vec![1; 5000], "x", &[("", "x.exe")]);
        short.bytes += 1;
        assert!(install(&[&short], &dir, &go, |_| {}).is_err());
        let mut long = tool(vec![1; 5000], "x", &[("", "x.exe")]);
        long.bytes -= 1;
        assert!(install(&[&long], &dir, &go, |_| {}).is_err());
        let mut gone = tool(vec![1; 5000], "x", &[("", "x.exe")]);
        gone.url = "http://127.0.0.1:9/x";
        let go = AtomicBool::new(false);
        thread::scope(|scope| {
            // Nothing answers there, and Cancel must not wait for the retries.
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(400));
                go.store(true, Ordering::Relaxed);
            });
            let clock = Instant::now();
            assert_eq!(
                install(&[&gone], &dir, &go, |_| {}).unwrap_err(),
                "Cancelled"
            );
            assert!(clock.elapsed() < Duration::from_secs(3));
        });
        assert_eq!(names(&dir), [""; 0]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cancelling_keeps_the_tools_that_are_ready() {
        let dir = folder("stop");
        let first = tool(vec![1; 5000], "one", &[("", "one.exe")]);
        let second = tool(vec![2; 9_000_000], "two", &[("", "two.exe")]);
        let go = AtomicBool::new(false);
        let result = install(&[&first, &second], &dir, &go, |s| {
            if s.tool == "two" && s.done > 100_000 {
                go.store(true, Ordering::Relaxed);
            }
        });
        assert_eq!(result.unwrap_err(), "Cancelled");
        assert_eq!(names(&dir), ["one.exe"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn every_tool_is_fixed_to_one_official_file() {
        for tool in &TOOLS {
            assert!(
                tool.url.starts_with("https://github.com/")
                    || tool.url.starts_with("https://nodejs.org/dist/v")
            );
            assert!(tool.sha256.len() == 64 && tool.bytes > 1_000_000);
            assert!(tool.files.iter().all(|(_, to)| !to.contains(['/', '\\'])));
        }
    }
}

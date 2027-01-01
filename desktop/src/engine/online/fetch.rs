//! A whole public video, or only its sound. The link rules, the site list and
//! the refusals are the same ones a short section uses. Titles and sizes reach
//! the app as plain values. Media addresses never do.
use super::*;
use serde::Serialize;
use std::{io::BufRead, sync::Mutex};

pub(super) const NO_DOWNLOAD: &str = "Couldn’t download this video. Check the link and your connection. Videos that need a sign-in, live streams and protected videos can’t be saved.";
pub(super) const NO_ANSWER: &str = "Couldn’t read this link. Check it and your connection. Videos that need a sign-in, live streams and protected videos can’t be saved.";
const LIVE: &str = "This is live or hasn’t started. Try again when the full video is up.";
const SEVERAL: &str = "This post has more than one video. Paste the link to one of them.";
const NO_SOUND: &str = "This video has no sound to save.";
const TOO_BIG: &str = "This video is over 8 GB. Choose the smaller file, or save part of it.";
const TOO_SHORT: &str = "The download ended early, so it wasn’t saved. Try again.";
/// Never shown. The job starts again, over yt-dlp's own single connection.
const PARTS_FAILED: &str = "parts";
const UNREADABLE: &str = "The site sent a file Desktop can’t read, so it wasn’t saved.";

/// The library, the player and one file system limit all agree on this.
const LARGEST: u64 = 8 * 1024 * 1024 * 1024;
/// Text the helper prints for one job, without the progress lines.
const RECEIPT: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Want {
    Whole,
    Small,
    /// M4A, the sound as the site has it when that is AAC.
    Sound,
    /// For apps and players that can’t open M4A.
    Mp3,
}

impl Want {
    pub fn extension(self) -> &'static str {
        match self {
            Want::Whole | Want::Small => "mp4",
            Want::Sound => "m4a",
            Want::Mp3 => "mp3",
        }
    }
    pub fn is_sound(self) -> bool {
        matches!(self, Want::Sound | Want::Mp3)
    }
}

/// What the app shows while a download runs.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "phase", rename_all = "lowercase")]
pub enum Step {
    Choose,
    /// Bytes so far, and the best known total. Zero means not known yet.
    Downloading {
        done: u64,
        total: u64,
    },
    /// The site had no H.264 copy, or its sound needs another format.
    Converting {
        part: f32,
    },
    Checking {
        part: f32,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Offer {
    /// The short side, so an upright 1080 × 1920 video is also 1080p.
    pub lines: Option<u32>,
    pub bytes: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Found {
    pub title: String,
    pub duration: Option<u64>,
    pub whole: Offer,
    /// Only when it really is smaller than the whole video.
    pub small: Option<Offer>,
    pub sound: Option<Offer>,
}

// One dictionary per chosen file. It names no address, account or description.
const ROW: &str = r#"video:{"row":%(.{title,duration,width,height,filesize,filesize_approx,tbr,vcodec,acodec,is_live,live_status,playlist_count})j,"selected":%(.{protocol,acodec})j,"formats":%(formats.:.{protocol,acodec})j}"#;
const PROGRESS: &str = "download:ms %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate)s";

/// Best picture first, H.264 before anything that needs converting. HTTPS only.
fn picture(extractor: &str, small: bool) -> String {
    let secure = secure(extractor);
    let sizes = if small {
        ["[aspect_ratio<1][height<=1280]", "[height<=720]"]
    } else {
        ["[aspect_ratio<1][height<=1920]", "[height<=?1080]"]
    };
    // YouTube always has H.264 up to 1080p. Its other formats would only make
    // the computer work for the same picture.
    let codecs: &[&str] = if extractor == "youtube" {
        &["[vcodec^=avc1]"]
    } else {
        &["[vcodec~='^(avc|h264)']", ""]
    };
    let mut choices = Vec::new();
    for size in sizes {
        for codec in codecs {
            choices.push(format!(
                "bv*{secure}{codec}{size}+({})",
                sound_only(extractor)
            ));
            choices.push(format!("b{secure}{codec}{size}"));
        }
    }
    // A picture on its own is a last resort, and `fetch` then asks for proof
    // that the source is silent.
    choices.push(format!("bv{secure}{}[acodec=none]", sizes[1]));
    choices.join("/")
}

fn sound_only(extractor: &str) -> String {
    let secure = secure(extractor);
    if extractor == "youtube" {
        format!("ba{secure}[acodec^=mp4a][audio_channels<=?2]")
    } else {
        format!("ba{secure}[acodec^=mp4a]/ba{secure}")
    }
}

fn sound(extractor: &str) -> String {
    // Some sites only offer sound inside a video. Take the lightest useful one.
    let secure = secure(extractor);
    format!(
        "{}/b{secure}[height<=?720]/b{secure}",
        sound_only(extractor)
    )
}

fn secure(extractor: &str) -> &'static str {
    #[cfg(test)]
    if extractor == "generic" {
        return "";
    }
    let _ = extractor;
    r#"[protocol~='^(https$|m3u8)'][url^="https://"]"#
}

#[derive(Debug)]
struct Row {
    title: String,
    duration: Option<u64>,
    lines: Option<u32>,
    bytes: Option<u64>,
    picture: bool,
    sound: bool,
    silent: bool,
}

fn row(line: &[u8]) -> Result<Row> {
    let whole: serde_json::Value = serde_json::from_slice(line).map_err(|_| NO_ANSWER)?;
    let row = &whole["row"];
    let number = |key: &str| row[key].as_f64().filter(|n| n.is_finite() && *n > 0.);
    let status = row["live_status"].as_str().unwrap_or("");
    if row["is_live"] == true || matches!(status, "is_live" | "is_upcoming" | "post_live") {
        return Err(LIVE.into());
    }
    if number("playlist_count").is_some_and(|n| n > 1.) {
        return Err(SEVERAL.into());
    }
    let picture = row["vcodec"] != "none";
    let seconds = number("duration");
    // A stream has no stated size. Its bitrate gives a fair one.
    let bytes = number("filesize")
        .or(number("filesize_approx"))
        .or_else(|| Some(number("tbr")? * seconds? * 125.));
    Ok(Row {
        title: title(row["title"].as_str().unwrap_or("")),
        duration: seconds.map(|s| (s * 1000.) as u64),
        lines: number("width")
            .zip(number("height"))
            .map(|(w, h)| w.min(h) as u32)
            .or(number("height").map(|h| h as u32))
            .filter(|_| picture),
        bytes: bytes.map(|n| n as u64),
        picture,
        sound: row["acodec"] != "none",
        silent: silent(line),
    })
}

/// One readable line. It is shown as text and never used as a path as it is.
fn title(text: &str) -> String {
    let clean: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .filter(|c| {
            !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
        })
        .take(300)
        .collect();
    clean.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A suggested file name. The person still confirms it in the save window.
pub fn file_name(title: &str, fallback: &str) -> String {
    let clean: String = title
        .chars()
        .map(|c| if r#"<>:"/\|?*"#.contains(c) { ' ' } else { c })
        .take(90)
        .collect();
    let name = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = name.trim_matches(['.', ' ']);
    let stem = name.split('.').next().unwrap_or("").trim().to_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit());
    if name.is_empty() || reserved {
        fallback.to_owned()
    } else {
        name.to_owned()
    }
}

pub(super) const SIGN_IN: &str = "The site asks for a sign-in for this video. Desktop doesn’t use your browser login, so it can’t be saved here.";
pub(super) const PROTECTED: &str = "This video is protected, so it can’t be saved.";

fn explain(diagnostic: &[u8], other: &'static str) -> &'static str {
    match refusal(diagnostic) {
        Refusal::Busy => "The site is limiting downloads. Wait a while, then try again.",
        Refusal::SignIn => SIGN_IN,
        Refusal::Protected => PROTECTED,
        Refusal::Other => other,
    }
}

/// Ask what a link holds. Nothing is saved.
pub fn look(video: &Video, cancel: &AtomicBool) -> Result<Found> {
    let (mut cmd, _room) = request(video, &scratch::root()?)?;
    let whole = picture(video.extractor, false);
    cmd.args([
        "--simulate",
        "--retries",
        "1",
        "--extractor-retries",
        "1",
        "--print",
        ROW,
        "-f",
        &format!(
            "{whole},{}/{whole},{}",
            picture(video.extractor, true),
            sound(video.extractor)
        ),
        "--",
        &video.url,
    ])
    .stdout(Stdio::piped());
    let mut child = launch(&mut cmd).map_err(|_| NOT_STARTED)?;
    let reason = watch_errors(&mut child, |prefix| explain(prefix, NO_ANSWER));
    let stdout = child.stdout.take().expect("piped helper output");
    let reader = thread::spawn(move || {
        let mut text = Vec::new();
        let _ = stdout.take(3 * RECEIPT as u64 + 1).read_to_end(&mut text);
        text
    });
    let clock = Instant::now();
    let done = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if cancel.load(Ordering::Relaxed) => break Err("Cancelled"),
            Ok(None) if clock.elapsed() < Duration::from_secs(60) => {
                thread::sleep(Duration::from_millis(60))
            }
            _ => break Err("The site took too long to answer. Try again."),
        }
    };
    if done.is_err() {
        stop(&mut child);
    }
    let done = done?;
    let text = reader.join().map_err(|_| NO_ANSWER)?;
    let rows = text
        .split(|b| *b == b'\n')
        .filter(|line| line.starts_with(b"{"))
        .map(row)
        .collect::<Result<Vec<_>>>()?;
    if !done.success() || rows.is_empty() {
        return Err(reason
            .recv_timeout(Duration::from_millis(200))
            .unwrap_or(NO_ANSWER)
            .into());
    }
    offers(rows, &video.name)
}

// The whole and the smaller video always answer together. Sound comes last,
// and only when the site has some.
fn offers(rows: Vec<Row>, name: &str) -> Result<Found> {
    let [whole, small, rest @ ..] = rows.as_slice() else {
        return Err(NO_ANSWER.into());
    };
    if !whole.picture {
        return Err(NO_ANSWER.into());
    }
    let offer = |row: &Row| Offer {
        lines: row.lines,
        bytes: row.bytes,
    };
    let lighter = small.lines < whole.lines && small.lines.is_some()
        || small.lines == whole.lines
            && small
                .bytes
                .zip(whole.bytes)
                .is_some_and(|(s, w)| s < w / 10 * 9);
    Ok(Found {
        title: if whole.title.is_empty() {
            name.to_owned()
        } else {
            whole.title.clone()
        },
        duration: whole.duration,
        whole: offer(whole),
        small: lighter.then(|| offer(small)),
        sound: rest.first().filter(|row| row.sound).map(|row| Offer {
            lines: None,
            // Sound taken out of a video is far smaller than that video.
            bytes: if row.picture {
                row.duration.map(|ms| ms * 16)
            } else {
                row.bytes
            },
        }),
    })
}

/// What the helper has said so far. The picture and the sound can be two files,
/// so bytes that start again from zero belong to the next one.
#[derive(Default)]
struct Heard {
    receipt: Vec<u8>,
    before: u64,
    now: u64,
    total: u64,
}

impl Heard {
    fn line(&mut self, line: &[u8]) {
        let line = line.trim_ascii();
        if let Some(rest) = line.strip_prefix(b"ms ") {
            let mut words = rest.split(|b| *b == b' ').map(|word| {
                std::str::from_utf8(word)
                    .ok()
                    .and_then(|w| w.parse::<f64>().ok())
                    .filter(|n| n.is_finite() && *n >= 0.)
                    .map(|n| n as u64)
            });
            let Some(Some(done)) = words.next() else {
                return;
            };
            if done < self.now {
                self.before += self.now;
            }
            self.now = done;
            self.total = words.next().flatten().unwrap_or(0);
        } else if self.receipt.is_empty() && line.starts_with(b"{") && line.len() <= RECEIPT {
            self.receipt = line.to_vec();
        }
    }
    fn done(&self) -> u64 {
        self.before + self.now
    }
}

fn listen(stdout: std::process::ChildStdout, heard: &Mutex<Heard>) {
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        line.clear();
        match (&mut reader)
            .take(RECEIPT as u64 + 2)
            .read_until(b'\n', &mut line)
        {
            Ok(0) | Err(_) => return,
            Ok(_) => heard.lock().unwrap_or_else(|e| e.into_inner()).line(&line),
        }
    }
}

fn weight(dir: &Path) -> u64 {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.metadata().ok())
        .filter(|meta| meta.is_file())
        .map(|meta| meta.len())
        .sum()
}

fn size_words(bytes: u64) -> String {
    if bytes < 1_000_000_000 {
        format!("{} MB", bytes.div_ceil(1_000_000))
    } else {
        format!("{:.1} GB", bytes as f64 / 1e9)
    }
}

// The finished file is written while the downloaded one is still there.
fn room(dir: &Path, bytes: u64) -> Result<()> {
    let need = bytes.saturating_mul(2).saturating_add(RESERVE);
    if disk::free(dir)? < need {
        return Err(format!(
            "This download needs about {} free while it works. Free some space, or save to another drive.",
            size_words(need)
        ));
    }
    Ok(())
}

fn bring(
    video: &Video,
    want: Want,
    dir: &Path,
    parts: Option<&Path>,
    cancel: &AtomicBool,
    step: &mut impl FnMut(Step),
) -> Result<(Staging, Row)> {
    let job = Staging::new(dir)?;
    let raw = job.file();
    let format = match want {
        Want::Whole => picture(video.extractor, false),
        Want::Small => format!(
            "{}/{}",
            picture(video.extractor, true),
            picture(video.extractor, false)
        ),
        Want::Sound | Want::Mp3 => sound(video.extractor),
    };
    let (mut cmd, _room) = request(video, job.folder())?;
    if let Some(parts) = parts {
        // Streams keep yt-dlp's own downloader, which already fetches four pieces at once.
        let mut value = std::ffi::OsString::from("http:");
        value.push(parts);
        cmd.arg("--downloader").arg(value);
    }
    cmd.args([
        "--progress",
        "--newline",
        "--progress-template",
        PROGRESS,
        "--no-simulate",
        "--print",
        ROW,
        "--no-part",
        "--no-overwrites",
        "--no-mtime",
        "--retries",
        "5",
        "--fragment-retries",
        "5",
        // A missing piece must fail the job. It must never leave a gap.
        "--abort-on-unavailable-fragments",
        "--concurrent-fragments",
        "4",
        "--match-filters",
        VOD_FILTER,
        "--merge-output-format",
        "mp4",
        "-f",
        &format,
        "-o",
        "clip.mp4",
        "--",
        &video.url,
    ])
    .stdout(Stdio::piped());
    let mut child = launch(&mut cmd).map_err(|_| NOT_STARTED)?;
    let reason = watch_errors(&mut child, |prefix| {
        let reason = explain(prefix, NO_DOWNLOAD);
        let parts = String::from_utf8_lossy(prefix).contains("curl exited with code");
        if parts && refusal(prefix) != Refusal::Busy {
            PARTS_FAILED
        } else {
            reason
        }
    });
    let stdout = child.stdout.take().expect("piped helper output");
    let heard = Mutex::new(Heard::default());
    let facts = thread::scope(|scope| -> Result<Row> {
        scope.spawn(|| listen(stdout, &heard));
        let mut facts: Option<Row> = None;
        let mut moved = (Instant::now(), 0, 0);
        let mut shown = Step::Downloading { done: 0, total: 0 };
        step(shown);
        let status = (|| -> Result<_> {
            loop {
                let status = child.try_wait().map_err(|_| NO_DOWNLOAD)?;
                let (done, total, receipt) = {
                    let heard = heard.lock().unwrap_or_else(|e| e.into_inner());
                    let receipt = (facts.is_none() && !heard.receipt.is_empty())
                        .then(|| heard.receipt.clone());
                    (heard.done(), heard.before + heard.total, receipt)
                };
                if let Some(receipt) = receipt {
                    let row = row(&receipt)?;
                    if let Some(bytes) = row.bytes {
                        if bytes > LARGEST {
                            return Err(TOO_BIG.into());
                        }
                        room(dir, bytes)?;
                    }
                    facts = Some(row);
                }
                if status.is_some() {
                    return Ok(status);
                }
                cancelled(cancel)?;
                disk::check(dir)?;
                let held = weight(job.folder());
                if done > LARGEST || held > 2 * LARGEST {
                    return Err(TOO_BIG.into());
                }
                if (moved.1, moved.2) != (done, held) {
                    moved = (Instant::now(), done, held);
                } else if moved.0.elapsed() > Duration::from_secs(120) {
                    return Err(
                        "The site stopped sending, so the download was stopped. Try again.".into(),
                    );
                }
                let expected = facts.as_ref().and_then(|row| row.bytes).unwrap_or(0);
                let now = Step::Downloading {
                    done,
                    total: total.max(expected).max(done),
                };
                if now != shown {
                    shown = now;
                    step(now);
                }
                thread::sleep(Duration::from_millis(150));
            }
        })();
        if status.is_err() {
            stop(&mut child);
        }
        if !status?.is_some_and(|s| s.success()) || !raw.is_file() {
            return Err(reason
                .recv_timeout(Duration::from_millis(200))
                .unwrap_or(NO_DOWNLOAD)
                .into());
        }
        facts.ok_or_else(|| NO_DOWNLOAD.into())
    })?;
    Ok((job, facts))
}

pub fn fetch(
    video: &Video,
    want: Want,
    output: &Path,
    cancel: &AtomicBool,
    mut step: impl FnMut(Step),
) -> Result<(MediaInfo, fs::File)> {
    let output = destination_as(output, &[want.extension()])?;
    let dir = output.parent().ok_or("Choose a folder to save in.")?;
    cancelled(cancel)?;
    disk::check(dir)?;
    // A plain video file comes in parts, over a few connections. If that doesn't
    // work out, ask once more the plain way. A site that says slow down is heard.
    let helper = parts_helper();
    let (job, facts) = match bring(video, want, dir, helper.as_deref(), cancel, &mut step) {
        Err(why) if why == PARTS_FAILED => bring(video, want, dir, None, cancel, &mut step)?,
        result => result?,
    };
    let raw = job.file();
    cancelled(cancel)?;
    let (info, file) = if want.is_sound() {
        sound_file(&job, &raw, want == Want::Mp3, cancel, &mut step)?
    } else {
        picture_file(&job, &raw, &facts, cancel, &mut step)?
    };
    // Sites round their length to a second.
    let given = facts.duration.unwrap_or(0);
    if info.duration_ms + (given / 200).max(1500) < given {
        return Err(TOO_SHORT.into());
    }
    let done = fs::File::open(&file).map_err(|_| UNREADABLE)?;
    if done.metadata().map_err(|_| UNREADABLE)?.len() > LARGEST {
        return Err(TOO_BIG.into());
    }
    publish_staged(&file, &output, dir, cancel)?;
    Ok((info, done))
}

// The helper named this file. Read only plain media containers from it, so a
// playlist or a script can never open something else.
fn raw_input(cmd: &mut Command, path: &Path) {
    cmd.args([
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,aac,mpegts,ogg",
        "-i",
    ])
    .arg(path);
}

struct Tracks {
    picture: Option<(bool, bool)>,
    sound: Option<String>,
    duration_ms: u64,
}

/// `picture` holds whether it can be copied as it is, and whether it is HDR.
fn tracks(path: &Path, cancel: &AtomicBool) -> Result<Tracks> {
    let mut cmd = tool("ffprobe")?;
    cmd.args([
        "-show_entries",
        "stream=codec_type,codec_name,pix_fmt,color_transfer,width,height:stream_disposition=attached_pic:format=duration",
        "-of",
        "json",
    ]);
    raw_input(&mut cmd, path);
    let data = run(&mut cmd, cancel, 60, |_| Ok(()), UNREADABLE)?;
    let value: serde_json::Value = serde_json::from_slice(&data).map_err(|_| UNREADABLE)?;
    let mut found = Tracks {
        picture: None,
        sound: None,
        duration_ms: value["format"]["duration"]
            .as_str()
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|s| s.is_finite() && *s > 0.)
            .map_or(0, |s| (s * 1000.) as u64),
    };
    for stream in value["streams"].as_array().ok_or(UNREADABLE)? {
        match stream["codec_type"].as_str() {
            Some("video")
                if found.picture.is_none() && stream["disposition"]["attached_pic"] != 1 =>
            {
                let even = |key: &str| stream[key].as_u64().is_some_and(|n| n > 0 && n % 2 == 0);
                let hdr = matches!(
                    stream["color_transfer"].as_str(),
                    Some("smpte2084" | "arib-std-b67")
                );
                let copy = stream["codec_name"] == "h264"
                    && matches!(stream["pix_fmt"].as_str(), Some("yuv420p" | "yuvj420p"))
                    && even("width")
                    && even("height");
                found.picture = Some((copy, hdr));
            }
            Some("audio") if found.sound.is_none() => {
                found.sound = Some(stream["codec_name"].as_str().unwrap_or("").to_owned());
            }
            _ => {}
        }
    }
    Ok(found)
}

fn part(us: u64, whole_ms: u64) -> f32 {
    (us as f32 / (whole_ms.max(1) as f32 * 1000.)).min(1.)
}

fn picture_file(
    job: &Staging,
    raw: &Path,
    facts: &Row,
    cancel: &AtomicBool,
    step: &mut impl FnMut(Step),
) -> Result<(MediaInfo, PathBuf)> {
    let found = tracks(raw, cancel)?;
    let (copy, hdr) = found.picture.ok_or(UNREADABLE)?;
    if hdr {
        return Err(
            "This video is only offered in HDR. Desktop saves standard video for now.".into(),
        );
    }
    if found.sound.is_none() && !facts.silent {
        return Err("The download has no sound, and the site doesn’t say the video is silent. It wasn’t saved. Try again.".into());
    }
    let whole = found.duration_ms;
    let file = job.folder().join("clip.done.mp4");
    let mut cmd = tool("ffmpeg")?;
    cmd.args(["-progress", "pipe:1", "-nostats"]);
    raw_input(&mut cmd, raw);
    cmd.args([
        "-map",
        "0:V:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
    ]);
    if copy {
        cmd.args(["-c:v", "copy"]);
    } else {
        cmd.args([
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "19",
            "-threads",
            "4",
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-pix_fmt",
            "yuv420p",
            "-fps_mode",
            "vfr",
            "-enc_time_base:v",
            "1:90000",
            "-bf",
            "0",
        ]);
    }
    if found.sound.as_deref() == Some("aac") {
        cmd.args(["-c:a", "copy"]);
    } else {
        cmd.args(["-c:a", "aac", "-b:a", "160k"]);
    }
    cmd.args(["-movflags", "+faststart", "-f", "mp4"])
        .arg(&file);
    let dir = job.folder().to_owned();
    run(
        &mut cmd,
        cancel,
        21600,
        |us| {
            disk::check(&dir)?;
            let part = part(us, whole);
            step(if copy {
                Step::Checking { part: part / 2. }
            } else {
                Step::Converting { part }
            });
            Ok(())
        },
        UNREADABLE,
    )?;
    // Free that space before the last check reads the finished file.
    let _ = fs::remove_file(raw);
    let info = probe(&file, cancel)?;
    if info.has_audio != found.sound.is_some() || info.mp3_audio {
        return Err(UNREADABLE.into());
    }
    let mut check = tool("ffmpeg")?;
    check.args(["-progress", "pipe:1", "-nostats"]);
    input(&mut check, &file);
    check.args(["-map", "0:V:0", "-map", "0:a:0?"]);
    // A converted picture is ours, so decode it all. A copied one arrived whole
    // or not at all: read every packet, which stays quick for a long video.
    if copy {
        check.args(["-c", "copy"]);
    }
    check.args(["-abort_on", "empty_output_stream", "-f", "null", "-"]);
    run(
        &mut check,
        cancel,
        21600,
        |us| {
            let part = part(us, whole);
            step(Step::Checking {
                part: if copy { 0.5 + part / 2. } else { part },
            });
            Ok(())
        },
        UNREADABLE,
    )?;
    Ok((info, file))
}

fn sound_file(
    job: &Staging,
    raw: &Path,
    mp3: bool,
    cancel: &AtomicBool,
    step: &mut impl FnMut(Step),
) -> Result<(MediaInfo, PathBuf)> {
    let found = tracks(raw, cancel)?;
    let codec = found.sound.ok_or(NO_SOUND)?;
    let copy = !mp3 && codec == "aac";
    let file = job.folder().join(if mp3 {
        "clip.done.mp3"
    } else {
        "clip.done.m4a"
    });
    let mut cmd = tool("ffmpeg")?;
    cmd.args(["-progress", "pipe:1", "-nostats"]);
    raw_input(&mut cmd, raw);
    cmd.args([
        "-map",
        "0:a:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
    ]);
    match (copy, mp3) {
        (true, _) => cmd.args(["-c:a", "copy", "-movflags", "+faststart", "-f", "mp4"]),
        (_, true) => cmd.args(["-c:a", "libmp3lame", "-b:a", "192k", "-f", "mp3"]),
        _ => cmd.args([
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
        ]),
    };
    cmd.arg(&file);
    let whole = found.duration_ms;
    let dir = job.folder().to_owned();
    run(
        &mut cmd,
        cancel,
        21600,
        |us| {
            disk::check(&dir)?;
            let part = part(us, whole);
            step(if copy {
                Step::Checking { part: part / 2. }
            } else {
                Step::Converting { part }
            });
            Ok(())
        },
        "Couldn’t save the sound. If you chose MP3, try M4A.",
    )?;
    let _ = fs::remove_file(raw);
    let info = super::super::sound(&file, cancel)?;
    let mut check = tool("ffmpeg")?;
    check.args(["-progress", "pipe:1", "-nostats"]);
    sound_input(&mut check, &file);
    check.args([
        "-map",
        "0:a:0",
        "-abort_on",
        "empty_output_stream",
        "-f",
        "null",
        "-",
    ]);
    run(
        &mut check,
        cancel,
        21600,
        |us| {
            step(Step::Checking {
                part: 0.5 + part(us, whole) / 2.,
            });
            Ok(())
        },
        UNREADABLE,
    )?;
    Ok((info, file))
}

#[cfg(all(test, windows))]
mod tests;

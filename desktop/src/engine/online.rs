//! One public, permitted VOD. Never pass raw clipboard input to a process.
use super::*;

pub mod fetch;

const INVALID: &str =
    "That link can’t be used. Paste the full link to one video, starting with https://.";
const PAGE: &str = "That page isn’t one video. Open the video itself on YouTube, Twitch, TikTok, Instagram, X or Reddit, then copy its link.";
const SHORT: &str =
    "That’s a short link. Open it in your browser, then copy the address from there.";
const FAILED: &str = "Couldn’t save this section. Check the link, your connection and the times. Videos that need a sign-in, live streams and protected videos can’t be saved.";
const NOT_STARTED: &str = "yt-dlp didn’t start. Try again. If that doesn’t help, delete yt-dlp.exe from the Tools folder and set it up again.";
const NODE: &str = "Links need Node.js 22 or later. Choose Set up on the link screen.";

#[derive(Debug)]
pub struct Video {
    pub name: String,
    pub(crate) url: String,
    extractor: &'static str,
}

fn digits(value: &str) -> bool {
    (1..=24).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit())
}
fn token(value: &str) -> bool {
    (1..=80).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn video(name: String, url: String, extractor: &'static str) -> Result<Video> {
    Ok(Video {
        name,
        url,
        extractor,
    })
}

pub fn parse(link: &str) -> Result<Video> {
    if link.len() > 2048 || link.contains('\\') || link.chars().any(char::is_whitespace) {
        return Err(INVALID.into());
    }
    let u = tauri::Url::parse(link).map_err(|_| INVALID)?;
    if u.scheme() != "https"
        || u.port().is_some()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(INVALID.into());
    }
    let path = u.path();
    let host = u
        .host_str()
        .ok_or(INVALID)?
        .strip_prefix("www.")
        .unwrap_or(u.host_str().unwrap());
    // Phones and older sites share the same post under another name.
    let host = match host {
        "m.twitch.tv" => "twitch.tv",
        "mobile.twitter.com" | "mobile.x.com" => "x.com",
        "old.reddit.com" | "new.reddit.com" => "reddit.com",
        "m.tiktok.com" => "tiktok.com",
        _ => host,
    };
    let parts: Vec<_> = path.trim_matches('/').split('/').collect();
    match (host, parts.as_slice()) {
        // Following these would ask a site for something the person can’t see yet.
        ("vm.tiktok.com" | "vt.tiktok.com" | "v.redd.it" | "redd.it" | "t.co", [_])
        | ("tiktok.com", ["t", _])
        | ("reddit.com", ["r" | "u" | "user", _, "s", _]) => {
            return Err(SHORT.into());
        }
        ("twitch.tv", ["videos", n] | [_, "v" | "video", n]) if digits(n) => {
            return video(
                format!("Twitch-{n}"),
                format!("https://www.twitch.tv/videos/{n}"),
                "twitch:vod",
            );
        }
        ("clips.twitch.tv", [slug]) | ("twitch.tv", [_, "clip", slug]) if token(slug) => {
            return video(
                format!("Twitch-{slug}"),
                format!("https://clips.twitch.tv/{slug}"),
                "twitch:clips",
            );
        }
        ("tiktok.com", [who, "video", n])
            if digits(n) && who.starts_with('@') && who[1..].split('.').all(token) =>
        {
            return video(
                format!("TikTok-{n}"),
                format!("https://www.tiktok.com/{who}/video/{n}"),
                "TikTok",
            );
        }
        ("instagram.com", [kind, n] | [_, kind, n])
            if matches!(*kind, "reel" | "reels" | "p")
                && token(n)
                && !u.query_pairs().any(|(key, _)| key == "img_index") =>
        {
            let kind = if *kind == "reels" { "reel" } else { kind };
            return video(
                format!("Instagram-{n}"),
                format!("https://www.instagram.com/{kind}/{n}/"),
                "Instagram",
            );
        }
        ("x.com" | "twitter.com", [who, "status", n] | [who, "status", n, "photo", _])
            if token(who) && digits(n) =>
        {
            return video(
                format!("X-{n}"),
                format!("https://x.com/{who}/status/{n}"),
                "twitter",
            );
        }
        ("x.com" | "twitter.com", [who, "status", n, "video", index])
            if token(who) && digits(n) && matches!(*index, "1" | "2" | "3" | "4") =>
        {
            return video(
                format!("X-{n}-{index}"),
                format!("https://x.com/{who}/status/{n}/video/{index}"),
                "twitter",
            );
        }
        ("reddit.com", [scope, sub, "comments", n] | [scope, sub, "comments", n, _])
            if matches!(*scope, "r" | "user")
                && token(sub)
                && token(n)
                && n.bytes().all(|b| b.is_ascii_alphanumeric()) =>
        {
            return video(
                format!("Reddit-{n}"),
                format!("https://www.reddit.com/{scope}/{sub}/comments/{n}/"),
                "Reddit",
            );
        }
        _ => {}
    }
    let mut ids = u.query_pairs().filter(|(k, _)| k == "v");
    let value = match u.host_str() {
        Some("youtu.be") => path.trim_matches('/').to_owned(),
        Some("www.youtube.com" | "youtube.com" | "m.youtube.com" | "music.youtube.com") => {
            match parts.as_slice() {
                ["watch"] => ids.next().ok_or(PAGE)?.1.into_owned(),
                ["shorts" | "live" | "embed", id] => (*id).to_owned(),
                _ => return Err(PAGE.into()),
            }
        }
        _ => return Err(PAGE.into()),
    };
    if ids.next().is_some()
        || value.len() != 11
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err(INVALID.into());
    }
    video(
        format!("YouTube-{value}"),
        format!("https://www.youtube.com/watch?v={value}"),
        "youtube",
    )
}

pub fn range(start: u64, end: u64) -> Result<u64> {
    match end.checked_sub(start) {
        Some(n @ 1000..=60000) if end <= 604800000 => Ok(n),
        _ => Err("Choose a section between 1 and 60 seconds.".into()),
    }
}

pub(super) fn stop(child: &mut std::process::Child) {
    // yt-dlp owns a JS runtime and an encoder. Stop this job's tree, not all encoders.
    #[cfg(windows)]
    if let Some(root) = env::var_os("SystemRoot") {
        use std::os::windows::process::CommandExt;
        let _ = Command::new(PathBuf::from(root).join("System32/taskkill.exe"))
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .creation_flags(0x08000000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The Momentsnip Tools folder under LOCALAPPDATA, where yt-dlp.exe goes. Not created here.
pub fn tools_folder() -> Result<PathBuf> {
    let base = PathBuf::from(
        env::var_os("LOCALAPPDATA")
            .ok_or("Windows didn’t report an app data folder. Reopen Momentsnip.")?,
    );
    Ok(base.join("Momentsnip").join("Tools"))
}

/// The yt-dlp release the save arguments were tested with. README links the same one.
pub(super) const TESTED_HELPER: (u32, u32, u32) = (2026, 12, 12);
const HELPER_MISSING: &str = "yt-dlp isn’t set up. Choose Set up on the link screen.";
const HELPER_SILENT: &str = "The yt-dlp.exe in the Tools folder didn’t report its version. Choose Set up on the link screen to replace it.";
const HELPER_OLD: &str =
    "Links need yt-dlp 2026.12.12 or later. Choose Set up on the link screen to replace yours.";

/// What the Tools folder holds, for the setup card and for `save`.
#[derive(Debug, Eq, PartialEq)]
pub enum Helper {
    Missing,
    /// Found, but its version hasn't been asked for yet. `save` asks first.
    Unchecked,
    /// The file ran but did not print a yt-dlp version in time.
    Silent,
    Old((u32, u32, u32)),
    Ready(PathBuf),
}

/// With `run` false this starts nothing, so the first screen never waits on
/// yt-dlp. It reports a version only if an earlier run already read it.
pub fn helper(run: bool) -> Result<Helper> {
    let path = tools_folder()?.join("yt-dlp.exe");
    if !disk::local(&path) || !path.is_file() {
        return Ok(Helper::Missing);
    }
    let found = if run {
        helper_version(&path)
    } else {
        match known_version(&path) {
            Some(found) => Some(found),
            None => return Ok(Helper::Unchecked),
        }
    };
    Ok(match found {
        None => Helper::Silent,
        Some(found) if found < TESTED_HELPER => Helper::Old(found),
        Some(_) => Helper::Ready(path),
    })
}

pub fn link_helper() -> Result<PathBuf> {
    match helper(true)? {
        Helper::Ready(path) => Ok(path),
        Helper::Missing => Err(HELPER_MISSING.into()),
        Helper::Unchecked | Helper::Silent => Err(HELPER_SILENT.into()),
        Helper::Old(_) => Err(HELPER_OLD.into()),
    }
}

type Seen = Option<(PathBuf, u64, std::time::SystemTime, (u32, u32, u32))>;
static SEEN: std::sync::Mutex<Seen> = std::sync::Mutex::new(None);

fn stamp(path: &Path) -> Option<(u64, std::time::SystemTime)> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

fn remembered(
    seen: &Seen,
    path: &Path,
    stamp: (u64, std::time::SystemTime),
) -> Option<(u32, u32, u32)> {
    match seen {
        Some((known, len, time, version)) if known == path && (*len, *time) == stamp => {
            Some(*version)
        }
        _ => None,
    }
}

/// The version an earlier run read, if the file hasn't changed since. Never waits.
fn known_version(path: &Path) -> Option<(u32, u32, u32)> {
    let stamp = stamp(path)?;
    remembered(&*SEEN.try_lock().ok()?, path, stamp)
}

/// `yt-dlp --version`, remembered until the file's size or time changes.
/// A silent run is not remembered, so Check again after a slow first start works.
pub(super) fn helper_version(path: &Path) -> Option<(u32, u32, u32)> {
    let stamp = stamp(path)?;
    // Held through the run so Check again and a save never start two probes.
    let mut seen = SEEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(version) = remembered(&seen, path, stamp) {
        return Some(version);
    }
    let mut cmd = Command::new(path);
    cmd.args(["--ignore-config", "--version"]);
    let _room = scratch::unpack_here(&mut cmd).ok();
    // The packaged helper unpacks itself on first start, which antivirus may scan.
    let version = ytdlp_version(&first_line(cmd, Duration::from_secs(15))?)?;
    *seen = Some((path.to_owned(), stamp.0, stamp.1, version));
    Some(version)
}

/// Official builds print `YYYY.MM.DD`, and nightly builds add `.HHMMSS`.
fn ytdlp_version(text: &str) -> Option<(u32, u32, u32)> {
    let mut parts = text.trim().split('.');
    let mut number = |width: std::ops::RangeInclusive<usize>| {
        parts
            .next()
            .filter(|p| width.contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|p| p.parse::<u32>().ok())
    };
    let version = (number(4..=4)?, number(1..=2)?, number(1..=2)?);
    let build_ok = match parts.next() {
        None => true,
        Some(build) => {
            !build.is_empty() && build.len() <= 6 && build.bytes().all(|b| b.is_ascii_digit())
        }
    };
    let date_ok = (1..=12).contains(&version.1) && (1..=31).contains(&version.2);
    (build_ok && date_ok && parts.next().is_none()).then_some(version)
}

/// Runs a tool's version flag with no console window and no input. Ends the
/// whole process tree after `limit`. Returns at most 128 bytes of output.
pub(super) fn first_line(mut cmd: Command, limit: Duration) -> Option<String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(dir) = Path::new(cmd.get_program()).parent().map(Path::to_path_buf) {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = launch(&mut cmd).ok()?;
    let clock = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if clock.elapsed() < limit => thread::sleep(Duration::from_millis(20)),
            _ => {
                stop(&mut child);
                return None;
            }
        }
    }
    let mut text = String::new();
    child
        .stdout
        .take()?
        .take(128)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

pub fn node_path() -> Option<PathBuf> {
    tool_folders()
        .into_iter()
        .map(|p| p.join("node.exe"))
        .find(|p| p.is_file())
}

/// Runs `node --version` with no console window and a 3 s limit. No network.
pub fn node_major(node: &Path) -> Option<u32> {
    let mut cmd = Command::new(node);
    cmd.arg("--version").env_remove("NODE_OPTIONS");
    first_line(cmd, Duration::from_secs(3))?
        .trim()
        .strip_prefix('v')?
        .split('.')
        .next()?
        .parse()
        .ok()
}

/// Node.js 22 or later, as the setup steps say.
pub fn node_ready() -> Result<PathBuf> {
    let node = node_path().ok_or(NODE)?;
    if node_major(&node).is_some_and(|major| major >= 22) {
        Ok(node)
    } else {
        Err(NODE.into())
    }
}

/// The checks `save` makes, run before the save dialog so setup problems come first.
pub fn tools_ready() -> Result<()> {
    tool_dir()?;
    link_helper()?;
    node_ready()?;
    Ok(())
}

// A video-only stream is a last resort. It is never a replacement for a
// soundtrack we failed to fetch. Keep the separate YouTube policy unchanged.
fn format_for(extractor: &str, compact: bool) -> &'static str {
    match extractor {
        "youtube" => {
            "bv[protocol=https][vcodec^=avc1][height<=1080]+ba[protocol=https][acodec^=mp4a][audio_channels<=2]/b[protocol=https][vcodec^=avc1][acodec^=mp4a][height<=1080]"
        }
        // Prefer the output resolution when Twitch offers it. A lower rung
        // would lose detail, so keep the normal fallback for sparse ladders.
        "twitch:vod" if compact => concat!(
            r#"b[protocol^=m3u8][url^="https://"][height=720]/"#,
            "bv[protocol=https][height<=1080]+ba[protocol=https]/b[protocol=https][height<=1080]/",
            r#"b[protocol^=m3u8][url^="https://"][height<=1080]/"#,
            "bv[protocol=https][height<=1080][acodec=none]"
        ),
        "twitch:vod" | "twitch:clips" => concat!(
            "bv[protocol=https][height<=1080]+ba[protocol=https]/b[protocol=https][height<=1080]/",
            r#"b[protocol^=m3u8][url^="https://"][height<=1080]/"#,
            "bv[protocol=https][height<=1080][acodec=none]"
        ),
        _ => concat!(
            "bv[protocol=https][height<=1920]+ba[protocol=https]/b[protocol=https][height<=1920]/",
            r#"b[protocol^=m3u8][url^="https://"][height<=1080]/"#,
            "bv[protocol=https][height<=1920][acodec=none]"
        ),
    }
}

// Keep only the codec projection, never extractor JSON, signed URLs or titles.
// Including protocol preserves rows where the audio codec is unknown.
// Single-format posts can expose the codec only on the selected entry.
const CODECS: &str =
    r#"video:{"selected":%(.{protocol,acodec})j,"formats":%(formats.:.{protocol,acodec})j}"#;
// Some scheduled posts expose only live_status, not an is_upcoming flag.
// Preserve ordinary VODs, ended broadcasts and formats without a status.
const VOD_FILTER: &str = "!is_live & !is_upcoming & live_status!=?is_live & live_status!=?is_upcoming & playlist_count<=?1";
struct CodecReceipt(PathBuf);

impl Drop for CodecReceipt {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn confirms_silence(path: &Path) -> bool {
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let mut data = Vec::new();
    file.take(65537).read_to_end(&mut data).is_ok() && data.len() <= 65536 && silent(&data)
}

fn silent(receipt: &[u8]) -> bool {
    let Ok(receipt) = serde_json::from_slice::<serde_json::Value>(receipt) else {
        return false;
    };
    receipt["selected"]["acodec"] == "none"
        && receipt["formats"]
            .as_array()
            .is_some_and(|rows| rows.iter().all(|row| row["acodec"] == "none"))
}

// Duration of the video alone cannot catch a shifted start or truncated audio.
// Validate each track independently before moving the file to its final name.
fn verify_timing(file: &Path, duration: u64, audio: bool, cancel: &AtomicBool) -> Result<()> {
    let mut cmd = tool("ffprobe")?;
    cmd.args([
        "-show_entries",
        "stream=codec_type,start_time,duration",
        "-of",
        "json",
    ]);
    input(&mut cmd, file);
    let data = run(&mut cmd, cancel, 20, |_| Ok(()), FAILED)?;
    let value: serde_json::Value = serde_json::from_slice(&data).map_err(|_| FAILED)?;
    let streams = value["streams"].as_array().ok_or(FAILED)?;
    let mut video_tracks = 0;
    let mut sound_tracks = 0;
    for stream in streams {
        match stream["codec_type"].as_str() {
            Some("video") => video_tracks += 1,
            Some("audio") => sound_tracks += 1,
            _ => continue,
        }
        let ms = |key: &str| -> Result<f64> {
            stream[key]
                .as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .map(|v| v * 1000.)
                .ok_or_else(|| FAILED.into())
        };
        let start = ms("start_time")?;
        if start.abs() > 100. || (start + ms("duration")? - duration as f64).abs() > 100. {
            return Err("The picture or sound started late or ended at the wrong time. Try a shorter section or open your own copy.".into());
        }
    }
    if video_tracks != 1 || sound_tracks != usize::from(audio) {
        return Err(FAILED.into());
    }
    Ok(())
}

// yt-dlp's socket timeout does not reach its FFmpeg subprocess. Bound idle
// reads (microseconds) and allow a seekable HTTP input to resume at the next
// byte. Do not retry HTTP refusals, non-seekable streams or normal EOF.
// The whole-job deadline, cancellation and post-cut checks still apply.
const HTTP_INPUT: &str = "-rw_timeout 3000000 -reconnect 1 -reconnect_delay_max 3";

fn encode_args(compact: bool) -> String {
    // yt-dlp parses these arguments with shlex. Single quotes preserve the
    // escaped filter commas. All arguments are constants owned by Desktop.
    let base = "ffmpeg_o:-xerror -c:v libx264 -preset veryfast -threads 4 -c:a aac -ac 2 -fps_mode vfr -enc_time_base:v 1:90000";
    if compact {
        format!("{base} -vf '{COMPACT_SCALE}' {}", COMPACT_CODEC.join(" "))
    } else {
        format!("{base} -pix_fmt yuv420p")
    }
}

// Separate video/audio downloads and temporary files count too, even before
// the final clip exists. Work only in this job's private staging directory.
fn check_staging(dir: &Path) -> Result<()> {
    let mut total = 0u64;
    for entry in fs::read_dir(dir).map_err(|_| FAILED)? {
        let entry = entry.map_err(|_| FAILED)?;
        let meta = match entry.metadata() {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(FAILED.into()),
        };
        if !meta.is_file() {
            return Err(FAILED.into());
        }
        total = total.saturating_add(meta.len());
        if total > 256 * 1024 * 1024 {
            return Err("Temporary video files exceeded 256 MB. Choose a shorter section.".into());
        }
    }
    Ok(())
}

/// What can help after a link fails. "copy" when no other try can work, and
/// "refresh" when the site may have changed since this yt-dlp came out.
pub fn next_step(why: &str) -> &'static str {
    match why {
        fetch::SIGN_IN | fetch::PROTECTED | SIGN_IN | REDDIT_SIGN_IN => "copy",
        FAILED | fetch::NO_DOWNLOAD | fetch::NO_ANSWER => "refresh",
        _ => "",
    }
}

const SIGN_IN: &str = "The site requires sign-in for this link. Desktop does not use your browser login. Choose Open my copy instead to keep these times.";
const REDDIT_SIGN_IN: &str = "Reddit requires sign-in for this link. Desktop does not use your browser login. In Momentsnip on the post, use Save clip, then choose Open a clip saved in Chrome.";

// The helper can include private URLs and titles in stderr. Classify a bounded
// prefix in memory, never relay it to the UI or write it to the job folder.
fn link_failure(extractor: &str, diagnostic: &[u8]) -> &'static str {
    match refusal(diagnostic) {
        Refusal::Busy => {
            "The site is limiting downloads. Wait before trying again, or choose Open my copy instead to keep these times."
        }
        Refusal::SignIn if extractor == "Reddit" => REDDIT_SIGN_IN,
        Refusal::SignIn => SIGN_IN,
        Refusal::Protected => fetch::PROTECTED,
        Refusal::Other => FAILED,
    }
}

#[derive(Debug, Eq, PartialEq)]
enum Refusal {
    Busy,
    SignIn,
    Protected,
    Other,
}

fn refusal(diagnostic: &[u8]) -> Refusal {
    let message = String::from_utf8_lossy(diagnostic).to_ascii_lowercase();
    let says = |words: &[&str]| words.iter().any(|w| message.contains(w));
    if says(&["http error 429", "429 too many requests"]) {
        Refusal::Busy
    } else if says(&[
        "account authentication is required",
        "sign in to confirm",
        "login required",
    ]) {
        Refusal::SignIn
    } else if says(&["drm protected", "drm protection"]) {
        Refusal::Protected
    } else {
        Refusal::Other
    }
}

/// One request for one checked link, and the folder yt-dlp unpacks to. Callers
/// add only constant arguments and end with `--` and the rebuilt URL.
fn request(video: &Video, dir: &Path) -> Result<(Command, Staging)> {
    let helper = link_helper()?;
    let ffmpeg = tool("ffmpeg")?;
    let bin = Path::new(ffmpeg.get_program()).parent().ok_or(FAILED)?;
    let node = node_ready()?;
    let extractor = if video.extractor == "twitter" && !video.url.contains("/video/") {
        "twitter|twitter:broadcast"
    } else {
        video.extractor
    };
    let mut cmd = Command::new(helper);
    cmd.current_dir(dir)
        .env_remove("FFREPORT")
        .env_remove("NODE_OPTIONS")
        .args([
            "--ignore-config",
            "--no-plugin-dirs",
            "--no-cache-dir",
            "--no-remote-components",
            "--no-playlist",
            "--playlist-items",
            "1",
            "--use-extractors",
            &format!("^({extractor})$"),
            "--no-js-runtimes",
            "--js-runtimes",
        ])
        .arg(format!("node:{}", node.display()))
        .arg("--ffmpeg-location")
        .arg(bin)
        .args(["--quiet", "--socket-timeout", "15"])
        .stdin(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let room = scratch::unpack_here(&mut cmd)?;
    Ok((cmd, room))
}

/// Classify the first diagnostics, then keep draining so nothing blocks on a full pipe.
fn watch_errors<T: Send + 'static>(
    child: &mut std::process::Child,
    read: impl FnOnce(&[u8]) -> T + Send + 'static,
) -> std::sync::mpsc::Receiver<T> {
    let mut stderr = child.stderr.take().expect("piped helper stderr");
    let (send, reason) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let mut prefix = Vec::new();
        let _ = stderr.by_ref().take(16 * 1024).read_to_end(&mut prefix);
        let _ = send.send(read(&prefix));
        drop(prefix);
        let _ = std::io::copy(&mut stderr, &mut std::io::sink());
    });
    reason
}

pub fn save(
    link: &str,
    output: &Path,
    start: u64,
    end: u64,
    compact: bool,
    cancel: &AtomicBool,
) -> Result<(MediaInfo, fs::File)> {
    let video = parse(link)?;
    let duration = range(start, end)?;
    let output = destination_as(output, &["mp4"])?;
    let dir = output.parent().unwrap();
    cancelled(cancel)?;
    disk::check_room(dir, if compact { compact_budget(duration) } else { 0 })?;
    let job = Staging::new(dir)?;
    let (mut cmd, _room) = request(&video, job.folder())?;
    let file = job.file();
    let format = format_for(video.extractor, compact);
    // Output threads alone do not bound decoder surfaces on many-core PCs.
    let input = if compact && video.extractor == "twitch:vod" {
        format!("ffmpeg_i:{HTTP_INPUT} -threads:v 2 -filter_threads 2")
    } else {
        format!("ffmpeg_i:{HTTP_INPUT}")
    };
    let receipt = CodecReceipt(job.folder().join("clip.codecs.json"));
    let metadata = fs::File::create_new(&receipt.0).map_err(|_| FAILED)?;
    cmd.args([
        "--no-progress",
        "--no-simulate",
        "--print",
        CODECS,
        "--no-part",
        "--no-overwrites",
        "--retries",
        "1",
        "--match-filters",
        VOD_FILTER,
        "--download-sections",
        &format!("*{}-{}", timestamp(start), timestamp(end)),
        "--force-keyframes-at-cuts",
        "--merge-output-format",
        "mp4",
        "--downloader-args",
        &input,
        "--downloader-args",
        &encode_args(compact),
        "-f",
        format,
        "-o",
        "clip.mp4",
        "--",
        &video.url,
    ])
    .stdout(Stdio::from(metadata));
    let mut child = launch(&mut cmd).map_err(|_| NOT_STARTED)?;
    let site = video.extractor;
    let reason = watch_errors(&mut child, move |prefix| link_failure(site, prefix));
    let clock = Instant::now();
    let completed = (|| -> Result<_> {
        loop {
            if let Some(status) = child.try_wait().map_err(|_| FAILED)? {
                return Ok(status);
            }
            cancelled(cancel)?;
            disk::check(dir)?;
            check_staging(job.folder())?;
            if clock.elapsed() > Duration::from_secs(240) {
                return Err(
                    "The video site took too long, so the save was stopped. Try again, or choose a shorter section."
                        .into(),
                );
            }
            if fs::metadata(&file).is_ok_and(|v| v.len() > 128 * 1024 * 1024) {
                return Err("This section is over 128 MB. Choose a shorter section.".into());
            }
            thread::sleep(Duration::from_millis(125));
        }
    })();
    if completed.is_err() {
        stop(&mut child);
    }
    if !completed?.success() || !file.is_file() {
        // A descendant could still hold the pipe. Never extend the job indefinitely.
        return Err(reason
            .recv_timeout(Duration::from_millis(200))
            .unwrap_or(FAILED)
            .into());
    }
    cancelled(cancel)?;
    check_staging(job.folder())?;
    let meta = fs::symlink_metadata(&file).map_err(|_| FAILED)?;
    if !meta.is_file() || meta.len() > 128 * 1024 * 1024 {
        return Err("The section couldn’t be used, so the clip wasn’t saved. Choose a shorter section and try again.".into());
    }
    let info = probe(&file, cancel)?;
    if !info.has_audio && (video.extractor == "youtube" || !confirms_silence(&receipt.0)) {
        return Err("The clip has no sound and the source could not be confirmed as silent. Open your own copy to keep the audio.".into());
    }
    if info.mp3_audio || info.duration_ms.abs_diff(duration) > 100 {
        return Err(
            "The section was incomplete or had incompatible sound. Try a shorter section or open your own copy.".into(),
        );
    }
    verify_timing(&file, duration, info.has_audio, cancel)?;
    let verified = verify_and_publish(&file, &output, cancel, |_| Ok(()))?;
    Ok((info, verified))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_official_and_nightly_ytdlp_versions_only() {
        assert_eq!(ytdlp_version("2026.12.12\r\n"), Some((2026, 12, 12)));
        assert_eq!(ytdlp_version("2026.12.20.031244"), Some((2026, 12, 20)));
        assert_eq!(ytdlp_version("2025.1.2"), Some((2025, 1, 2)));
        for other in [
            "",
            "v24.11.1",
            "Python 3.12.1",
            "12.12.2026",
            "2026.13.01",
            "2026.12.32",
            "2026.12.12.",
            "2026.12.12.1.2",
            "2026.12.12-dev",
        ] {
            assert_eq!(ytdlp_version(other), None, "{other:?}");
        }
        assert!((2026, 11, 30) < TESTED_HELPER && (2027, 1, 1) > TESTED_HELPER);
        assert!(HELPER_OLD.contains("2026.12.12"));
    }

    #[test]
    fn a_failed_link_says_what_can_help() {
        let next = |text: &[u8]| next_step(link_failure("twitter", text));
        assert_eq!(next(b"ERROR: login required"), "copy");
        assert_eq!(next(b"ERROR: this video is DRM protected"), "copy");
        assert_eq!(next(b"ERROR: Unable to extract player response"), "refresh");
        assert_eq!(next(b"HTTP Error 429: Too Many Requests"), "");
        assert_eq!(next_step(link_failure("Reddit", b"login required")), "copy");
        assert_eq!(next_step("Cancelled"), "");
    }

    #[test]
    #[cfg(windows)]
    fn version_probe_reads_output_and_stops_a_stuck_tool() {
        let cmd_exe = || {
            Command::new(
                PathBuf::from(env::var_os("SystemRoot").unwrap())
                    .join("System32")
                    .join("cmd.exe"),
            )
        };
        // Backslashes only: cmd.exe reads a `/` in its own path as a switch.
        let mut echo = cmd_exe();
        echo.args(["/D", "/C", "echo 2026.12.12"]);
        let text = first_line(echo, Duration::from_secs(5)).expect("echo output");
        assert_eq!(ytdlp_version(&text), Some(TESTED_HELPER));
        let mut stuck = cmd_exe();
        // Loopback only: waits about 30 s unless the probe stops it.
        stuck.args(["/D", "/C", "ping -n 30 127.0.0.1"]);
        let clock = Instant::now();
        assert_eq!(first_line(stuck, Duration::from_millis(300)), None);
        assert!(clock.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn desktop_text_has_no_double_encoded_punctuation() {
        // UTF-8 punctuation read as Windows-1252 starts with these two characters.
        let garbled = concat!('\u{e2}', '\u{20ac}');
        fn walk(dir: &Path, found: &mut Vec<PathBuf>) {
            for entry in fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(&path, found);
                } else if path
                    .extension()
                    .is_some_and(|e| ["rs", "js", "html", "css", "json"].iter().any(|x| e == *x))
                {
                    found.push(path);
                }
            }
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut files = Vec::new();
        walk(&root.join("src"), &mut files);
        walk(&root.join("ui"), &mut files);
        assert!(files.len() > 5);
        for file in files {
            let text = fs::read_to_string(&file).unwrap_or_default();
            assert!(!text.contains(garbled), "{}", file.display());
        }
    }

    #[test]
    fn link_errors_are_actionable_without_exposing_helper_output() {
        let message = link_failure("youtube", b"HTTP Error 429: Too Many Requests\nERROR: Sign in to confirm - https://example.test/private");
        assert!(message.contains("limiting downloads"));
        assert!(!message.contains("private"));
        let message = link_failure(
            "Reddit",
            b"Account authentication is required. Use --cookies",
        );
        assert!(message.contains("Open a clip saved in Chrome"));
        assert!(!message.contains("cookies"));
        let message = link_failure("youtube", b"Sign in to confirm");
        assert!(message.contains("Open my copy instead"));
        assert_eq!(link_failure("Reddit", b"unrelated failure"), FAILED);
        assert_eq!(link_failure("youtube", b""), FAILED);
    }

    #[test]
    fn compact_vod_prefers_720_and_preserves_the_full_fallback() {
        let plain = format_for("twitch:vod", false);
        let compact = format_for("twitch:vod", true);
        assert_eq!(
            compact.strip_suffix(plain),
            Some(r#"b[protocol^=m3u8][url^="https://"][height=720]/"#)
        );
        for other in ["twitch:clips", "youtube", "twitter", "instagram"] {
            assert_eq!(format_for(other, true), format_for(other, false));
        }
    }

    #[test]
    #[cfg(windows)]
    fn stalled_range_resumes_at_the_next_byte() {
        use std::{io::Write, net::TcpListener};

        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/fixture", server.local_addr().unwrap());
        let data: Vec<u8> = (0..12288).map(|i| (i % 251) as u8).collect();
        let bytes = data.clone();
        let responder = thread::spawn(move || {
            server.set_nonblocking(true).unwrap();
            // FFmpeg can be slow to start on a busy computer. Only the resume is timed.
            let mut deadline = Instant::now() + Duration::from_secs(60);
            let mut stalled = None;
            for offset in [0, 4096] {
                let mut stream = loop {
                    if let Ok((socket, _)) = server.accept() {
                        break socket;
                    }
                    assert!(Instant::now() < deadline, "missing range {offset}");
                    thread::sleep(Duration::from_millis(10));
                };
                deadline = Instant::now() + Duration::from_secs(9);
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let headers = BufReader::new(&stream)
                    .lines()
                    .map(|line| line.unwrap())
                    .take_while(|line| !line.is_empty());
                assert!(
                    headers
                        .into_iter()
                        .any(|line| line.eq_ignore_ascii_case(&format!("Range: bytes={offset}-")))
                );
                write!(stream, "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {offset}-12287/12288\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",bytes.len()-offset).unwrap();
                if offset == 0 {
                    stream.write_all(&bytes[..4096]).unwrap();
                    stalled = Some(stream); // Hold it open without sending the rest.
                } else {
                    stream.write_all(&bytes[offset..]).unwrap();
                }
            }
            drop(stalled);
        });
        let output = tool("ffmpeg")
            .unwrap()
            .args(HTTP_INPUT.split_whitespace())
            .args([
                "-f", "data", "-i", &url, "-map", "0:0", "-c", "copy", "-f", "data", "pipe:1",
            ])
            .output()
            .unwrap();
        responder.join().unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout.len(), data.len());
        assert!(
            output.stdout == data,
            "the resumed stream skipped or repeated bytes"
        );
    }

    #[test]
    fn canonicalizes_public_posts() {
        assert_eq!(
            parse("https://www.reddit.com/user/nasa/comments/yx4kk1/launch/?ref=drop")
                .unwrap()
                .url,
            "https://www.reddit.com/user/nasa/comments/yx4kk1/"
        );
        assert_eq!(
            parse("https://www.twitch.tv/demo/clip/Here-1?tt_content=tracking")
                .unwrap()
                .url,
            "https://clips.twitch.tv/Here-1"
        );
        assert_eq!(
            parse("https://www.instagram.com/reels/DWuGIV2iTcr/?igsh=ignored")
                .unwrap()
                .url,
            "https://www.instagram.com/reel/DWuGIV2iTcr/"
        );
        assert!(parse("https://www.instagram.com/p/test/?img_index=2").is_err());
        for (link, key) in [
            ("https://www.twitch.tv/videos/123?t=10s", "twitch:vod"),
            ("https://clips.twitch.tv/test-123", "twitch:clips"),
            ("https://m.twitch.tv/videos/123", "twitch:vod"),
            ("https://www.twitch.tv/demo/v/123", "twitch:vod"),
            ("https://x.com/demo/status/123/photo/1", "twitter"),
            ("https://mobile.twitter.com/demo/status/123", "twitter"),
            ("https://old.reddit.com/r/videos/comments/testId/", "Reddit"),
            ("https://twitter.com/demo/status/123/video/2", "twitter"),
            (
                "https://www.instagram.com/demo/reel/abc_123/?igsh=private",
                "Instagram",
            ),
            ("https://www.tiktok.com/@demo.user/video/456", "TikTok"),
            (
                "https://www.reddit.com/r/videos/comments/testId/title/",
                "Reddit",
            ),
        ] {
            let v = parse(link).unwrap();
            assert_eq!(v.extractor, key);
            assert!(!v.url.contains('?'));
        }
        for link in [
            "https://vm.tiktok.com/ZMabc123/",
            "https://www.tiktok.com/t/ZTabc123/",
            "https://www.reddit.com/r/videos/s/AbCd123",
            "https://v.redd.it/abc123",
        ] {
            assert_eq!(parse(link).unwrap_err(), SHORT, "{link}");
        }
        for link in [
            "https://www.twitch.tv/demo",
            "https://example.com/reel/abc",
            "https://x.com/a/status/2/video/9",
            "https://www.reddit.com/r/videos",
            "https://www.reddit.com/user/nasa/comments/",
            "https://www.reddit.com/user/nasa/comments/yx4kk1/launch/comment/",
            "https://www.reddit.com/inbox/nasa/comments/yx4kk1/",
            "https://www.tiktok.com/@me/video/123/extra",
        ] {
            assert!(parse(link).is_err());
        }
        // A page that works in a browser is told apart from text that is no link at all.
        for link in [
            "https://www.twitch.tv/demo",
            "https://example.com/reel/abc",
            "https://www.youtube.com/feed/subscriptions",
        ] {
            assert_eq!(parse(link).unwrap_err(), PAGE, "{link}");
        }
        for link in [
            "not a link",
            "http://youtu.be/aqz-KE-bpKQ",
            "https://youtu.be/a b",
        ] {
            assert_eq!(parse(link).unwrap_err(), INVALID, "{link}");
        }
    }

    #[test]
    #[cfg(windows)]
    fn silence_requires_unambiguous_source_metadata() {
        let dir = Staging::new(&env::temp_dir()).unwrap();
        let path = CodecReceipt(dir.folder().join("clip.codecs.json"));
        for value in [
            r#"[]"#,
            r#"{"selected":{"protocol":"https"},"formats":[]}"#,
            r#"{"selected":{"acodec":"aac"},"formats":[]}"#,
            r#"{"selected":{"acodec":"none"}}"#,
            r#"{"selected":{"acodec":"none"},"formats":[{"acodec":"none"},{"acodec":"aac"}]}"#,
            r#"{"selected":{"acodec":"none"},"formats":[{"acodec":"none"},{"protocol":"https"}]}"#,
            r#"{"selected":{"acodec":"none"},"formats":[]}[]"#,
            "broken",
        ] {
            fs::write(&path.0, value).unwrap();
            assert!(!confirms_silence(&path.0));
        }
        for value in [
            r#"{"selected":{"protocol":"https","acodec":"none"},"formats":[]}"#,
            r#"{"selected":{"acodec":"none"},"formats":[{"protocol":"https","acodec":"none"}]}"#,
        ] {
            fs::write(&path.0, value).unwrap();
            assert!(confirms_silence(&path.0));
        }
        fs::write(&path.0, vec![b' '; 65537]).unwrap();
        assert!(!confirms_silence(&path.0));
    }

    #[test]
    #[cfg(windows)]
    fn checks_both_streams_before_publication() {
        let cancel = AtomicBool::new(false);
        for (audio, offset, expected) in [
            (None, "0", true),
            (Some("3"), "0", true),
            (Some("1"), "0", false),
            (Some("2.5"), "0.5", false),
        ] {
            let dir = Staging::new(&env::temp_dir()).unwrap();
            let file = dir.file();
            let mut cmd = tool("ffmpeg").unwrap();
            cmd.args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=320x180:rate=30:duration=3",
            ]);
            if let Some(duration) = audio {
                cmd.args([
                    "-itsoffset",
                    offset,
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("sine=frequency=660:duration={duration}:sample_rate=48000"),
                    "-c:a",
                    "aac",
                ]);
            }
            assert!(
                cmd.args(["-c:v", "libx264", "-threads", "2"])
                    .arg(&file)
                    .status()
                    .unwrap()
                    .success()
            );
            assert_eq!(
                verify_timing(&file, 3000, audio.is_some(), &cancel).is_ok(),
                expected
            );
            assert!(verify_timing(&file, 2000, audio.is_some(), &cancel).is_err());
        }
    }

    #[test]
    fn accepts_single_video_only() {
        for link in [
            "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=95&list=ignored",
            "https://youtu.be/aqz-KE-bpKQ?si=removed",
            "https://youtube.com/shorts/aqz-KE-bpKQ",
            "https://www.youtube.com/live/aqz-KE-bpKQ?feature=share",
            "https://www.youtube.com/embed/aqz-KE-bpKQ",
            "https://music.youtube.com/watch?v=aqz-KE-bpKQ&list=ignored",
            "https://youtu.be/aqz-KE-bpKQ/",
        ] {
            assert_eq!(parse(link).unwrap().name, "YouTube-aqz-KE-bpKQ");
        }
        for link in [
            "https://www.youtube.com.not.example/watch?v=aqz-KE-bpKQ",
            "file:///video",
            "https://youtube.com/playlist?list=abc",
            "https://x@youtu.be/aqz-KE-bpKQ",
            "https://youtu.be/aqz-KE-bpKQ/more",
            "https://www.youtube.com/watch?v=aqz-KE-bpKQ&v=aqz-KE-bpKQ",
            "https://youtu.be/a%20b",
            "--help",
        ] {
            assert!(parse(link).is_err(), "{link}");
        }
        assert!(range(7000, 5000).is_err());
        assert!(range(1, 60002).is_err());
        assert_eq!(range(0, 60000), Ok(60000));
    }
}

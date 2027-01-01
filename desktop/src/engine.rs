//! Local cuts. Nothing in this module accepts URLs or shell fragments.
use std::{
    env, fs,
    hash::{BuildHasher, RandomState},
    io::{BufRead, BufReader, Read, Seek},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Default)]
pub struct MediaInfo {
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
    pub mp3_audio: bool,
    /// The window can play the file as it is, picture and sound.
    pub plays: bool,
    /// The window can show the picture on every computer.
    pub shows: bool,
    /// The window can play the sound, or there is none.
    pub heard: bool,
    /// An ordinary H.264 MP4 that plays almost anywhere. Every saved MP4 is one.
    pub standard: bool,
    /// Fast copy can keep the picture and the sound.
    pub copies: bool,
    pub hdr: bool,
    /// The name to show for a video that isn't H.264.
    pub format: Option<&'static str>,
    /// The name to show for the sound.
    pub sound: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Mode {
    Precise,
    Compact,
    FastCopy,
    /// A light copy of one part, only for playing it in the window.
    Watch,
}

/// How the new file is made, on top of the mode. Fixed choices only, like a GIF's.
#[derive(Clone, Copy, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Finish {
    /// Keep the file under this many MB. 0 sets no target.
    under: u32,
    /// VP9 and Opus instead of H.264 and AAC.
    webm: bool,
    /// Leave the sound out.
    silent: bool,
}

impl Finish {
    /// Megabytes the save options offer; 0 is any size.
    const SIZES: [u32; 5] = [0, 10, 20, 25, 50];

    fn check(&self, mode: Mode) -> Result<()> {
        if !Self::SIZES.contains(&self.under) {
            return Err("Choose the file size again.".into());
        }
        if mode == Mode::FastCopy && (self.under > 0 || self.webm) {
            return Err("Fast copy keeps the video as it is. Choose Precise trim to change its size or file type.".into());
        }
        Ok(())
    }

    pub fn ending(&self) -> &'static str {
        if self.webm { "webm" } else { "mp4" }
    }
}

/// What a file under a set size can spend. The page works out the same numbers
/// in `fitPlan`, so its hint matches what is made.
#[derive(Clone, Copy, Debug)]
struct Budget {
    limit: u64,
    video: u64,
    audio: u64,
    /// How often it came out too big, and how many sizes smaller it is for that.
    tries: usize,
    steps: usize,
}

impl Budget {
    fn new(under: u32, duration_ms: u64, sound: bool) -> Result<Option<Self>> {
        if under == 0 {
            return Ok(None);
        }
        let limit = u64::from(under) * 1_000_000;
        // One second more covers what the encoder may hold back, and a twentieth
        // is for the container. Bits a millisecond are kbit/s.
        let total = limit * 8 * 95 / 100 / (duration_ms + 1000);
        let audio = match total {
            _ if !sound => 0,
            1200.. => 128,
            500.. => 96,
            _ => 64,
        };
        let video = total.saturating_sub(audio);
        if video < 120 {
            return Err(format!(
                "This selection is too long to fit under {under} MB. Choose a shorter one, or a bigger file size."
            ));
        }
        // Above this nothing gets better, and some players give up.
        let video = video.min(40_000);
        Ok(Some(Self {
            limit,
            video,
            audio,
            tries: 0,
            steps: 0,
        }))
    }

    /// The short edge this can fill without falling apart. None keeps the size.
    fn edge(&self, own: u32) -> Option<u32> {
        const EDGES: [u32; 5] = [1080, 720, 480, 360, 240];
        let first = match self.video {
            5000.. => u32::MAX,
            2500.. => 1080,
            1100.. => 720,
            500.. => 480,
            _ => 360,
        };
        if self.steps == 0 {
            return (first < u32::MAX).then_some(first);
        }
        // Each step is a real one, down from what was just made.
        let now = first.min(own);
        let lower: Vec<_> = EDGES.into_iter().filter(|edge| *edge < now).collect();
        Some(*lower.get(self.steps - 1).or(lower.last()).unwrap_or(&now))
    }

    /// The last try came out at this size. Spend less, and if that was far over
    /// or a second miss, make the picture smaller too. Pure noise needs that.
    fn shrink(&mut self, size: u64) {
        self.tries += 1;
        if self.tries > 1 || size > self.limit * 6 / 5 {
            self.steps += 1;
        }
        self.video = (self.video * self.limit / size.max(1) * 92 / 100).max(60);
    }
}

type Result<T> = std::result::Result<T, String>;
const FRAME_BYTES: usize = 1280 * 720 * 3;
const NOT_SAVED: &str = "Couldn’t save the clip. Check the free space and try again. If it keeps happening, reinstall a full FFmpeg build.";
const NOT_PLAYABLE: &str =
    "The new clip didn’t play back correctly, so it wasn’t saved. Try again.";
const UNREADABLE_CLIP: &str = "Couldn’t check the new clip, so it wasn’t saved. Try again.";
const RESERVE: u64 = 64 * 1024 * 1024;

// Keep the same encoder settings for a local cut and a section fetched from
// a link. Fit the long edge to 1280 and the short edge to 720 in either
// orientation. Do not enlarge a smaller original or force a new frame rate.
const COMPACT_SCALE: &str = r"scale=w=min(iw\,if(gte(iw\,ih)\,1280\,720)):h=min(ih\,if(gte(iw\,ih)\,720\,1280)):force_original_aspect_ratio=decrease:force_divisible_by=2";
const COMPACT_CODEC: &[&str] = &[
    "-crf", "25", "-maxrate", "2200k", "-bufsize", "4400k", "-pix_fmt", "yuv420p", "-b:a", "96k",
];

// Phones film in HDR. Bring it to standard colour with ordinary white at its
// usual brightness and only the highlights rolled off. The HDR notes go too, or
// a player would treat the result as HDR again.
const TO_SDR: &str = "zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv444p,sidedata=delete,";

/// The same fit for a different short edge.
fn fit_scale(short: u32) -> String {
    let long = short * 16 / 9;
    COMPACT_SCALE
        .replace("1280", &long.to_string())
        .replace("720", &short.to_string())
}

fn to_sdr(hdr: bool) -> &'static str {
    if hdr { TO_SDR } else { "" }
}

fn compact_budget(duration_ms: u64) -> u64 {
    // Allow the encoder buffer and some MP4 overhead on top of 2.296 Mbit/s.
    duration_ms.saturating_mul(300).saturating_add(600_000)
}

#[cfg(windows)]
pub(crate) mod disk {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Component, Prefix};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(
            path: *const u16,
            available: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
        fn GetDriveTypeW(path: *const u16) -> u32;
        fn MoveFileW(from: *const u16, to: *const u16) -> i32;
    }

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain([0]).collect()
    }

    fn drive(path: &Path) -> Option<u8> {
        // Reject UNC paths, device paths and alternate streams.
        let mut parts = path.components();
        let Some(Component::Prefix(prefix)) = parts.next() else {
            return None;
        };
        let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
            return None;
        };
        (path.is_absolute()
            && !parts
                .as_path()
                .as_os_str()
                .encode_wide()
                .any(|c| c == 0 || c == 58))
        .then_some(letter)
    }

    /// A drive path that may be remembered. The drive can be unplugged, so
    /// check `local` before touching the file.
    pub fn drive_path(path: &Path) -> bool {
        drive(path).is_some()
    }

    pub fn local(path: &Path) -> bool {
        // Also reject mapped network drives and drives that aren't there.
        let Some(letter) = drive(path) else {
            return false;
        };
        let root = [letter as u16, 58, 92, 0];
        // SAFETY: null-terminated drive root remains valid for the synchronous call.
        matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 5 | 6)
    }

    // Exercise the real export and cleanup path without filling the host disk.
    #[cfg(test)]
    thread_local! {
        pub static FREE_CAP: std::cell::Cell<u64> = const { std::cell::Cell::new(u64::MAX) };
    }

    pub fn check(dir: &Path) -> Result<()> {
        check_room(dir, 0)
    }

    pub fn free(dir: &Path) -> Result<u64> {
        let mut available = 0u64;
        // SAFETY: valid path and writable output, remaining outputs are optional.
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide(dir).as_ptr(),
                &mut available,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(
                "Couldn’t check the free space in that folder. Choose another folder.".into(),
            );
        }
        #[cfg(test)]
        let available = available.min(FREE_CAP.get());
        Ok(available)
    }

    pub fn check_room(dir: &Path, budget: u64) -> Result<()> {
        let available = free(dir)?;
        check_available(available)?;
        if available - RESERVE < budget {
            return Err(format!(
                "Allow about {} MB free for this cut, including working space. Choose a shorter section or another drive.",
                (budget.saturating_add(RESERVE)).div_ceil(1_000_000)
            ));
        }
        Ok(())
    }

    pub fn publish(from: &Path, to: &Path) -> Result<()> {
        // MoveFileW refuses to replace an existing path, including a file created mid-export.
        // SAFETY: both null-terminated path buffers live through the call.
        if unsafe { MoveFileW(wide(from).as_ptr(), wide(to).as_ptr()) } == 0 {
            return Err(
                "Couldn’t save there. Choose a folder you can save to and a new file name.".into(),
            );
        }
        Ok(())
    }
}

#[cfg(not(windows))]
pub(crate) mod disk {
    use super::*;
    pub fn drive_path(p: &Path) -> bool {
        local(p)
    }
    pub fn local(p: &Path) -> bool {
        p.is_absolute() && !p.starts_with("/dev")
    }
    pub fn check(_dir: &Path) -> Result<()> {
        Err("Free space verification requires Windows in this prototype.".into())
    }
    pub fn check_room(dir: &Path, _budget: u64) -> Result<()> {
        check(dir)
    }
    pub fn free(dir: &Path) -> Result<u64> {
        check(dir).map(|_| 0)
    }
    pub fn publish(from: &Path, to: &Path) -> Result<()> {
        fs::hard_link(from, to).map_err(|e| e.to_string())
    }
}

fn check_available(bytes: u64) -> Result<()> {
    if bytes < RESERVE {
        Err("Not enough free space. Free at least 70 MB on that drive, then save again.".into())
    } else {
        Ok(())
    }
}

fn cancelled(cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Ordering::Relaxed) {
        Err("Cancelled".into())
    } else {
        Ok(())
    }
}

/// Start a tool that Windows ends together with this app. Without this, a crash
/// or Task Manager leaves the encoder running and its unfinished file growing.
fn launch(cmd: &mut Command) -> std::io::Result<std::process::Child> {
    if CLOSING.load(Ordering::Acquire) {
        return Err(std::io::ErrorKind::Interrupted.into());
    }
    let child = cmd.spawn()?;
    #[cfg(windows)]
    ends_with_app(&child);
    Ok(child)
}

static CLOSING: AtomicBool = AtomicBool::new(false);
// Only the tools join this group. Windows opened for the person, such as
// File Explorer or their browser, must outlive the app. The handle is never
// closed here, so Windows closes it when the process ends for any reason.
static GROUP: std::sync::OnceLock<usize> = std::sync::OnceLock::new();

/// The app is closing. Ends every tool at once, also one whose job isn't
/// watching for a stop, and starts no more.
pub fn end_tools() {
    CLOSING.store(true, Ordering::Release);
    #[cfg(windows)]
    if let Some(group) = GROUP.get() {
        // SAFETY: the handle is never closed while the app runs.
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(*group as _, 1);
        }
    }
}

#[cfg(windows)]
fn ends_with_app(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    // SAFETY: both calls use a live handle and one sized, initialized structure.
    unsafe {
        let group = *GROUP.get_or_init(|| {
            let group = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                group,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            );
            group as usize
        });
        // A refusal only loses the cleanup. The save itself still works.
        AssignProcessToJobObject(group as _, child.as_raw_handle() as _);
    }
}

fn kind(p: &Path) -> String {
    p.extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn source(p: &Path) -> Result<PathBuf> {
    if !disk::local(p)
        || !matches!(
            kind(p).as_str(),
            "mp4" | "mov" | "m4v" | "mkv" | "webm" | "avi"
        )
    {
        return Err("Choose an MP4, MOV, M4V, MKV, WebM or AVI file on this computer.".into());
    }
    let path = p
        .canonicalize()
        .map_err(|_| "Couldn’t open that file. Check that it still exists, then open it again.")?;
    if !disk::local(&path) || !path.is_file() {
        return Err("Choose a video stored on this computer, not on a network drive.".into());
    }
    Ok(path)
}

fn destination_as(p: &Path, kinds: &[&str]) -> Result<PathBuf> {
    if !disk::local(p)
        || !p
            .extension()
            .is_some_and(|e| kinds.iter().any(|k| e.eq_ignore_ascii_case(k)))
    {
        return Err(format!(
            "Save as a new .{} file on this computer.",
            kinds.join(" or .")
        ));
    }
    let dir = p
        .parent()
        .and_then(|d| d.canonicalize().ok())
        .ok_or("That folder doesn’t exist. Choose another folder.")?;
    if !disk::local(&dir) || !dir.is_dir() {
        return Err("Choose a folder on this computer, not on a network drive.".into());
    }
    let target = dir.join(p.file_name().ok_or("Type a file name.")?);
    if target.try_exists().unwrap_or(true) {
        return Err("A file with that name already exists. Choose a new name.".into());
    }
    Ok(target)
}

/// Where a tool may be: the Momentsnip Tools folder, then PATH. The Tools folder
/// comes first because its versions are the tested ones. No shell or cwd lookup.
fn tool_folders() -> Vec<PathBuf> {
    let paths = env::var_os("PATH").unwrap_or_default();
    online::tools_folder()
        .into_iter()
        .chain(env::split_paths(&paths))
        .filter(|p| disk::local(p))
        .collect()
}

/// Splits a download into parts. yt-dlp and tool setup run it. It ships beside
/// the app, and without it a download still works over one connection.
fn parts_helper() -> Option<PathBuf> {
    let app = env::current_exe().ok()?;
    let dir = app.parent()?;
    #[cfg(test)]
    let dir = dir.parent()?;
    Some(dir.join("momentsnip-curl.exe")).filter(|p| p.is_file())
}

fn quiet(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
}

/// The folder with the ffmpeg and ffprobe to run.
fn tool_dir() -> Result<PathBuf> {
    ffmpeg::find().map_err(|why| why.message())
}

fn tool(name: &str) -> Result<Command> {
    let bin = tool_dir()?;
    let mut cmd = Command::new(bin.join(name).with_extension(env::consts::EXE_EXTENSION));
    cmd.current_dir(bin)
        .env_remove("FFREPORT")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd.args(["-v", "error"]);
    if name == "ffmpeg" {
        cmd.args(["-nostdin", "-n", "-xerror"]);
    }
    Ok(cmd)
}

fn input(cmd: &mut Command, p: &Path) {
    // Force the local container parser. No playlist fallback or external MOV tracks.
    cmd.args(["-protocol_whitelist", "file", "-f"]);
    match kind(p).as_str() {
        "mkv" | "webm" => cmd.arg("matroska"),
        "avi" => cmd.arg("avi"),
        _ => cmd.args(["mov", "-enable_drefs", "0", "-use_absolute_path", "0"]),
    };
    cmd.arg("-i").arg(p);
}

// The same rule for a saved sound file. Its name was checked before this.
fn sound_input(cmd: &mut Command, p: &Path) {
    let kind = kind(p);
    if matches!(kind.as_str(), "mp3" | "wav" | "flac") {
        cmd.args(["-protocol_whitelist", "file", "-f", &kind, "-i"])
            .arg(p);
    } else {
        input(cmd, p);
    }
}

// Drain the child concurrently so a full pipe never stalls cancellation. Only
// metadata and a single 1280x720 frame can be returned to the GUI process.
fn run(
    cmd: &mut Command,
    cancel: &AtomicBool,
    seconds: u64,
    mut tick: impl FnMut(u64) -> Result<()>,
    error: &str,
) -> Result<Vec<u8>> {
    cancelled(cancel)?;
    let mut child = launch(cmd)
        .map_err(|_| "FFmpeg didn’t start. Reinstall FFmpeg, then reopen Momentsnip.")?;
    let stdout = child.stdout.take().unwrap();
    let start = Instant::now();
    let micros = AtomicU64::new(0);
    let reporting = cmd.get_args().any(|arg| arg == "-progress");
    thread::scope(|scope| {
        let reader = scope.spawn(|| -> std::io::Result<Vec<u8>> {
            if reporting {
                for line in BufReader::new(stdout).lines() {
                    if let Some(t) = line?
                        .strip_prefix("out_time_us=")
                        .and_then(|n| n.parse::<u64>().ok())
                    {
                        micros.store(t, Ordering::Relaxed);
                    }
                }
                Ok(Vec::new())
            } else {
                let mut bytes = Vec::new();
                stdout
                    .take(FRAME_BYTES as u64 + 1)
                    .read_to_end(&mut bytes)?;
                Ok(bytes)
            }
        });
        let status: Result<_> = (|| loop {
            cancelled(cancel)?;
            if start.elapsed() > Duration::from_secs(seconds) {
                return Err(
                    "This took too long and was stopped. Try a shorter section, or another file."
                        .into(),
                );
            }
            tick(micros.load(Ordering::Relaxed))?;
            if let Some(s) = child.try_wait().map_err(|_| error)? {
                break Ok(s);
            }
            thread::sleep(Duration::from_millis(40));
        })();
        if status.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let bytes = reader.join().map_err(|_| error)?;
        if !status?.success() {
            return Err(error.into());
        }
        let bytes = bytes.map_err(|_| error)?;
        if bytes.len() > FRAME_BYTES {
            return Err(error.into());
        }
        Ok(bytes)
    })
}

/// An ordinary H.264 MP4. Every clip saved as an MP4 has to be one. What the
/// library, the player and Tiltup take is wider: that is `open` and `plays`.
fn probe(p: &Path, cancel: &AtomicBool) -> Result<MediaInfo> {
    let info = probe_any(p, cancel)?;
    if info.standard {
        return Ok(info);
    }
    Err(match info.format {
        Some(name) => format!(
            "This video is {name}. Choose Open video to trim it, and save it as an MP4 first."
        ),
        None => "This video isn’t a standard MP4. Choose Open video to trim it, and save it as an MP4 first.".into(),
    })
}

/// Any video the trim screen can open. Saving always makes a standard MP4.
fn probe_any(p: &Path, cancel: &AtomicBool) -> Result<MediaInfo> {
    let mut cmd = tool("ffprobe")?;
    cmd.args([
        "-show_entries",
        concat!(
            "stream=codec_type,codec_name,width,height,start_time,duration,color_transfer,pix_fmt:",
            "stream_disposition=attached_pic:stream_side_data=rotation,dv_profile:",
            "stream_tags=DURATION:format=start_time,duration"
        ),
        "-of",
        "compact=p=0:nk=0",
    ]);
    input(&mut cmd, p);
    let data =
        run(&mut cmd, cancel, 20, |_| Ok(()), UNREADABLE_VIDEO).map_err(|why| {
            match misnamed(p) {
                Some(say) if why == UNREADABLE_VIDEO => say,
                _ => why,
            }
        })?;
    let lines = String::from_utf8_lossy(&data);
    // FFmpeg seeks relative to the movie's first timestamp. With p=0 only the
    // format row starts with these fields; a stream row starts with its codec.
    let whole = |name: &str| {
        lines
            .lines()
            .filter(|row| row.starts_with("start_time=") || row.starts_with("duration="))
            .flat_map(|row| row.split('|'))
            .filter_map(|field| field.split_once('='))
            .find(|(key, _)| *key == name)
            .and_then(|(_, value)| value.parse::<f64>().ok())
            .filter(|value| value.is_finite())
    };
    let origin = whole("start_time");
    let (mov, webm) = match kind(p).as_str() {
        "webm" => (false, true),
        "mkv" | "avi" => (false, false),
        _ => (true, false),
    };
    let mut video = None;
    let mut audio = None;
    for row in lines.lines() {
        let get = |k: &str| {
            row.split('|')
                .filter_map(|f| f.split_once('='))
                .find(|(key, _)| *key == k)
                .map(|(_, v)| v)
                .unwrap_or("")
        };
        match get("codec_type") {
            "video" if video.is_none() && get("disposition:attached_pic") != "1" => {
                let hdr = matches!(get("color_transfer"), "smpte2084" | "arib-std-b67");
                let format = format_name(get("codec_name"))?;
                // This kind of Dolby Vision has no ordinary picture underneath,
                // so it would save in green and purple.
                if row.split('|').any(|field| field.ends_with("dv_profile=5")) {
                    return Err("This video only works in Dolby Vision players, so its colors can’t be kept. Export it as HDR or standard video, then open that.".into());
                }
                let simple =
                    format.is_none() && !hdr && matches!(get("pix_fmt"), "yuv420p" | "yuvj420p");
                // Chromium brings its own decoders for these, 10-bit and HDR too.
                // HEVC needs one in the graphics card, so it isn't promised.
                let shows = matches!(get("codec_name"), "h264" | "vp8" | "vp9" | "av1")
                    && matches!(
                        get("pix_fmt"),
                        "yuv420p" | "yuvj420p" | "yuv420p10le" | "yuv422p" | "yuv444p"
                    );
                // MKV keeps each track's end in a tag instead of a duration.
                let seconds = get("duration")
                    .parse::<f64>()
                    .ok()
                    .or_else(|| {
                        let end = clock_seconds(get("tag:DURATION"))
                            .or_else(|| Some(whole("duration")? + origin.unwrap_or(0.)))?;
                        let start = get("start_time").parse::<f64>().unwrap_or(0.);
                        Some(end - start)
                    })
                    .unwrap_or(0.0);
                let mut width = get("width").parse::<u32>().unwrap_or(0);
                let mut height = get("height").parse::<u32>().unwrap_or(0);
                // Display dimensions can differ from the encoded frame in phone footage.
                // Across FFprobe versions the display matrix prefix has changed.
                let rotation = row
                    .split('|')
                    .filter_map(|f| f.split_once('='))
                    .find(|(k, _)| k.rsplit(':').next() == Some("rotation"))
                    .and_then(|(_, v)| v.parse::<i32>().ok())
                    .unwrap_or(0);
                if rotation.rem_euclid(180) == 90 {
                    std::mem::swap(&mut width, &mut height);
                }
                if !seconds.is_finite()
                    || seconds < 0.001
                    || width == 0
                    || height == 0
                    || (simple && (width % 2 != 0 || height % 2 != 0))
                {
                    return Err(NO_LENGTH.into());
                }
                // Use the last frame's end on the shared timeline. An audio
                // lead is part of that interval. Trailing audio padding isn't.
                let lead = get("start_time")
                    .parse::<f64>()
                    .ok()
                    .filter(|t| t.is_finite())
                    .zip(origin)
                    .map_or(0.0, |(start, base)| (start - base).max(0.0));
                let end_ms = ((seconds + lead) * 1000.).round();
                if !end_ms.is_finite() || end_ms >= u64::MAX as f64 {
                    return Err("Couldn’t read this video’s timing.".into());
                }
                video = Some(MediaInfo {
                    duration_ms: end_ms as u64,
                    width,
                    height,
                    shows: shows && (mov || webm),
                    standard: simple && mov,
                    copies: simple && (mov || kind(p) == "mkv"),
                    hdr,
                    format,
                    ..Default::default()
                });
            }
            "audio" if audio.is_none() => audio = Some(get("codec_name")),
            _ => {}
        }
    }
    let mut info = video.ok_or("This file has no video Momentsnip can play.")?;
    info.sound = audio
        .map(|codec| {
            sound_name(codec).ok_or("Momentsnip can’t read this video’s sound, so it can’t be kept. Choose a video with AAC or MP3 sound, or no sound.")
        })
        .transpose()?;
    info.has_audio = audio.is_some();
    info.mp3_audio = audio == Some("mp3");
    // Chromium plays the picture without a word when it can't play the sound.
    info.heard = audio.is_none_or(|codec| {
        matches!(
            codec,
            "aac"
                | "mp3"
                | "opus"
                | "vorbis"
                | "flac"
                | "pcm_u8"
                | "pcm_s16le"
                | "pcm_s24le"
                | "pcm_f32le"
        )
    });
    info.plays = info.shows && info.heard;
    info.standard &= matches!(audio, None | Some("aac" | "mp3"));
    info.copies &= matches!(audio, None | Some("aac"));
    Ok(info)
}

/// The name to show, or none for H.264. Only formats that were checked get in.
fn format_name(codec: &str) -> Result<Option<&'static str>> {
    Ok(Some(match codec {
        "h264" => return Ok(None),
        "hevc" => "HEVC",
        "av1" => "AV1",
        "vp9" => "VP9",
        "vp8" => "VP8",
        "prores" => "ProRes",
        "dnxhd" => "DNxHD",
        "mpeg4" | "msmpeg4v2" | "msmpeg4v3" => "MPEG-4",
        "mpeg1video" => "MPEG-1",
        "mpeg2video" => "MPEG-2",
        "mjpeg" => "Motion JPEG",
        "dvvideo" => "DV",
        "ffv1" => "FFV1",
        "rawvideo" => "Uncompressed",
        _ => {
            return Err(
                "Momentsnip can’t open this kind of video yet. Save it as an MP4 in another app first."
                    .into(),
            );
        }
    }))
}

/// The name to show for sound that can be read. Only formats that were checked get in.
fn sound_name(codec: &str) -> Option<&'static str> {
    Some(match codec {
        "aac" => "AAC",
        "mp3" => "MP3",
        "mp2" => "MP2",
        "ac3" => "AC-3",
        "eac3" => "E-AC-3",
        "dts" => "DTS",
        "truehd" => "TrueHD",
        "opus" => "Opus",
        "vorbis" => "Vorbis",
        "flac" => "FLAC",
        "alac" => "Apple Lossless",
        "wmav2" => "WMA",
        "adpcm_ms" | "adpcm_ima_wav" => "ADPCM",
        _ if codec.starts_with("pcm_") => "Uncompressed",
        _ => return None,
    })
}

/// A browser recording has no length until something writes it again.
pub const NO_LENGTH: &str =
    "Couldn’t read this video’s length or size. Try saving it again as a standard MP4.";

const UNREADABLE_VIDEO: &str =
    "Couldn’t read this video. It may be incomplete or still recording. Try a finished file.";

/// Say so when a file is named as another kind than it holds. It is never read
/// as something its name doesn't say.
fn misnamed(p: &Path) -> Option<String> {
    let mut head = [0; 12];
    fs::File::open(p).ok()?.read_exact(&mut head).ok()?;
    let (holds, ending) = match &head {
        [0x1a, 0x45, 0xdf, 0xa3, ..] => ("a WebM or MKV video", "webm"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'A', b'V', b'I', ..] => ("an AVI video", "avi"),
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => ("an MP4 or MOV video", "mp4"),
        _ => return None,
    };
    let named = kind(p);
    let same = match ending {
        "webm" => matches!(named.as_str(), "webm" | "mkv"),
        "mp4" => matches!(named.as_str(), "mp4" | "mov" | "m4v"),
        _ => named == ending,
    };
    (!same).then(|| {
        format!(
            "This file is named .{named}, but it holds {holds}. Rename it to end in .{ending}, then choose it again."
        )
    })
}

/// "00:01:02.500000000" in seconds.
fn clock_seconds(text: &str) -> Option<f64> {
    let mut total = 0.;
    for part in text.split(':') {
        total = total * 60. + part.parse::<f64>().ok().filter(|n| n.is_finite())?;
    }
    Some(total)
}

/// Check a sound file the user picked.
pub fn inspect_sound(input: &Path) -> Result<MediaInfo> {
    sound(input, &AtomicBool::new(false))
}

/// One sound track and nothing else, in a format the app can play.
fn sound(p: &Path, cancel: &AtomicBool) -> Result<MediaInfo> {
    const ERROR: &str = "Couldn’t read this sound file. Choose an M4A, MP3, WAV or FLAC.";
    let expected: &[&str] = match kind(p).as_str() {
        "mp3" => &["mp3"],
        "flac" => &["flac"],
        // What the window can play.
        "wav" => &["pcm_s16le", "pcm_s24le", "pcm_f32le", "pcm_u8"],
        _ => &["aac", "mp3"],
    };
    let mut cmd = tool("ffprobe")?;
    cmd.args([
        "-show_entries",
        "stream=codec_type,codec_name,duration:stream_disposition=attached_pic",
        "-of",
        "json",
    ]);
    sound_input(&mut cmd, p);
    let data = run(&mut cmd, cancel, 60, |_| Ok(()), ERROR)?;
    let value: serde_json::Value = serde_json::from_slice(&data).map_err(|_| ERROR)?;
    let mut length = None;
    let mut mp3 = false;
    for stream in value["streams"].as_array().ok_or(ERROR)? {
        match stream["codec_type"].as_str() {
            Some("audio") if length.is_none() => {
                let codec = stream["codec_name"].as_str().unwrap_or("");
                mp3 = codec == "mp3";
                if !expected.contains(&codec) {
                    return Err(ERROR.into());
                }
                length = stream["duration"]
                    .as_str()
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|s| s.is_finite() && *s >= 0.001 && *s < 1e9)
                    .map(|s| (s * 1000.).round() as u64);
            }
            // A cover picture is fine. A real picture track means it's a video.
            Some("video") if stream["disposition"]["attached_pic"] != 1 => {
                return Err(ERROR.into());
            }
            _ => {}
        }
    }
    Ok(MediaInfo {
        duration_ms: length.ok_or(ERROR)?,
        width: 0,
        height: 0,
        has_audio: true,
        mp3_audio: mp3,
        plays: true,
        shows: true,
        heard: true,
        ..Default::default()
    })
}

/// Check a video for the trim screen or the library.
pub fn open(input: &Path) -> Result<MediaInfo> {
    probe_any(&source(input)?, &AtomicBool::new(false))
}

/// Check that a finished clip is an ordinary MP4.
pub fn inspect(input: &Path) -> Result<MediaInfo> {
    probe(&source(input)?, &AtomicBool::new(false))
}

fn timestamp(ms: u64) -> String {
    format!("{}.{:03}", ms / 1000, ms % 1000)
}

// A slideshow or a still screen recording can go many seconds between pictures.
// An ordinary seek starts at the next one, so it shows or saves the wrong
// moment, or none at all near the end. Read from the picture already on screen,
// and let an `fps` filter with `start_time=0` hold it until the next.
const HOLD: &str = "tpad=stop_mode=clone:stop=1";

fn held_input(cmd: &mut Command, path: &Path, at_ms: u64) {
    if opening(path, at_ms) {
        cmd.args(["-itsoffset", &format!("-{}", timestamp(at_ms))]);
    } else {
        cmd.args(["-noaccurate_seek", "-ss", &timestamp(at_ms)]);
    }
    input(cmd, path);
}

/// FFmpeg aims a little before the moment it's asked for. At the very start of
/// an AVI that misses the first keyframe, and the picture comes out grey. Read
/// those from the beginning instead.
fn opening(path: &Path, at_ms: u64) -> bool {
    at_ms < 250 && kind(path) == "avi"
}

/// Start reading at an exact moment. Call `begin_at` after the last input.
fn exact_input(cmd: &mut Command, path: &Path, at_ms: u64) {
    if !opening(path, at_ms) {
        cmd.args(["-ss", &timestamp(at_ms)]);
    }
    input(cmd, path);
}

fn begin_at(cmd: &mut Command, path: &Path, at_ms: u64) {
    if opening(path, at_ms) {
        cmd.args(["-ss", &timestamp(at_ms)]);
    }
}

/// Whether the picture is there from the first moment of a new clip.
fn picture_on_time(file: &Path, cancel: &AtomicBool) -> Result<bool> {
    let mut cmd = tool("ffprobe")?;
    cmd.args(["-select_streams", "V:0", "-show_entries"]);
    cmd.args(["stream=start_time", "-of", "csv=p=0"]);
    input(&mut cmd, file);
    let data = run(&mut cmd, cancel, 20, |_| Ok(()), UNREADABLE_CLIP)?;
    Ok(std::str::from_utf8(&data)
        .ok()
        .and_then(|text| text.trim().parse::<f64>().ok())
        .is_some_and(|start| start.abs() <= 0.1))
}

/// Whether the original has any sound between these two moments.
fn sound_between(path: &Path, start_ms: u64, end_ms: u64, cancel: &AtomicBool) -> Result<bool> {
    let mut cmd = tool("ffmpeg")?;
    exact_input(&mut cmd, path, start_ms);
    begin_at(&mut cmd, path, start_ms);
    cmd.args(["-t", &timestamp(end_ms - start_ms), "-map", "0:a:0"]);
    cmd.args(["-frames:a", "1", "-c:a", "pcm_u8", "-ac", "1", "-f", "u8"]);
    cmd.arg("pipe:1");
    let data = run(&mut cmd, cancel, 60, |_| Ok(()), UNREADABLE_CLIP)?;
    Ok(!data.is_empty())
}

/// Whether FFmpeg stops on a broken spot inside this selection.
fn damaged(path: &Path, start_ms: u64, length_ms: u64, cancel: &AtomicBool) -> bool {
    const BROKEN: &str = "broken";
    let check = || -> Result<()> {
        let mut cmd = tool("ffmpeg")?;
        cmd.args(["-progress", "pipe:1", "-nostats"]);
        exact_input(&mut cmd, path, start_ms);
        begin_at(&mut cmd, path, start_ms);
        cmd.args(["-t", &timestamp(length_ms), "-map", "0:V:0", "-map"]);
        cmd.args(["0:a:0?", "-f", "null", "-"]);
        run(&mut cmd, cancel, 3600, |_| Ok(()), BROKEN).map(|_| ())
    };
    check().is_err_and(|why| why == BROKEN)
}

/// Mirror the input seek used by Fast copy. B-frame decode timestamps can
/// precede the picture, so compare presentation time, never DTS.
pub fn copy_lead(path: &Path, at_ms: u64) -> Result<u64> {
    let path = source(path)?;
    let fail = "Couldn’t measure the earlier footage. Use Precise trim for private material.";
    // Some recordings don't start counting at zero. FFprobe seeks by the file's
    // own clock, and everything else here counts from its first moment.
    let mut cmd = tool("ffprobe")?;
    cmd.args(["-show_entries", "format=start_time", "-of", "csv=p=0"]);
    input(&mut cmd, &path);
    let data = run(&mut cmd, &AtomicBool::new(false), 5, |_| Ok(()), fail)?;
    let origin = std::str::from_utf8(&data)
        .ok()
        .and_then(|text| text.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
        .unwrap_or(0.);
    let mut cmd = tool("ffprobe")?;
    cmd.args([
        "-select_streams",
        "V:0",
        "-read_intervals",
        &format!("{:.3}%+#1", at_ms as f64 / 1000. + origin),
        "-show_entries",
        "packet=pts_time,flags",
        "-of",
        "compact=p=0:nk=0",
    ]);
    input(&mut cmd, &path);
    let data = run(&mut cmd, &AtomicBool::new(false), 5, |_| Ok(()), fail)?;
    let text = std::str::from_utf8(&data).map_err(|_| fail)?;
    let row = text
        .lines()
        .find(|row| row.contains("pts_time="))
        .ok_or(fail)?;
    if !row.contains("flags=K") {
        return Err(fail.into());
    }
    let pts = row
        .split('|')
        .find_map(|p| p.strip_prefix("pts_time="))
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|n| n.is_finite())
        .ok_or(fail)?;
    let earlier = at_ms as f64 - (pts - origin) * 1000.;
    if earlier < -1. {
        return Err(fail.into());
    }
    Ok(earlier.round() as u64)
}

pub fn preview(path: &Path, at_ms: u64, hdr: bool) -> Result<Vec<u8>> {
    let size = "1280:720";
    let scale = format!(
        "scale={size}:force_original_aspect_ratio=decrease,{}pad={size}:(ow-iw)/2:(oh-ih)/2",
        to_sdr(hdr)
    );
    let bytes = still(path, at_ms, &scale, &["-f", "rawvideo"])?;
    if bytes.len() != FRAME_BYTES {
        return Err(NO_FRAME.into());
    }
    Ok(bytes)
}

/// One small PNG in the clip's own shape, never larger than the clip itself.
/// Never send the larger trimmer image to the shelf.
pub fn thumbnail(path: &Path, at_ms: u64) -> Result<Vec<u8>> {
    // About 1.5 MB of pixels at most, so a full window of these stays small.
    let scale = format!(
        "{}scale=w='min(540,iw)':h='min(800,ih)':force_original_aspect_ratio=decrease",
        to_sdr(says_hdr(path))
    );
    let png = ["-c:v", "png", "-f", "image2pipe"];
    let bytes = still(path, at_ms, &scale, &png)?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(NO_FRAME.into());
    }
    Ok(bytes)
}

/// Whether an MP4 or MOV says it is HDR, read from its own index. A wall of
/// cards asks this for every file, and starting FFprobe for each is slow.
fn says_hdr(path: &Path) -> bool {
    let look = || -> std::io::Result<bool> {
        let mut file = fs::File::open(path)?;
        let mut head = [0; 16];
        for _ in 0..64 {
            file.read_exact(&mut head[..8])?;
            let mut size = u64::from(u32::from_be_bytes([head[0], head[1], head[2], head[3]]));
            let mut taken = 8;
            if size == 1 {
                file.read_exact(&mut head[8..])?;
                size = u64::from_be_bytes(head[8..].try_into().unwrap_or_default());
                taken = 16;
            }
            let Some(rest) = size.checked_sub(taken) else {
                break;
            };
            if &head[4..8] != b"moov" {
                let rest = i64::try_from(rest).map_err(|_| std::io::ErrorKind::InvalidData)?;
                file.seek_relative(rest)?;
                continue;
            }
            let mut index = Vec::new();
            file.take(rest.min(32 * 1024 * 1024))
                .read_to_end(&mut index)?;
            // colr, nclx or an iPhone's nclc, primaries, then the transfer: 16 is PQ and 18 is HLG.
            return Ok(index.windows(12).any(|at| {
                (at.starts_with(b"colrnclx") || at.starts_with(b"colrnclc"))
                    && matches!(at[10..], [0, 16 | 18])
            }));
        }
        Ok(false)
    };
    look().unwrap_or(false)
}

const NO_FRAME: &str = "Couldn’t show this frame.";

fn still(path: &Path, at_ms: u64, scale: &str, output: &[&str]) -> Result<Vec<u8>> {
    let filter =
        format!("{HOLD},fps=1000:start_time=0:round=down,trim=end_frame=1,{scale},setsar=1");
    let path = source(path)?;
    let mut cmd = tool("ffmpeg")?;
    held_input(&mut cmd, &path, at_ms);
    cmd.args(["-map", "0:V:0", "-frames:v", "1", "-vf", &filter]);
    cmd.args(["-pix_fmt", "rgb24"]).args(output).arg("pipe:1");
    run(&mut cmd, &AtomicBool::new(false), 25, |_| Ok(()), NO_FRAME)
}

// Chrome's WebM recordings can have neither a seek index nor a duration.
// Normalize only a picker-selected file, never a web-provided path or URL.
pub fn prepare_input(p: &Path, cancel: &AtomicBool) -> Result<(PathBuf, Option<Staging>)> {
    cancelled(cancel)?;
    if !p
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("webm"))
    {
        return Ok((p.to_owned(), None));
    }
    let fail =
        "Choose a finished VP8 or VP9 WebM recording up to 128 MB with Opus sound or no sound.";
    if !disk::local(p) {
        return Err(fail.into());
    }
    let path = p.canonicalize().map_err(|_| fail)?;
    let size = path.metadata().map_err(|_| fail)?.len();
    if !disk::local(&path) || !path.is_file() {
        return Err(fail.into());
    }
    // A finished WebM that this can't prepare opens as it is, like an MKV.
    if let Ok(info) = probe_any(&path, cancel)
        && !(matches!(info.format, Some("VP8" | "VP9"))
            && matches!(info.sound, None | Some("Opus"))
            && size <= 128 * 1024 * 1024)
    {
        return Ok((p.to_owned(), None));
    }
    cancelled(cancel)?;
    if size > 128 * 1024 * 1024 {
        return Err(fail.into());
    }
    let dir = scratch::root()?;
    disk::check(&dir)?;
    let stage = Staging::new(&dir)?;
    let file = stage.file();
    let mut cmd = tool("ffmpeg")?;
    cmd.args([
        "-protocol_whitelist",
        "file",
        "-f",
        "matroska",
        "-codec_whitelist",
        "vp8,vp9,opus",
        "-max_pixels",
        "8294400",
        "-i",
    ])
    .arg(path)
    .args([
        "-map",
        "0:V:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "18",
        "-fps_mode",
        "vfr",
        // Chrome WebM frames arrive at irregular intervals. Preserve their
        // timestamps instead of rounding to the estimated frame rate.
        "-enc_time_base:v",
        "1:90000",
        // With B-frames a short first frame can shorten the MP4 track's
        // reported duration. The next trim would then drop the last frame.
        "-bf",
        "0",
        "-c:a",
        "aac",
        "-progress",
        "pipe:1",
    ])
    .arg(&file);
    run(
        &mut cmd,
        cancel,
        120,
        |_| {
            disk::check(&dir)?;
            if file.metadata().is_ok_and(|m| m.len() > 256 * 1024 * 1024) {
                return Err("Recording too large to prepare. Choose a shorter clip.".into());
            }
            Ok(())
        },
        fail,
    )?;
    Ok((file, Some(stage)))
}

#[cfg(test)]
pub fn export(
    input_path: &Path,
    output: &Path,
    start_ms: u64,
    end_ms: u64,
    mode: Mode,
    cancel: &AtomicBool,
    progress: impl FnMut(f32),
) -> Result<(MediaInfo, fs::File)> {
    let plain = Finish::default();
    export_as(
        input_path, output, start_ms, end_ms, mode, plain, cancel, progress,
    )
}

/// `export`, with a file size to stay under, another file type or no sound.
#[allow(clippy::too_many_arguments)]
pub fn export_as(
    input_path: &Path,
    output: &Path,
    start_ms: u64,
    end_ms: u64,
    mode: Mode,
    finish: Finish,
    cancel: &AtomicBool,
    mut progress: impl FnMut(f32),
) -> Result<(MediaInfo, fs::File)> {
    cancelled(cancel)?;
    finish.check(mode)?;
    let path = source(input_path)?;
    let output = destination_as(output, &[finish.ending()])?;
    let dir = output.parent().unwrap();
    let original = probe_any(&path, cancel)?;
    if original.mp3_audio && mode == Mode::FastCopy {
        return Err("Fast copy can’t keep MP3 sound. Choose Precise trim.".into());
    }
    if !original.copies && mode == Mode::FastCopy {
        return Err("Fast copy can’t keep this kind of video. Choose Precise trim.".into());
    }
    if start_ms >= end_ms || end_ms > original.duration_ms {
        return Err(
            "The start must come before the end, and both must be inside the video.".into(),
        );
    }
    let duration = end_ms - start_ms;
    // Say it won't fit before anything else is done.
    Budget::new(finish.under, duration, original.has_audio && !finish.silent)?;
    disk::check_room(
        dir,
        match mode {
            _ if finish.under > 0 => u64::from(finish.under) * 1_000_000,
            Mode::Compact => compact_budget(duration),
            _ => 0,
        },
    )?;
    let job = Staging::new(dir)?;
    let file = job.folder().join(format!("clip.{}", finish.ending()));
    let mut last = 0.;
    let mut monitor = |base: f32, share: f32, us: u64| -> Result<()> {
        disk::check(dir)?;
        let fraction = base + share * (us as f32 / (duration as f32 * 1000.)).min(1.);
        if fraction > last {
            last = fraction;
            progress(fraction)
        }
        Ok(())
    };
    // A damaged video fails in the same way as a full drive or a broken FFmpeg.
    let blame = |why: String| {
        if (why == NOT_SAVED || why == NOT_PLAYABLE) && damaged(&path, start_ms, duration, cancel) {
            "This video is damaged somewhere in your selection, so the clip wasn’t saved. Choose a different part.".into()
        } else {
            why
        }
    };
    // A selection can fall where the soundtrack hasn't started or is over. If
    // that can't be told, expect sound and let the save itself say what's wrong.
    let sound = original.has_audio
        && !finish.silent
        && sound_between(&path, start_ms, end_ms, cancel).unwrap_or(true);
    let mut budget = Budget::new(finish.under, duration, sound)?;
    let mut held = false;
    let result = loop {
        cancelled(cancel)?;
        let mut cmd = encoder(
            &path, &file, start_ms, duration, mode, held, sound, &original, finish, budget,
        )?;
        run(
            &mut cmd,
            cancel,
            21600,
            |us| monitor(0., 0.85, us),
            NOT_SAVED,
        )
        .map_err(blame)?;
        let made = if finish.webm {
            probe_webm(&file, cancel)
        } else {
            probe(&file, cancel)
        };
        if mode != Mode::FastCopy && !held {
            let whole = match &made {
                Ok(info) => {
                    info.duration_ms.abs_diff(duration) <= 100 && picture_on_time(&file, cancel)?
                }
                Err(_) => false,
            };
            if !whole {
                // Few pictures here, so the first try began with none. Hold the one
                // that was on screen when the selection starts.
                held = true;
                fs::remove_file(&file).map_err(|_| NOT_SAVED)?;
                continue;
            }
        }
        if let Some(plan) = &mut budget {
            let size = file.metadata().map_err(|_| NOT_SAVED)?.len();
            if size >= plan.limit {
                if plan.tries == 3 {
                    return Err(format!(
                        "Couldn’t fit this under {} MB. Choose a shorter section, or a bigger file size.",
                        finish.under
                    ));
                }
                plan.shrink(size);
                fs::remove_file(&file).map_err(|_| NOT_SAVED)?;
                continue;
            }
        }
        break made?;
    };
    let other = match mode {
        Mode::FastCopy => "Choose Precise trim.",
        _ => "Move the start or end a little, then try again.",
    };
    if result.mp3_audio {
        return Err(format!(
            "The sound came out in the wrong format, so the clip wasn’t saved. {other}"
        ));
    }
    if sound && !result.has_audio {
        return Err(format!(
            "The sound was lost while saving, so the clip wasn’t saved. {other}"
        ));
    }
    if mode == Mode::FastCopy {
        // Copying can only stop after a whole picture, and one can last seconds.
        if result.duration_ms > duration + 250 {
            return Err("Fast copy can’t stop this video where you chose, so the clip wasn’t saved. Choose Precise trim.".into());
        }
    } else if result.duration_ms.abs_diff(duration) > 100 || !picture_on_time(&file, cancel)? {
        return Err(format!(
            "The clip came out different from your selection, so it wasn’t saved. {other}"
        ));
    }
    let verified =
        verify_and_publish(&file, &output, cancel, |us| monitor(0.85, 0.14, us)).map_err(blame)?;
    progress(1.);
    Ok((result, verified))
}

/// The longest part one playing copy holds.
const PART_MS: u64 = 60_000;

/// The type the window is told for a video it plays as it is.
pub fn media_type(p: &Path) -> &'static str {
    if kind(p) == "webm" {
        "video/webm"
    } else {
        "video/mp4"
    }
}

/// WebView2 can't play every format the trim screen opens. Make a light copy of
/// the part that's about to play. It never leaves the temporary folder.
pub fn playing_copy(
    input_path: &Path,
    start_ms: u64,
    end_ms: u64,
    info: &MediaInfo,
    cancel: &AtomicBool,
) -> Result<(Staging, fs::File, u64)> {
    const ERROR: &str = "Couldn’t get this part ready to play.";
    let path = source(input_path)?;
    let end = end_ms
        .min(info.duration_ms)
        .min(start_ms.saturating_add(PART_MS));
    if start_ms >= end {
        return Err("Choose a moment inside the video.".into());
    }
    let dir = scratch::root()?;
    disk::check(&dir)?;
    let stage = Staging::new(&dir)?;
    let file = stage.file();
    let sound = info.has_audio && sound_between(&path, start_ms, end, cancel).unwrap_or(true);
    let length = end - start_ms;
    let mut cmd = encoder(
        &path,
        &file,
        start_ms,
        length,
        Mode::Watch,
        true,
        sound,
        info,
        Finish::default(),
        None,
    )?;
    run(&mut cmd, cancel, 180, |_| disk::check(&dir), ERROR)?;
    let open = fs::File::open(&file).map_err(|_| ERROR)?;
    Ok((stage, open, end))
}

/// One cut. `held` keeps the picture on screen at the start, for videos that go
/// a long time between pictures.
#[allow(clippy::too_many_arguments)]
fn encoder(
    path: &Path,
    file: &Path,
    start_ms: u64,
    duration: u64,
    mode: Mode,
    held: bool,
    sound: bool,
    original: &MediaInfo,
    finish: Finish,
    budget: Option<Budget>,
) -> Result<Command> {
    let mut cmd = tool("ffmpeg")?;
    cmd.args(["-progress", "pipe:1", "-nostats"]);
    exact_input(&mut cmd, path, start_ms);
    if held {
        // The sound keeps its exact start. Only the picture reaches back.
        if opening(path, start_ms) {
            input(&mut cmd, path);
        } else {
            held_input(&mut cmd, path, start_ms);
        }
    }
    begin_at(&mut cmd, path, start_ms);
    cmd.args(["-t", &timestamp(duration)]);
    cmd.args(["-map", if held { "1:V:0" } else { "0:V:0" }]);
    if sound {
        cmd.args(["-map", "0:a:0"]);
    }
    cmd.args(["-map_metadata", "-1", "-map_chapters", "-1"]);
    match mode {
        Mode::FastCopy => {
            cmd.args(["-c", "copy"]);
        }
        Mode::Precise | Mode::Compact | Mode::Watch => {
            // An archive may start with a low-rate waiting screen. Treat
            // timestamps as 90 kHz ticks so VFR doesn't round a later
            // 24/30/60 fps section to the opening frame duration.
            cmd.args(["-fps_mode", "vfr", "-enc_time_base:v", "1:90000"]);
            if finish.webm {
                cmd.args(["-c:v", "libvpx-vp9", "-deadline", "good", "-cpu-used", "5"]);
                cmd.args(["-row-mt", "1", "-tile-columns", "2", "-threads", "4"]);
                // Opus refuses some surround layouts, so WebM is always stereo.
                cmd.args(["-c:a", "libopus", "-ac", "2"]);
            } else {
                // No B-frames, to keep the last presentation time as on WebM import.
                cmd.args(["-c:v", "libx264", "-preset", "veryfast", "-bf", "0"]);
                cmd.args(["-threads", "4", "-c:a", "aac"]);
            }
            let mut filters = Vec::new();
            if held {
                filters.push(HOLD.to_owned());
                filters.push(
                    if mode == Mode::Watch {
                        "fps=30:start_time=0"
                    } else {
                        "fps=60:start_time=0"
                    }
                    .into(),
                );
            }
            // VP9 looks like this much x264 at a higher number.
            let looks = |h264: &'static str, vp9: &'static str| {
                ["-crf", if finish.webm { vp9 } else { h264 }]
            };
            let compact = mode == Mode::Compact;
            let edge = match budget.and_then(|b| b.edge(original.width.min(original.height))) {
                Some(short) if compact => Some(short.min(720)),
                None if compact => Some(720),
                short => short,
            };
            if mode == Mode::Watch {
                filters.push(COMPACT_SCALE.into());
                cmd.args(["-preset", "ultrafast", "-crf", "23", "-g", "30"]);
                cmd.args(["-b:a", "128k", "-ac", "2"]);
            } else if let Some(short) = edge {
                filters.push(fit_scale(short));
            } else if original.width % 2 + original.height % 2 > 0 {
                filters.push("crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0".into());
            }
            if let Some(plan) = budget {
                // As good as it gets up to this rate, so a short or simple clip
                // stays far under the limit.
                let video = if compact {
                    plan.video.min(2200)
                } else {
                    plan.video
                };
                let rate = format!("{video}k");
                cmd.args(looks("19", "28"));
                if finish.webm {
                    cmd.args(["-b:v", &rate]);
                } else {
                    cmd.args(["-preset", "fast"]);
                }
                cmd.args(["-maxrate", &rate, "-bufsize", &rate]);
                cmd.args(["-b:a", &format!("{}k", plan.audio)]);
                if plan.audio == 64 {
                    cmd.args(["-ac", "2"]);
                }
            } else if compact && !finish.webm {
                cmd.args(COMPACT_CODEC);
            } else if compact {
                cmd.args(["-crf", "34", "-b:v", "1800k", "-maxrate", "2200k"]);
                cmd.args(["-bufsize", "4400k", "-b:a", "96k"]);
            } else if mode == Mode::Precise {
                cmd.args(looks("18", "24"));
                cmd.args(["-b:a", "128k"]);
                if finish.webm {
                    cmd.args(["-b:v", "0"]);
                }
            }
            if original.hdr {
                filters.push(TO_SDR.trim_end_matches(',').into());
                cmd.args(["-color_primaries", "bt709", "-color_trc", "bt709"]);
                cmd.args(["-colorspace", "bt709"]);
            }
            if !original.copies || finish.webm {
                filters.push("format=yuv420p".into());
            }
            if !filters.is_empty() {
                cmd.arg("-vf").arg(filters.join(","));
            }
        }
    }
    if finish.webm {
        cmd.args(["-f", "webm"]);
    } else {
        cmd.args(["-movflags", "+faststart", "-f", "mp4"]);
    }
    cmd.arg(file);
    Ok(cmd)
}

/// Check a WebM that was just saved.
fn probe_webm(file: &Path, cancel: &AtomicBool) -> Result<MediaInfo> {
    let info = probe_any(file, cancel)?;
    if info.format == Some("VP9") && !info.hdr {
        Ok(info)
    } else {
        Err(NOT_PLAYABLE.into())
    }
}

pub mod ffmpeg;
pub mod gif;
pub mod online;
pub mod other;
pub mod photo;
pub mod scratch;
use scratch::Staging;
#[cfg(windows)]
pub mod refresh;
pub mod setup;
fn verify_and_publish(
    file: &Path,
    output: &Path,
    cancel: &AtomicBool,
    tick: impl FnMut(u64) -> Result<()>,
) -> Result<fs::File> {
    // Keep the same staged handle across decode, publication and editor import.
    // A later replacement of the destination must never redirect the transfer.
    let verified = fs::File::open(file).map_err(|_| "Couldn’t open the clip for verification.")?;
    let dir = output.parent().ok_or("Choose a folder to save in.")?;
    let mut verify = tool("ffmpeg")?;
    verify.args(["-progress", "pipe:1", "-nostats"]);
    input(&mut verify, file);
    verify.args([
        "-map",
        "0:V:0",
        "-map",
        "0:a:0?",
        "-abort_on",
        "empty_output_stream",
        "-f",
        "null",
        "-",
    ]);
    run(&mut verify, cancel, 21600, tick, NOT_PLAYABLE)?;
    publish_staged(file, output, dir, cancel)?;
    Ok(verified)
}

fn publish_staged(file: &Path, output: &Path, dir: &Path, cancel: &AtomicBool) -> Result<()> {
    cancelled(cancel)?;
    disk::check(dir)?;
    // A successful encode and decode can both be served from the OS cache.
    // Surface delayed write failures before the clip becomes visible.
    fs::File::options()
        .write(true)
        .open(file)
        .and_then(|staged| staged.sync_all())
        .map_err(
            |_| "Couldn’t finish saving the clip. Check the free space and that you can save in that folder, then try again.",
        )?;
    cancelled(cancel)?;
    disk::check(dir)?;
    disk::publish(file, output)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    mod formats;

    #[test]
    fn every_size_on_the_screen_can_be_saved() {
        let page = include_str!("../ui/index.html");
        let list = page.split("id=\"clipUnder\"").nth(1).unwrap();
        let sizes: Vec<u32> = list[..list.find("</select>").unwrap()]
            .split("value=\"")
            .skip(1)
            .map(|rest| rest.split('"').next().unwrap().parse().unwrap())
            .collect();
        assert!(sizes.len() > 2);
        for under in sizes {
            let finish = Finish {
                under,
                ..Finish::default()
            };
            assert!(finish.check(Mode::Precise).is_ok(), "{under}");
        }
    }

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let dir = env::temp_dir().join(format!(
                "ms-engine-ÃƒÂ©-{:x}",
                RandomState::new().hash_one("test")
            ));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
        fn video(&self, sound: bool) -> PathBuf {
            let p = self.0.join("sample #1.MP4");
            let mut cmd = tool("ffmpeg").unwrap();
            cmd.args(["-f","lavfi","-i","testsrc2=size=320x180:rate=30:duration=12,drawbox=x=0:y=0:w=128:h=128:color=red:t=fill:enable='lt(n,99)',drawbox=x=0:y=0:w=128:h=128:color=lime:t=fill:enable='between(n,99,227)',drawbox=x=0:y=0:w=128:h=128:color=blue:t=fill:enable='gte(n,228)'"]);
            if sound {
                cmd.args([
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=660:duration=12:sample_rate=48000,volume=0:enable='not(between(t,4.5,4.7))'",
                    "-c:a",
                    "aac",
                ]);
            }
            assert!(
                cmd.args([
                    "-c:v",
                    "libx264",
                    "-threads",
                    "2",
                    "-g",
                    "60",
                    "-sc_threshold",
                    "0",
                    "-bf",
                    "2",
                    "-pix_fmt",
                    "yuv420p"
                ])
                .arg(&p)
                .status()
                .unwrap()
                .success()
            );
            p
        }
        fn contents(&self) -> usize {
            fs::read_dir(&self.0).unwrap().count()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            for item in fs::read_dir(&self.0).unwrap().flatten() {
                let _ = fs::remove_file(item.path());
            }
            let _ = fs::remove_dir(&self.0);
        }
    }

    #[test]
    fn browser_recording_is_seekable_and_temporary() {
        let tmp = Fixture::new();
        let original = tmp.0.join("capture.webm");
        fs::write(&original, b"not a video").unwrap();
        assert!(prepare_input(&original, &AtomicBool::new(false)).is_err());
        fs::remove_file(&original).unwrap();
        let mut gen_cmd = tool("ffmpeg").unwrap();
        assert!(
            gen_cmd
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "color=size=320x180:duration=1",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=duration=1",
                    "-c:v",
                    "libvpx-vp9",
                    "-c:a",
                    "libopus",
                    "-live",
                    "1"
                ])
                .arg(&original)
                .status()
                .unwrap()
                .success()
        );
        assert!(prepare_input(&original, &AtomicBool::new(true)).is_err());
        let (mp4, temp) = prepare_input(&original, &AtomicBool::new(false)).unwrap();
        let info = inspect(&mp4).unwrap();
        assert!(info.has_audio && info.duration_ms.abs_diff(1000) < 90);
        assert!(!preview(&mp4, 300, false).unwrap().is_empty());
        drop(temp);
        assert!(original.exists() && !mp4.exists());
    }

    #[test]
    fn a_set_file_size_picks_a_picture_that_fits() {
        let plan = |under, seconds: u64, sound| {
            Budget::new(under, seconds * 1000, sound)
                .map(|b| b.map(|b| (b.video, b.audio, b.edge(1080))))
        };
        assert_eq!(plan(0, 9000, true).unwrap(), None);
        // The page shows the same numbers. Change `fitPlan` in ui/convert.js with these.
        assert_eq!(plan(10, 8, true).unwrap(), Some((8316, 128, None)));
        assert_eq!(plan(10, 30, true).unwrap(), Some((2323, 128, Some(720))));
        assert_eq!(plan(10, 30, false).unwrap(), Some((2451, 0, Some(720))));
        assert_eq!(plan(25, 60, true).unwrap(), Some((2986, 128, Some(1080))));
        assert_eq!(plan(10, 120, true).unwrap(), Some((532, 96, Some(480))));
        assert_eq!(plan(50, 1200, true).unwrap(), Some((252, 64, Some(360))));
        assert!(plan(10, 600, true).unwrap_err().contains("under 10 MB"));
        // Slightly over only spends less. Far over, or again, is a size smaller.
        let mut plan = Budget::new(10, 5000, false).unwrap().unwrap();
        assert_eq!((plan.video, plan.edge(720)), (12_666, None));
        plan.shrink(10_500_000);
        assert_eq!((plan.video, plan.edge(720)), (11_097, None));
        plan.shrink(10_100_000);
        assert_eq!(plan.edge(720), Some(480));
        plan.shrink(13_000_000);
        assert_eq!((plan.edge(720), plan.edge(240)), (Some(360), Some(240)));
        assert_eq!(fit_scale(720), COMPACT_SCALE);
        assert!(fit_scale(1080).contains(r"1920\,1080") && fit_scale(480).contains("853"));
    }

    #[test]
    fn a_webm_that_comes_out_too_big_is_made_again() {
        let dir = env::temp_dir().join(format!("ms-again-{:x}", RandomState::new().hash_one("a")));
        fs::create_dir(&dir).unwrap();
        let video = dir.join("noise.mp4");
        assert!(
            tool("ffmpeg")
                .unwrap()
                .args(["-f", "lavfi", "-i"])
                .arg("color=red:s=1280x720:r=30:d=4,noise=alls=80:allf=t")
                .args(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "20"])
                .args(["-pix_fmt", "yuv420p"])
                .arg(&video)
                .status()
                .unwrap()
                .success()
        );
        let finish = Finish {
            under: 10,
            webm: true,
            silent: true,
        };
        let output = dir.join("a.webm");
        let mut seen = Vec::new();
        let (info, _) = export_as(
            &video,
            &output,
            0,
            4000,
            Mode::Precise,
            finish,
            &AtomicBool::new(false),
            |f| seen.push(f),
        )
        .unwrap();
        // Smaller than the source, so the first one really was over.
        assert!(info.height < 720 && !info.has_audio, "{info:?}");
        assert!(output.metadata().unwrap().len() < 10_000_000);
        assert!(seen.is_sorted() && seen.last() == Some(&1.));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn webm_silent_and_size_limited_clips_match_the_selection() {
        let dir = env::temp_dir().join(format!("ms-finish-{:x}", RandomState::new().hash_one("f")));
        fs::create_dir(&dir).unwrap();
        let video = dir.join("film é.mp4");
        // Busy enough to need far more than 10 MB. Red until the third second,
        // then blue, with surround sound that Opus would refuse as it is.
        assert!(
            tool("ffmpeg")
                .unwrap()
                .args(["-f", "lavfi", "-i"])
                .arg("color=red:s=1280x720:r=30:d=8,drawbox=color=blue:t=fill:enable='gte(t,3)',noise=alls=70:allf=t")
                .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=8"])
                .args(["-af", "aformat=channel_layouts=5.1(side)"])
                .args(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "20"])
                .args(["-pix_fmt", "yuv420p", "-c:a", "aac"])
                .arg(&video)
                .status()
                .unwrap()
                .success()
        );
        let original = fs::read(&video).unwrap();
        assert!(original.len() > 20_000_000);
        let cancel = AtomicBool::new(false);
        let save = |name: &str, start, end, mode, finish| {
            export_as(
                &video,
                &dir.join(name),
                start,
                end,
                mode,
                finish,
                &cancel,
                |_| {},
            )
        };
        let is_blue = |path: &Path| {
            let pixel = tool("ffmpeg")
                .unwrap()
                .arg("-i")
                .arg(path)
                .args(["-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "rgb24"])
                .args(["-f", "rawvideo", "-"])
                .output()
                .unwrap()
                .stdout;
            pixel[2] > pixel[0]
        };
        let webm = Finish {
            webm: true,
            ..Default::default()
        };
        let silent = Finish {
            silent: true,
            ..Default::default()
        };
        let under = Finish {
            under: 10,
            ..Default::default()
        };
        for (name, start, end, mode, finish, sound, height) in [
            ("a.webm", 3000, 4500, Mode::Precise, webm, true, 720),
            ("b.webm", 2000, 3500, Mode::Compact, webm, true, 720),
            ("c.mp4", 3000, 4500, Mode::Precise, silent, false, 720),
            ("d.mp4", 0, 1500, Mode::FastCopy, silent, false, 720),
            ("e.mp4", 0, 8000, Mode::Precise, under, true, 720),
        ] {
            let (info, file) = save(name, start, end, mode, finish).unwrap();
            drop(file);
            let path = dir.join(name);
            assert_eq!((info.has_audio, info.height), (sound, height), "{name}");
            assert!(
                info.duration_ms.abs_diff(end - start) <= 100,
                "{name}: {info:?}"
            );
            assert_eq!(is_blue(&path), start >= 3000, "{name}");
            let bytes = fs::read(&path).unwrap();
            assert_eq!(bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]), finish.webm);
            if finish.under > 0 {
                assert!(
                    (4_000_000..10_000_000).contains(&bytes.len()),
                    "{name}: {}",
                    bytes.len()
                );
            }
            // A new WebM is a finished file. Only the MP4s open here again.
            assert_eq!(inspect(&path).is_ok(), !finish.webm, "{name}");
            fs::remove_file(path).unwrap();
        }
        // The name says what is inside, and a copy can't become something else.
        assert!(save("a.mp4", 0, 1000, Mode::Precise, webm).is_err());
        assert!(save("a.webm", 0, 1000, Mode::Precise, silent).is_err());
        assert!(save("a.webm", 0, 1000, Mode::FastCopy, webm).is_err());
        assert!(save("a.mp4", 0, 1000, Mode::FastCopy, under).is_err());
        let odd = Finish {
            under: 3,
            ..Default::default()
        };
        assert!(save("a.mp4", 0, 1000, Mode::Precise, odd).is_err());
        assert_eq!(fs::read(&video).unwrap(), original);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn short_first_frame_does_not_shorten_browser_import_or_export() {
        let tmp = Fixture::new();
        let original = tmp.0.join("partial-first.webm");
        let cancel = AtomicBool::new(false);
        // A seek can present the first frame for just 4 ms, then resume at 30 fps.
        let status = tool("ffmpeg")
            .unwrap()
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=160x90:r=30:d=1",
                "-vf",
                "settb=1/1000,setpts=if(eq(N\\,0)\\,0\\,PTS-29)",
                "-fps_mode",
                "vfr",
                "-enc_time_base:v",
                "1:1000",
                "-c:v",
                "libvpx",
            ])
            .arg(&original)
            .status()
            .unwrap();
        assert!(status.success());
        let (mp4, _temp) = prepare_input(&original, &cancel).unwrap();
        let length = inspect(&mp4).unwrap().duration_ms;
        assert!(length.abs_diff(971) <= 2, "imported {length} ms");
        for mode in [Mode::Precise, Mode::Compact] {
            let dest = tmp.0.join(format!("{mode:?}.mp4"));
            let (info, _) = export(&mp4, &dest, 0, length, mode, &cancel, |_| {}).unwrap();
            assert!(info.duration_ms.abs_diff(length) <= 2, "{mode:?}: {info:?}");
        }
    }

    #[test]
    fn browser_import_preserves_irregular_frame_times() {
        let tmp = Fixture::new();
        let original = tmp.0.join("irregular.webm");
        let status = tool("ffmpeg")
            .unwrap()
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=160x90:r=20:d=1",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=1",
                "-vf",
                "settb=1/1000,setpts=PTS+34+mod(N\\,3)*4",
                "-fps_mode",
                "vfr",
                "-enc_time_base:v",
                "1:1000",
                "-c:v",
                "libvpx-vp9",
                "-c:a",
                "libopus",
                "-live",
                "1",
            ])
            .arg(&original)
            .status()
            .unwrap();
        assert!(status.success());
        let (mp4, _temp) = prepare_input(&original, &AtomicBool::new(false)).unwrap();
        let times = |path: &Path| {
            let probe = tool("ffprobe")
                .unwrap()
                .args([
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "frame=pts_time",
                    "-of",
                    "default=nw=1:nk=1",
                ])
                .arg(path)
                .output()
                .unwrap();
            assert!(probe.status.success());
            String::from_utf8(probe.stdout)
                .unwrap()
                .lines()
                .filter_map(|line| line.parse::<f64>().ok())
                .collect::<Vec<_>>()
        };
        let before = times(&original);
        let after = times(&mp4);
        assert_eq!(before.len(), 20);
        assert_eq!(before.len(), after.len());
        for (a, b) in before.iter().zip(&after) {
            assert!(((a - before[0]) - (b - after[0])).abs() < 0.0011);
        }
    }

    #[test]
    fn fast_copy_lead_uses_the_video_keyframe() {
        let tmp = Fixture::new();
        let path = tmp.video(true);
        assert_eq!(copy_lead(&path, 3300).unwrap(), 1300);
        assert_eq!(copy_lead(&path, 5900).unwrap(), 1900);
    }

    #[test]
    fn long_gop_copy_contains_hidden_video() {
        let tmp = Fixture::new();
        let vid = tmp.0.join("long.mp4");
        let out = tmp.0.join("cut.mp4");
        assert!(
            tool("ffmpeg")
                .unwrap()
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=320x180:rate=30:duration=14",
                    "-c:v",
                    "libx264",
                    "-threads",
                    "2",
                    "-g",
                    "300",
                    "-sc_threshold",
                    "0",
                    "-bf",
                    "0"
                ])
                .arg(&vid)
                .status()
                .unwrap()
                .success()
        );
        assert_eq!(copy_lead(&vid, 5000).unwrap(), 5000);
        export(
            &vid,
            &out,
            5000,
            9000,
            Mode::FastCopy,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        for (ignore, expected) in [("0", 120), ("1", 270)] {
            let probe = tool("ffprobe")
                .unwrap()
                .args([
                    "-v",
                    "error",
                    "-ignore_editlist",
                    ignore,
                    "-count_frames",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=nb_read_frames",
                    "-of",
                    "csv=p=0",
                ])
                .arg(&out)
                .output()
                .unwrap();
            assert!(probe.status.success());
            assert_eq!(
                String::from_utf8_lossy(&probe.stdout).trim(),
                expected.to_string()
            );
        }
    }

    #[test]
    fn reject_invalid_files_and_low_space() {
        for p in [
            "http://example.invalid/file.mp4",
            r"\\server\share\test.mp4",
            "a.mp4",
            r"C:\test.mp4:stream.mp4",
            r"\\.\pipe\test.mp4",
        ] {
            assert!(inspect(Path::new(p)).is_err(), "{p}");
            assert!(destination_as(Path::new(p), &["mp4"]).is_err(), "{p}");
        }
        assert!(check_available(RESERVE - 1).is_err());
        assert!(check_available(RESERVE).is_ok());
        let tmp = Fixture::new();
        let file = tmp.0.join("invalid.mp4");
        fs::write(&file, b"this is not video").unwrap();
        assert!(inspect(&file).is_err());
        assert!(destination_as(&tmp.0.join("bad.txt"), &["mp4"]).is_err());
        assert!(destination_as(&file, &["mp4"]).is_err());
        let cancel = AtomicBool::new(true);
        assert_eq!(
            export(&file, &file, 0, 0, Mode::Precise, &cancel, |_| {}).unwrap_err(),
            "Cancelled"
        );
    }

    fn colours(p: &Path) -> [usize; 3] {
        let mut cmd = tool("ffmpeg").unwrap();
        cmd.args(["-ignore_editlist", "1"]);
        input(&mut cmd, p);
        let data = cmd
            .args([
                "-vf",
                "crop=64:64:32:32,scale=1:1,format=rgb24",
                "-fps_mode",
                "passthrough",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(data.status.success());
        let mut counts = [0; 3];
        for rgb in data.stdout.chunks_exact(3) {
            let i = (0..3).max_by_key(|i| rgb[*i]).unwrap();
            counts[i] += 1;
        }
        counts
    }

    #[test]
    fn variable_rate_phone_rotation() {
        let tmp = Fixture::new();
        let source = tmp.0.join("variable.mp4");
        let phone = tmp.0.join("portrait.mov");
        assert!(
            tool("ffmpeg")
                .unwrap()
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=320x180:rate=30:duration=6",
                    "-vf",
                    "select='lt(t,2)+not(mod(n,2))'",
                    "-fps_mode",
                    "vfr",
                    "-c:v",
                    "libx264",
                    "-threads",
                    "2",
                ])
                .arg(&source)
                .status()
                .unwrap()
                .success()
        );
        assert!(
            tool("ffmpeg")
                .unwrap()
                .args(["-display_rotation", "90", "-i"])
                .arg(source)
                .args(["-c", "copy"])
                .arg(&phone)
                .status()
                .unwrap()
                .success()
        );
        let info = inspect(&phone).unwrap();
        assert_eq!((info.width, info.height), (180, 320));
        let portrait = preview(&phone, 2000, false).unwrap();
        assert!(portrait[..120].iter().all(|&v| v < 4)); // padded to fit
        for mode in [Mode::Precise, Mode::FastCopy] {
            let dest = tmp.0.join(format!("phone-{mode:?}.mp4"));
            let (result, _) = export(
                &phone,
                &dest,
                1500,
                4000,
                mode,
                &AtomicBool::new(false),
                |_| {},
            )
            .unwrap();
            assert_eq!((result.width, result.height), (180, 320));
        }
    }

    #[test]
    fn duration_includes_a_video_delay_relative_to_the_movie() {
        // 74 frames at 25 fps begin 40 ms after the first audio sample. The
        // last frame ends at 3.000 s on a seek bar, not at 2.960 s.
        let tmp = Fixture::new();
        let source = tmp.0.join("delayed.mp4");
        let status = tool("ffmpeg")
            .unwrap()
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x90:rate=25:duration=2.96",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=3",
                "-vf",
                "setpts=PTS+1",
                "-fps_mode",
                "vfr",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
            ])
            .arg(&source)
            .status()
            .unwrap();
        assert!(status.success());
        assert_eq!(inspect(&source).unwrap().duration_ms, 3000);
        // A common absolute track offset does not make a longer movie.
        let shifted = tmp.0.join("offset.mp4");
        let status = tool("ffmpeg")
            .unwrap()
            .arg("-i")
            .arg(&source)
            .args(["-map", "0:v:0", "-c", "copy", "-output_ts_offset", "5"])
            .arg(&shifted)
            .status()
            .unwrap();
        assert!(status.success());
        assert_eq!(inspect(&shifted).unwrap().duration_ms, 2960);
    }

    #[test]
    fn compact_cuts_keep_the_picture_shape_and_sound_without_touching_the_source() {
        let tmp = Fixture::new();
        let cancel = AtomicBool::new(false);
        for (width, height, expected) in [
            (1920, 1080, (1280, 720)),
            (1080, 1920, (720, 1280)),
            (1024, 1024, (720, 720)),
            (320, 180, (320, 180)),
        ] {
            let src = tmp.0.join(format!("source-{width}.mp4"));
            let status = tool("ffmpeg")
                .unwrap()
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("testsrc2=size={width}x{height}:rate=30:duration=4"),
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=660:duration=4:sample_rate=48000",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-threads",
                    "3",
                    "-c:a",
                    "aac",
                ])
                .arg(&src)
                .status()
                .unwrap();
            assert!(status.success());
            let before = fs::read(&src).unwrap();
            let mut sizes = vec![];
            for mode in [Mode::Precise, Mode::Compact] {
                let dest = tmp.0.join(format!("{mode:?}-{width}.mp4"));
                let (info, file) = export(&src, &dest, 500, 3500, mode, &cancel, |_| {}).unwrap();
                assert!(info.has_audio && !info.mp3_audio);
                assert_eq!(info.duration_ms, 3000);
                assert_eq!(
                    (info.width, info.height),
                    if mode == Mode::Compact {
                        expected
                    } else {
                        (width, height)
                    }
                );
                sizes.push(file.metadata().unwrap().len());
            }
            assert_eq!(fs::read(&src).unwrap(), before);
            println!(
                "3 s {width}x{height} Precise {} bytes, Compact {} bytes",
                sizes[0], sizes[1]
            );
            assert!(sizes[1] < sizes[0]);
        }
    }

    #[test]
    fn compact_checks_the_selected_duration_before_encoding() {
        let tmp = Fixture::new();
        let src = tmp.video(true);
        let dest = tmp.0.join("space.mp4");
        let cancel = AtomicBool::new(false);
        disk::FREE_CAP.set(RESERVE + compact_budget(6000) - 1);
        let result = export(&src, &dest, 1000, 7000, Mode::Compact, &cancel, |_| {
            panic!("started before checking space")
        });
        disk::FREE_CAP.set(u64::MAX);
        assert!(result.unwrap_err().contains("working space"));
        assert!(!dest.exists());
        assert_eq!(fs::read_dir(&tmp.0).unwrap().count(), 1);
    }

    #[test]
    fn long_vod_can_seek_and_save_a_small_cut_near_hour_ten() {
        let tmp = Fixture::new();
        let src = tmp.0.join("long.mp4");
        let status = tool("ffmpeg").unwrap()
            .args(["-f","lavfi","-i","color=c=blue:size=160x90:r=1:duration=43200,drawbox=color=lime:t=fill:enable='between(n,36005,36034)'",
                "-c:v","libx264","-g","4","-bf","0","-preset","ultrafast","-threads","2"])
            .arg(&src).status().unwrap();
        assert!(status.success());
        assert_eq!(inspect(&src).unwrap().duration_ms, 43_200_000);
        let cancel = AtomicBool::new(false);
        let dest = tmp.0.join("moment.mp4");
        let (info, file) = export(
            &src,
            &dest,
            36_005_000,
            36_035_000,
            Mode::Compact,
            &cancel,
            |_| {},
        )
        .unwrap();
        assert!(!info.has_audio);
        assert_eq!(info.duration_ms, 30_000);
        let colour = preview(&dest, 1000, false).unwrap();
        assert!(colour[1] > 200 && colour[2] < 40);
        println!(
            "12-hour source {} bytes, 30-second moment at hour ten {} bytes",
            fs::metadata(&src).unwrap().len(),
            file.metadata().unwrap().len()
        );
    }

    #[test]
    fn sparse_intro_does_not_set_the_frame_rate_of_a_late_highlight() {
        let tmp = Fixture::new();
        let src = tmp.0.join("sparse.mp4");
        let status = tool("ffmpeg")
            .unwrap()
            .args([
                "-f",
                "lavfi",
                "-i",
                "color=blue:size=160x90:r=1/10:d=36000",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x90:r=24:d=8",
                "-f",
                "lavfi",
                "-i",
                "color=red:size=160x90:r=1/8:d=7192",
                "-filter_complex",
                "[0:v][1:v][2:v]concat=n=3:v=1:a=0",
                "-c:v",
                "libx264",
                "-g",
                "8",
                "-bf",
                "0",
                "-preset",
                "ultrafast",
                "-threads",
                "2",
                "-fps_mode",
                "vfr",
                "-enc_time_base:v",
                "1:24000",
                "-force_key_frames",
                "36000,36008",
            ])
            .arg(&src)
            .status()
            .unwrap();
        assert!(status.success());
        let cancel = AtomicBool::new(false);
        for mode in [Mode::Precise, Mode::Compact] {
            let dest = tmp.0.join(format!("{mode:?}.mp4"));
            let (info, _) =
                export(&src, &dest, 36_003_300, 36_007_600, mode, &cancel, |_| {}).unwrap();
            assert!(info.duration_ms.abs_diff(4300) <= 50, "{info:?}");
            let output = tool("ffprobe")
                .unwrap()
                .args([
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=nb_frames",
                    "-of",
                    "csv=p=0",
                ])
                .arg(&dest)
                .output()
                .unwrap();
            assert!(output.status.success());
            assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), "103");
        }
    }

    // One picture every five seconds: red, green, blue, then yellow.
    fn slides(tmp: &Fixture) -> PathBuf {
        let path = tmp.0.join("slides.mp4");
        let color = |c: &str| format!("color={c}:s=320x180:r=1:d=5,format=yuv420p");
        let mut cmd = tool("ffmpeg").unwrap();
        for c in ["red", "lime", "blue", "yellow"] {
            cmd.args(["-f", "lavfi", "-i", &color(c)]);
        }
        cmd.args(["-f", "lavfi", "-i", "sine=duration=20"]);
        cmd.args([
            "-filter_complex",
            "[0][1][2][3]concat=n=4,select=not(mod(n\\,5))+eq(n\\,19)[v]",
        ]);
        cmd.args(["-map", "[v]", "-map", "4:a", "-c:v", "libx264"]);
        cmd.args(["-g", "100", "-sc_threshold", "0", "-bf", "0"]);
        cmd.args(["-fps_mode", "passthrough", "-c:a", "aac"])
            .arg(&path);
        assert!(cmd.status().unwrap().success());
        path
    }

    fn middle(frame: &[u8]) -> [bool; 3] {
        let at = (360 * 1280 + 640) * 3;
        [0, 1, 2].map(|i| frame[at + i] > 128)
    }

    #[test]
    fn slides_show_and_save_the_picture_on_screen() {
        let tmp = Fixture::new();
        let path = slides(&tmp);
        let cancel = AtomicBool::new(false);
        let (red, green) = ([true, false, false], [false, true, false]);
        let (blue, yellow) = ([false, false, true], [true, true, false]);
        for (at, want) in [
            (0, red),
            (3000, red),
            (7000, green),
            (12_000, blue),
            (16_000, yellow),
            (19_900, yellow),
        ] {
            assert_eq!(middle(&preview(&path, at, false).unwrap()), want, "{at}");
        }
        for (mode, start, end, first, last) in [
            (Mode::Precise, 4000, 11_000, red, blue),
            (Mode::Compact, 6000, 9000, green, green),
            (Mode::Precise, 12_000, 19_000, blue, yellow),
        ] {
            let out = tmp.0.join("cut.mp4");
            let (info, file) = export(&path, &out, start, end, mode, &cancel, |_| {}).unwrap();
            assert!(info.duration_ms.abs_diff(end - start) <= 100, "{info:?}");
            assert!(info.has_audio);
            assert_eq!(middle(&preview(&out, 0, false).unwrap()), first, "{start}");
            assert_eq!(
                middle(&preview(&out, end - start - 100, false).unwrap()),
                last,
                "{start}"
            );
            drop(file);
            fs::remove_file(out).unwrap();
        }
        // Copying can't cut inside a five-second picture, and it says so.
        let out = tmp.0.join("copy.mp4");
        let why = export(&path, &out, 0, 11_000, Mode::FastCopy, &cancel, |_| {}).unwrap_err();
        assert!(why.contains("can’t stop") && !out.exists(), "{why}");
        assert_eq!(tmp.contents(), 1);
    }

    #[test]
    fn a_part_without_sound_still_saves() {
        let tmp = Fixture::new();
        let path = tmp.0.join("late-sound.mp4");
        let mut cmd = tool("ffmpeg").unwrap();
        cmd.args(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=8"]);
        cmd.args(["-f", "lavfi", "-i", "sine=duration=3"]);
        cmd.args(["-c:v", "libx264", "-g", "30", "-pix_fmt", "yuv420p"]);
        cmd.args(["-c:a", "aac"]).arg(&path);
        assert!(cmd.status().unwrap().success());
        let cancel = AtomicBool::new(false);
        for mode in [Mode::Precise, Mode::Compact, Mode::FastCopy] {
            let out = tmp.0.join(format!("{mode:?}.mp4"));
            let (info, _) = export(&path, &out, 5000, 7000, mode, &cancel, |_| {}).unwrap();
            assert!(!info.has_audio, "{mode:?}");
            fs::remove_file(&out).unwrap();
            let (info, _) = export(&path, &out, 1000, 7000, mode, &cancel, |_| {}).unwrap();
            assert!(info.has_audio, "{mode:?}");
        }
    }

    #[test]
    fn a_damaged_part_is_named_and_the_rest_still_saves() {
        let tmp = Fixture::new();
        let path = tmp.video(true);
        let mut cmd = tool("ffprobe").unwrap();
        cmd.args([
            "-select_streams",
            "v",
            "-show_entries",
            "packet=pts_time,pos,size",
        ]);
        cmd.args(["-of", "csv=p=0"]);
        input(&mut cmd, &path);
        let text = String::from_utf8(cmd.output().unwrap().stdout).unwrap();
        let mut bytes = fs::read(&path).unwrap();
        for row in text.lines() {
            let row: Vec<f64> = row.split(',').filter_map(|n| n.parse().ok()).collect();
            if (8.0..9.0).contains(&row[0]) {
                let (size, at) = (row[1] as usize, row[2] as usize);
                bytes[at + 5..at + size].fill(0xff);
            }
        }
        fs::write(&path, bytes).unwrap();
        let cancel = AtomicBool::new(false);
        let out = tmp.0.join("out.mp4");
        for mode in [Mode::Precise, Mode::FastCopy] {
            let why = export(&path, &out, 7500, 9500, mode, &cancel, |_| {}).unwrap_err();
            assert!(why.contains("damaged") && !out.exists(), "{mode:?}: {why}");
        }
        export(&path, &out, 1000, 3000, Mode::Precise, &cancel, |_| {}).unwrap();
    }

    #[test]
    fn fast_copy_warns_correctly_when_time_starts_late() {
        let tmp = Fixture::new();
        let path = tmp.video(false);
        let late = tmp.0.join("late.mp4");
        let mut cmd = tool("ffmpeg").unwrap();
        cmd.arg("-i").arg(&path).args(["-c", "copy"]);
        cmd.args([
            "-output_ts_offset",
            "5",
            "-movflags",
            "+negative_cts_offsets",
        ]);
        assert!(cmd.arg(&late).status().unwrap().success());
        let (plain, moved) = (copy_lead(&path, 3500), copy_lead(&late, 3500));
        assert_eq!(plain, Ok(1500));
        assert_eq!(moved, plain);
    }

    fn png_size(png: &[u8]) -> (u32, u32) {
        let at = |n: usize| u32::from_be_bytes(png[n..n + 4].try_into().unwrap());
        (at(16), at(20))
    }

    #[test]
    fn posters_keep_the_shape_of_the_clip() {
        let tmp = Fixture::new();
        // Tall, wide, square, very wide, and one smaller than a poster.
        for (size, poster) in [
            ("1080x1920", (450, 800)),
            ("1920x1080", (540, 304)),
            ("1000x1000", (540, 540)),
            ("1920x80", (540, 23)),
            ("96x160", (96, 160)),
        ] {
            let path = tmp.0.join(format!("{size}.mp4"));
            let mut cmd = tool("ffmpeg").unwrap();
            cmd.args(["-f", "lavfi", "-i"])
                .arg(format!("testsrc2=s={size}:r=5:d=1"))
                .args(["-c:v", "libx264", "-pix_fmt", "yuv420p"]);
            assert!(cmd.arg(&path).status().unwrap().success());
            let png = thumbnail(&path, 300).unwrap();
            assert_eq!(png_size(&png), poster, "{size}");
            assert!(png.len() < 2 * 1024 * 1024);
        }
    }

    #[test]
    fn inspect_preview_copy_and_precise_boundaries() {
        let tmp = Fixture::new();
        let src = tmp.video(true);
        let info = inspect(&src).unwrap();
        assert_eq!(
            (info.width, info.height, info.duration_ms, info.has_audio),
            (320, 180, 12000, true)
        );
        let frame = preview(&src, 3600, false).unwrap();
        assert_eq!(frame.len(), FRAME_BYTES);
        let poster = thumbnail(&src, 3600).unwrap();
        assert_eq!(png_size(&poster), (320, 180));
        assert!(frame[1] > 200);
        let cancel = AtomicBool::new(false);
        for mode in [Mode::FastCopy, Mode::Precise, Mode::Compact] {
            let dest = tmp.0.join(format!("clip {mode:?}.mp4"));
            let mut previous = 0.;
            let (actual, _) = export(&src, &dest, 3300, 7600, mode, &cancel, |p| {
                assert!((previous..=1.).contains(&p));
                previous = p;
            })
            .unwrap();
            assert_eq!(previous, 1.);
            assert!(actual.has_audio);
            let counts = colours(&dest);
            println!(
                "{mode:?}: {:?} ms, before / selected / after {counts:?}",
                actual.duration_ms
            );
            if mode != Mode::FastCopy {
                assert_eq!(counts, [0, 129, 0]);
                assert_eq!(actual.duration_ms, 4300);
                // The 200 ms tone at 4.5 s should now start at 1.2 s, within AAC frame rounding.
                let mut decoder = tool("ffmpeg").unwrap();
                input(&mut decoder, &dest);
                let audio = decoder
                    .args([
                        "-map", "0:a:0", "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1",
                    ])
                    .output()
                    .unwrap();
                assert!(audio.status.success());
                let first = audio
                    .stdout
                    .chunks_exact(2)
                    .position(|s| i16::from_le_bytes([s[0], s[1]]).unsigned_abs() > 1000)
                    .unwrap();
                assert!(
                    first.abs_diff(57600) <= 1536,
                    "tone started at sample {first}"
                );
                println!("Audio marker at {} ms, expected 1200 ms", first / 48);
            } else {
                assert!(counts[0] > 0);
                assert_eq!(counts[1], 129);
            }
        }
        assert_eq!(tmp.contents(), 4); // source and one clip per save mode
    }
    #[test]
    fn low_space_mid_export_preserves_source_and_allows_retry() {
        let tmp = Fixture::new();
        let src = tmp.video(true);
        let original = fs::read(&src).unwrap();
        let dest = tmp.0.join("retry.mp4");
        let cancel = AtomicBool::new(false);
        let error = export(&src, &dest, 0, 6000, Mode::Precise, &cancel, |fraction| {
            assert!(fraction < 1.);
            disk::FREE_CAP.set(RESERVE - 1);
        });
        disk::FREE_CAP.set(u64::MAX);
        assert_eq!(error.unwrap_err(), check_available(0).unwrap_err());
        assert_eq!(fs::read(&src).unwrap(), original);
        assert!(!dest.exists());
        assert_eq!(tmp.contents(), 1, "staging should have been cleaned up");
        let (clip, file) = export(&src, &dest, 0, 6000, Mode::Precise, &cancel, |_| {}).unwrap();
        assert_eq!(
            file.metadata().unwrap().len(),
            fs::metadata(&dest).unwrap().len()
        );
        assert!(clip.has_audio);
        assert_eq!(clip.duration_ms, 6000);
        assert_eq!(tmp.contents(), 2);
    }

    #[test]
    fn mp3_requires_precise_and_exports_aac() {
        let tmp = Fixture::new();
        let src = tmp.video(true);
        let mp3 = tmp.0.join("with-mp3.mp4");
        let dest = tmp.0.join("precise.mp4");
        let mut cmd = tool("ffmpeg").unwrap();
        input(&mut cmd, &src);
        assert!(
            cmd.args(["-c:v", "copy", "-c:a", "libmp3lame"])
                .arg(&mp3)
                .status()
                .unwrap()
                .success()
        );
        assert!(inspect(&mp3).unwrap().mp3_audio);
        let cancel = AtomicBool::new(false);
        let cut = |mode| export(&mp3, &dest, 3000, 8000, mode, &cancel, |_| {});
        assert!(cut(Mode::FastCopy).unwrap_err().contains("Precise"));
        assert!(!dest.exists());
        let (result, _) = cut(Mode::Precise).unwrap();
        assert!(result.has_audio && !result.mp3_audio);
        assert_eq!(result.duration_ms, 5000);
    }

    #[test]
    fn silent_file_cancel_and_no_replace() {
        let tmp = Fixture::new();
        let src = tmp.video(false);
        let dest = tmp.0.join("clip.mp4");
        let cancel = AtomicBool::new(false);
        for (a, b) in [(3000, 1500), (0, 12001), (2000, 2000)] {
            assert!(export(&src, &dest, a, b, Mode::Precise, &cancel, |_| {}).is_err());
        }
        let error = export(&src, &dest, 0, 12000, Mode::Precise, &cancel, |_| {
            cancel.store(true, Ordering::Relaxed)
        })
        .unwrap_err();
        assert_eq!(error, "Cancelled");
        assert_eq!(tmp.contents(), 1);
        cancel.store(false, Ordering::Relaxed);
        let (saved, _) = export(&src, &dest, 10000, 12000, Mode::Precise, &cancel, |_| {}).unwrap();
        assert!(!saved.has_audio);
        assert_eq!(saved.duration_ms, 2000);
        let existing = fs::read(&dest).unwrap();
        assert!(export(&src, &dest, 3000, 5000, Mode::Precise, &cancel, |_| {}).is_err());
        assert_eq!(existing, fs::read(&dest).unwrap());
        let raced = tmp.0.join("race.mp4");
        let result = export(&src, &raced, 3000, 5000, Mode::Precise, &cancel, |_| {
            if !raced.exists() {
                fs::write(&raced, b"mine").unwrap();
            }
        });
        assert!(result.is_err());
        assert_eq!(fs::read(&raced).unwrap(), b"mine");
        assert_eq!(tmp.contents(), 3);
    }
}

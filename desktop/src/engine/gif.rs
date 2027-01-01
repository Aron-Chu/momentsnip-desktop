//! Silent looping GIFs from the same local videos as the trimmer.
use super::*;

pub const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PIXELS: u64 = 25_000_000;
const FAILED: &str = "Couldn’t make this GIF. Try a shorter section or another video.";
/// How long one pass through the picture may last once the speed is applied.
const LONGEST_MS: u64 = 30_000;
/// Playing backwards holds every frame in memory, so it gets less.
const LONGEST_BOUNCE_MS: u64 = 10_000;

/// Fixed choices only. The page sends one of these and never a filter or a number of its own.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Look {
    /// The longest edge in pixels. A smaller video is never enlarged.
    size: u32,
    fps: u32,
    quality: Quality,
    /// Percent. 50 is half speed.
    speed: u32,
    repeat: Repeat,
    /// Keep the file under this many MB by shrinking the picture. 0 sets no target.
    fit: u32,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum Quality {
    High,
    Medium,
    Low,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum Repeat {
    Forever,
    Once,
    Bounce,
}

#[derive(Debug)]
pub struct Made {
    pub file: fs::File,
    pub width: u32,
    pub height: u32,
    pub duration_ms: u64,
}

/// A finished, checked GIF that nobody can see yet.
struct Draft {
    job: Staging,
    file: fs::File,
    width: u32,
    height: u32,
    duration_ms: u64,
}

impl Look {
    fn check(&self) -> Result<()> {
        if [320, 480, 640, 800].contains(&self.size)
            && [10, 15, 25].contains(&self.fps)
            && [50, 100, 150, 200].contains(&self.speed)
            && [0, 5, 10, 15].contains(&self.fit)
        {
            Ok(())
        } else {
            Err("Choose the GIF settings again.".into())
        }
    }

    /// One pass through the picture, after the speed change.
    fn once_ms(&self, start_ms: u64, end_ms: u64) -> Result<u64> {
        let length = end_ms.saturating_sub(start_ms) * 100 / u64::from(self.speed);
        let longest = if self.repeat == Repeat::Bounce {
            LONGEST_BOUNCE_MS
        } else {
            LONGEST_MS
        };
        if start_ms >= end_ms || !(100..=longest).contains(&length) {
            return Err(format!(
                "Choose a section that plays for 0.1 to {} seconds in the GIF.",
                longest / 1000
            ));
        }
        Ok(length)
    }

    fn frames(&self, length: u64) -> u64 {
        ((length * u64::from(self.fps) + 500) / 1000).max(1)
    }

    fn colors(&self) -> (u32, &'static str) {
        match self.quality {
            Quality::High => (256, "sierra2_4a"),
            Quality::Medium => (128, "bayer:bayer_scale=3"),
            Quality::Low => (64, "bayer:bayer_scale=5"),
        }
    }

    /// Bound the frames first, then fit the longest edge and keep the display
    /// shape, including phone rotation and non-square pixels.
    fn base(&self, frames: u64, size: u32, hdr: bool) -> String {
        let fit = format!("min(1,{size}/max(iw*sar,ih))");
        format!(
            concat!(
                "{hold},setpts=PTS*100/{speed},fps={fps}:start_time=0,trim=end_frame={frames},",
                "scale=w='max(1,round(iw*sar*{fit}))':h='max(1,round(ih*{fit}))':flags=lanczos,",
                "{tone}setsar=1"
            ),
            hold = HOLD,
            speed = self.speed,
            fps = self.fps,
            frames = frames,
            fit = fit,
            tone = to_sdr(hdr)
        )
    }
}

fn make(
    path: &Path,
    dir: &Path,
    start_ms: u64,
    end_ms: u64,
    look: Look,
    cancel: &AtomicBool,
    mut progress: impl FnMut(f32),
) -> Result<Draft> {
    let once = look.once_ms(start_ms, end_ms)?;
    let original = probe_any(path, cancel)?;
    if end_ms > original.duration_ms {
        return Err("Choose a section inside the video.".into());
    }
    disk::check(dir)?;
    let job = Staging::new(dir)?;
    // Staging owns one fixed filename. Force GIF for both encoding and decoding.
    let file = job.file();
    let palette = job.folder().join("clip.palette.png");
    let frames = look.frames(once);
    // The way back skips the frame it turns on, so the loop doesn't stall there.
    let back = if look.repeat == Repeat::Bounce && frames > 2 {
        frames - 1
    } else {
        0
    };
    let duration_ms = (frames + back) * 1000 / u64::from(look.fps);
    let (colors, dither) = look.colors();
    let limit = match look.fit {
        0 => MAX_BYTES,
        // Mail and chat limits are usually decimal, so stay under both.
        mb => u64::from(mb) * 1_000_000,
    };
    let mut size = look.size;
    let mut last = 0.;
    // Two passes. The colours come first, so a long loop never waits in memory for them.
    for attempt in 0.. {
        for old in [&file, &palette] {
            if old.exists() {
                fs::remove_file(old).map_err(|_| FAILED)?;
            }
        }
        let base = look.base(frames, size, original.hdr);
        let mut show = |fraction: f32| {
            // Making it smaller starts over. The bar only ever moves forward.
            let whole = if attempt == 0 {
                fraction
            } else {
                0.9 + fraction * 0.09
            };
            if whole > last {
                last = whole;
                progress(whole);
            }
        };
        let mut cmd = tool("ffmpeg")?;
        cmd.args(["-progress", "pipe:1", "-nostats"]);
        held_input(&mut cmd, path, start_ms);
        cmd.args(["-map", "0:V:0", "-an", "-sn", "-dn", "-vf"])
            .arg(format!("{base},palettegen=max_colors={colors}"))
            .args([
                "-frames:v",
                "1",
                "-c:v",
                "png",
                "-f",
                "image2",
                "-update",
                "1",
            ])
            .arg(&palette);
        run(&mut cmd, cancel, 180, |_| disk::check(dir), FAILED)?;
        show(0.3);

        let mut cmd = tool("ffmpeg")?;
        cmd.args(["-progress", "pipe:1", "-nostats"]);
        held_input(&mut cmd, path, start_ms);
        cmd.args(["-protocol_whitelist", "file", "-f", "png_pipe", "-i"])
            .arg(&palette);
        let turn = if back > 0 {
            ",split[f][r];[r]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[b];[f][b]concat=n=2:v=1"
        } else {
            ""
        };
        cmd.arg("-filter_complex")
            .arg(format!(
                "[0:V:0]{base}{turn}[v];[v][1:v]paletteuse=dither={dither}:diff_mode=rectangle[out]"
            ))
            .args(["-map", "[out]", "-map_metadata", "-1"])
            .args([
                "-abort_on",
                "empty_output_stream",
                "-fs",
                &limit.to_string(),
            ])
            .args(["-f", "gif", "-loop"])
            .arg(if look.repeat == Repeat::Once {
                "-1"
            } else {
                "0"
            })
            .arg(&file);
        let mut reached = 0.;
        run(
            &mut cmd,
            cancel,
            300,
            |us| {
                reached = (us as f32 / (duration_ms as f32 * 1000.)).min(1.);
                show(0.3 + reached * 0.6);
                disk::check(dir)
            },
            FAILED,
        )?;
        // FFmpeg can stop successfully after crossing -fs. Never publish a partial animation.
        if file.metadata().map_err(|_| FAILED)?.len() < limit {
            break;
        }
        if look.fit == 0 {
            return Err("This GIF would pass 64 MB. Choose a smaller size, fewer frames or a shorter section.".into());
        }
        // The file grows with the area, so shrink the edge by the square root.
        let next = (size as f32 * reached.clamp(0.04, 0.95).sqrt() * 0.94) as u32;
        if attempt == 5 || next < 100 {
            return Err(format!(
                "Couldn’t fit this under {} MB. Choose a shorter section, fewer frames or lower quality.",
                look.fit
            ));
        }
        size = next;
    }

    fs::File::options()
        .write(true)
        .open(&file)
        .and_then(|staged| staged.sync_all())
        .map_err(|_| FAILED)?;
    // Keep the verified file open across publication, as for MP4. Report the
    // encoded canvas dimensions, including rotation and non-square sources.
    let mut verified = fs::File::open(&file).map_err(|_| FAILED)?;
    let mut header = [0; 10];
    verified.read_exact(&mut header).map_err(|_| FAILED)?;
    if &header[..6] != b"GIF89a" {
        return Err(FAILED.into());
    }
    let width = u16::from_le_bytes([header[6], header[7]]) as u32;
    let height = u16::from_le_bytes([header[8], header[9]]) as u32;
    if !(1..=size).contains(&width) || !(1..=size).contains(&height) {
        return Err(FAILED.into());
    }
    let mut verify = tool("ffmpeg")?;
    verify
        .args([
            "-protocol_whitelist",
            "file",
            "-f",
            "gif",
            "-ignore_loop",
            "1",
            "-i",
        ])
        .arg(&file)
        .args(["-abort_on", "empty_output_stream", "-f", "null", "-"]);
    run(&mut verify, cancel, 60, |_| Ok(()), FAILED)?;
    progress(1.);
    Ok(Draft {
        job,
        file: verified,
        width,
        height,
        duration_ms,
    })
}

/// Check a GIF the person picked for the library, which shows the file itself.
pub fn inspect(path: &Path) -> Result<MediaInfo> {
    const ERROR: &str = "Couldn’t read this GIF. Try a finished file.";
    let mut head = [0; 6];
    let mut file = fs::File::open(path).map_err(|_| ERROR)?;
    if file.metadata().map_err(|_| ERROR)?.len() > MAX_BYTES {
        return Err("This GIF is over 64 MB, which is too large for the library.".into());
    }
    file.read_exact(&mut head).map_err(|_| ERROR)?;
    if &head != b"GIF89a" {
        return Err(ERROR.into());
    }
    let mut cmd = tool("ffprobe")?;
    cmd.args(["-select_streams", "v:0", "-show_entries"]);
    cmd.args(["stream=width,height:format=duration", "-of", "json"]);
    cmd.args(["-protocol_whitelist", "file", "-f", "gif", "-i"]);
    cmd.arg(path);
    let data = run(&mut cmd, &AtomicBool::new(false), 60, |_| Ok(()), ERROR)?;
    let value: serde_json::Value = serde_json::from_slice(&data).map_err(|_| ERROR)?;
    let edge = |name: &str| {
        value["streams"][0][name]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .filter(|n| *n > 0)
    };
    let (width, height) = (edge("width").ok_or(ERROR)?, edge("height").ok_or(ERROR)?);
    // The library shows the file itself, and every frame of it takes its full size in memory.
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err("This GIF is too large to show. Make it smaller, then add it.".into());
    }
    let seconds = value["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|s| s.is_finite() && (0.0..1e6).contains(s))
        .unwrap_or(0.);
    Ok(MediaInfo {
        // A GIF of one picture has no length of its own.
        duration_ms: ((seconds * 1000.).round() as u64).max(1),
        width,
        height,
        plays: true,
        shows: true,
        heard: true,
        ..Default::default()
    })
}

/// The real GIF for these settings, so the size and look on screen are the saved ones.
pub fn preview(
    input_path: &Path,
    start_ms: u64,
    end_ms: u64,
    look: Look,
    cancel: &AtomicBool,
    progress: impl FnMut(f32),
) -> Result<Vec<u8>> {
    cancelled(cancel)?;
    look.check()?;
    let path = source(input_path)?;
    let dir = scratch::root()?;
    let draft = make(&path, &dir, start_ms, end_ms, look, cancel, progress)?;
    fs::read(draft.job.file()).map_err(|_| FAILED.into())
}

pub fn export(
    input_path: &Path,
    output: &Path,
    start_ms: u64,
    end_ms: u64,
    look: Look,
    cancel: &AtomicBool,
    progress: impl FnMut(f32),
) -> Result<Made> {
    cancelled(cancel)?;
    look.check()?;
    look.once_ms(start_ms, end_ms)?;
    let path = source(input_path)?;
    let target = destination_as(output, &["gif"])?;
    let dir = target.parent().ok_or("Choose a folder on this computer.")?;
    let draft = make(&path, dir, start_ms, end_ms, look, cancel, progress)?;
    disk::check(dir)?;
    cancelled(cancel)?;
    disk::publish(&draft.job.file(), &target)?;
    Ok(Made {
        file: draft.file,
        width: draft.width,
        height: draft.height,
        duration_ms: draft.duration_ms,
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn look(change: impl FnOnce(&mut Look)) -> Look {
        let mut look = Look {
            size: 480,
            fps: 10,
            quality: Quality::High,
            speed: 100,
            repeat: Repeat::Forever,
            fit: 0,
        };
        change(&mut look);
        look
    }

    #[test]
    fn local_gif_selection_and_safeguards() {
        let dir = env::temp_dir().join(format!("ms-gif-{:x}", RandomState::new().hash_one("gif")));
        fs::create_dir(&dir).unwrap();
        let input = dir.join("test #1.mp4");
        let output = dir.join("selected.GIF");
        assert!(
            tool("ffmpeg")
                .unwrap()
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "color=red:s=360x640:r=30:d=2,drawbox=color=blue:t=fill:enable='gte(t,1)'",
                    "-c:v",
                    "libx264",
                    "-threads",
                    "2"
                ])
                .arg(&input)
                .status()
                .unwrap()
                .success()
        );
        let original = fs::read(&input).unwrap();
        let cancel = AtomicBool::new(false);
        for (start, end) in [(0, 99), (200, 100), (0, 30_001), (500, 2001)] {
            assert!(export(&input, &output, start, end, look(|_| ()), &cancel, |_| ()).is_err());
        }
        assert!(
            export(
                Path::new("https://example.invalid/test.mp4"),
                &output,
                0,
                1000,
                look(|_| ()),
                &cancel,
                |_| ()
            )
            .is_err()
        );
        assert!(export(&input, &input, 0, 1000, look(|_| ()), &cancel, |_| ()).is_err());
        assert!(
            export(
                &input,
                &output,
                0,
                1000,
                look(|_| ()),
                &AtomicBool::new(true),
                |_| ()
            )
            .is_err()
        );
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        export(&input, &output, 1037, 1537, look(|_| ()), &cancel, |_| ()).unwrap();
        let gif = fs::read(&output).unwrap();
        assert_eq!(&gif[..10], b"GIF89a\x0e\x01\xe0\x01"); // 270 x 480
        assert!(gif.windows(15).any(|s| s == b"NETSCAPE2.0\x03\x01\x00\x00"));
        let pixels = tool("ffmpeg")
            .unwrap()
            .args(["-i"])
            .arg(&output)
            .args([
                "-vf",
                "scale=1:1",
                "-pix_fmt",
                "rgb24",
                "-fps_mode",
                "passthrough",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()
            .unwrap();
        assert!(pixels.status.success());
        assert_eq!(pixels.stdout.len(), 5 * 3);
        assert!(
            pixels
                .stdout
                .chunks_exact(3)
                .all(|rgb| rgb[2] > 200 && rgb[0] < 40)
        );
        assert!(export(&input, &output, 0, 1000, look(|_| ()), &cancel, |_| ()).is_err());
        assert_eq!(fs::read(&output).unwrap(), gif);
        assert_eq!(fs::read(&input).unwrap(), original);
        fs::remove_file(output).unwrap();
        fs::remove_file(input).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    // Noise barely compresses, so size limits have something to do.
    fn busy() -> (PathBuf, PathBuf) {
        let dir = env::temp_dir().join(format!("ms-gif-{:x}", RandomState::new().hash_one("look")));
        fs::create_dir(&dir).unwrap();
        let input = dir.join("busy.mp4");
        assert!(
            tool("ffmpeg")
                .unwrap()
                .args(["-f", "lavfi", "-i"])
                .arg("testsrc2=s=1280x720:r=30:d=3,noise=alls=40:allf=t")
                .args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-pix_fmt",
                    "yuv420p"
                ])
                .arg(&input)
                .status()
                .unwrap()
                .success()
        );
        (dir, input)
    }

    #[test]
    fn a_size_limit_shrinks_the_gif_until_it_fits() {
        let (dir, input) = busy();
        let cancel = AtomicBool::new(false);
        let made = |fit| {
            let look = look(|l| (l.size, l.fps, l.fit) = (800, 25, fit));
            let output = dir.join(format!("{fit}.gif"));
            let info = export(&input, &output, 0, 1500, look, &cancel, |_| ()).unwrap();
            (info, fs::metadata(output).unwrap().len())
        };
        assert!(made(0).1 > 5_000_000);
        let (info, bytes) = made(5);
        assert!(bytes < 5_000_000 && info.width < 800 && info.duration_ms == 1520);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn settings_change_the_gif_and_nothing_else() {
        let (dir, input) = busy();
        let cancel = AtomicBool::new(false);
        let mut n = 0;
        let mut make = |end: u64, look: Look| {
            n += 1;
            let output = dir.join(format!("{n}.gif"));
            let mut seen = Vec::new();
            let made = export(&input, &output, 0, end, look, &cancel, |f| seen.push(f)).unwrap();
            assert!(seen.windows(2).all(|w| w[0] <= w[1]) && seen.last() == Some(&1.));
            let bytes = fs::read(&output).unwrap();
            // Every picture in a GIF has one graphic control block.
            let frames = bytes
                .windows(4)
                .filter(|b| {
                    *b == [0x21, 0xf9, 4, 4]
                        || *b == [0x21, 0xf9, 4, 5]
                        || *b == [0x21, 0xf9, 4, 0]
                        || *b == [0x21, 0xf9, 4, 1]
                })
                .count();
            let loops = bytes.windows(11).any(|b| b == b"NETSCAPE2.0");
            fs::remove_file(output).unwrap();
            (
                made.width,
                made.height,
                made.duration_ms,
                frames,
                loops,
                bytes,
            )
        };
        let plain = make(1000, look(|_| ()));
        assert_eq!(
            (plain.0, plain.1, plain.2, plain.3, plain.4),
            (480, 270, 1000, 10, true)
        );
        let small = make(1000, look(|l| l.size = 320));
        assert_eq!((small.0, small.1), (320, 180));
        let smooth = make(1000, look(|l| l.fps = 25));
        assert_eq!((smooth.2, smooth.3), (1000, 25));
        let slow = make(1000, look(|l| l.speed = 50));
        assert_eq!((slow.2, slow.3), (2000, 20));
        assert!(!make(1000, look(|l| l.repeat = Repeat::Once)).4);
        let bounce = make(1000, look(|l| l.repeat = Repeat::Bounce));
        assert_eq!((bounce.2, bounce.3), (1900, 19));
        assert!(make(1000, look(|l| l.quality = Quality::Low)).5.len() < plain.5.len());

        // What the page previews is byte for byte what it saves.
        assert_eq!(
            preview(&input, 0, 1000, look(|_| ()), &cancel, |_| ()).unwrap(),
            plain.5
        );
        for bad in [
            look(|l| l.size = 4000),
            look(|l| l.fps = 60),
            look(|l| l.speed = 0),
            look(|l| l.fit = 1),
        ] {
            assert!(preview(&input, 0, 1000, bad, &cancel, |_| ()).is_err());
        }
        assert!(
            look(|l| l.repeat = Repeat::Bounce)
                .once_ms(0, 10_001)
                .is_err()
        );
        assert!(look(|l| l.speed = 50).once_ms(0, 15_001).is_err());
        assert!(serde_json::from_str::<Look>(r#"{"size":480,"fps":10,"quality":"high","speed":100,"repeat":"forever","fit":0,"filter":"movie=x"}"#).is_err());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}

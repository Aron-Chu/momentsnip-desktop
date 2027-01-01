//! The sound of a section, or one still picture, from the same local videos.
use super::*;

const NO_SOUND: &str = "Couldn’t save the sound. Try the other file type.";
/// The file types a video's sound can be saved as.
#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sound {
    M4a,
    Mp3,
    Wav,
    Flac,
}

impl Sound {
    /// What it is called, and its ending.
    pub fn name(self) -> (&'static str, &'static str) {
        match self {
            Sound::M4a => ("M4A sound", "m4a"),
            Sound::Mp3 => ("MP3 sound", "mp3"),
            Sound::Wav => ("WAV sound", "wav"),
            Sound::Flac => ("FLAC sound", "flac"),
        }
    }
}

/// The file types one frame can be saved as.
#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Picture {
    Png,
    Jpg,
    Webp,
}

impl Picture {
    pub fn name(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Picture::Png => ("PNG picture", &["png"]),
            Picture::Jpg => ("JPG picture", &["jpg", "jpeg"]),
            Picture::Webp => ("WebP picture", &["webp"]),
        }
    }
}

const NO_PICTURE: &str = "Couldn’t save this picture. Move to another moment, then try again.";

/// Save only the sound. The new file is exactly as long as the selection.
pub fn sound_only(
    input_path: &Path,
    output: &Path,
    start_ms: u64,
    end_ms: u64,
    kind: Sound,
    cancel: &AtomicBool,
    mut progress: impl FnMut(f32),
) -> Result<(MediaInfo, fs::File)> {
    cancelled(cancel)?;
    let path = source(input_path)?;
    let (_, ending) = kind.name();
    let output = destination_as(output, &[ending])?;
    let dir = output.parent().ok_or("Choose a folder to save in.")?;
    let original = probe_any(&path, cancel)?;
    if !original.has_audio {
        return Err("This video has no sound to save.".into());
    }
    if start_ms >= end_ms || end_ms > original.duration_ms {
        return Err(
            "The start must come before the end, and both must be inside the video.".into(),
        );
    }
    let length = end_ms - start_ms;
    // At most 256 kbit/s, or 48 kHz stereo in 16 bits, plus the reserve.
    let room = match kind {
        Sound::M4a | Sound::Mp3 => 32,
        Sound::Wav | Sound::Flac => 192,
    };
    disk::check_room(dir, length * room)?;
    let job = Staging::new(dir)?;
    let file = job.folder().join(format!("clip.{ending}"));
    let mut cmd = tool("ffmpeg")?;
    cmd.args(["-progress", "pipe:1", "-nostats"]);
    exact_input(&mut cmd, &path, start_ms);
    begin_at(&mut cmd, &path, start_ms);
    cmd.args(["-map", "0:a:0", "-vn", "-sn", "-dn"]);
    cmd.args(["-map_metadata", "-1", "-map_chapters", "-1"]);
    // Sound that starts late or stops early keeps its place, with silence around it.
    cmd.args(["-af", "aresample=async=1:first_pts=0,apad"]);
    cmd.args(["-t", &timestamp(length)]);
    match kind {
        Sound::Mp3 => cmd.args(["-c:a", "libmp3lame", "-q:a", "2", "-f", "mp3"]),
        Sound::M4a => cmd.args(["-c:a", "aac", "-b:a", "192k"]).args([
            "-movflags",
            "+faststart",
            "-f",
            "ipod",
        ]),
        // Past 4 GB an ordinary WAV can't say how long it is.
        Sound::Wav => cmd.args(["-c:a", "pcm_s16le", "-rf64", "auto", "-f", "wav"]),
        Sound::Flac => cmd
            .args(["-c:a", "flac", "-sample_fmt", "s16"])
            .args(["-f", "flac"]),
    };
    cmd.arg(&file);
    let mut last = 0.;
    let mut monitor = |base: f32, share: f32, us: u64| -> Result<()> {
        disk::check(dir)?;
        let fraction = base + share * (us as f32 / (length as f32 * 1000.)).min(1.);
        if fraction > last {
            last = fraction;
            progress(fraction);
        }
        Ok(())
    };
    run(&mut cmd, cancel, 21600, |us| monitor(0., 0.8, us), NO_SOUND)?;
    let info = sound(&file, cancel)?;
    if info.mp3_audio != (kind == Sound::Mp3) || info.duration_ms.abs_diff(length) > 150 {
        return Err("The sound came out a different length from your selection, so it wasn’t saved. Try the other file type.".into());
    }
    let verified = fs::File::open(&file).map_err(|_| NO_SOUND)?;
    let mut verify = tool("ffmpeg")?;
    verify.args(["-progress", "pipe:1", "-nostats"]);
    sound_input(&mut verify, &file);
    verify.args(["-map", "0:a:0", "-abort_on", "empty_output_stream"]);
    verify.args(["-f", "null", "-"]);
    run(
        &mut verify,
        cancel,
        21600,
        |us| monitor(0.8, 0.19, us),
        NO_SOUND,
    )?;
    publish_staged(&file, &output, dir, cancel)?;
    progress(1.);
    Ok((info, verified))
}

/// Save the frame at this moment at the video's full size.
pub fn picture(
    input_path: &Path,
    output: &Path,
    at_ms: u64,
    kind: Picture,
    cancel: &AtomicBool,
) -> Result<(u32, u32, fs::File)> {
    cancelled(cancel)?;
    let path = source(input_path)?;
    let output = destination_as(output, kind.name().1)?;
    let dir = output.parent().ok_or("Choose a folder to save in.")?;
    let original = probe_any(&path, cancel)?;
    if at_ms > original.duration_ms {
        return Err("Choose a moment inside the video.".into());
    }
    disk::check(dir)?;
    let job = Staging::new(dir)?;
    let file = job.folder().join("clip.picture");
    let mut cmd = tool("ffmpeg")?;
    held_input(&mut cmd, &path, at_ms);
    cmd.args(["-map", "0:V:0", "-frames:v", "1", "-map_metadata", "-1"]);
    // Non-square pixels would look squashed in a picture viewer.
    cmd.arg("-vf").arg(format!(
        "{HOLD},fps=1000:start_time=0:round=down,{}scale=w='max(1,round(iw*sar))':h=ih,setsar=1",
        to_sdr(original.hdr)
    ));
    let reader = match kind {
        Picture::Png => {
            cmd.args(["-c:v", "png", "-pix_fmt", "rgb24"]);
            "png_pipe"
        }
        Picture::Jpg => {
            cmd.args(["-c:v", "mjpeg", "-pix_fmt", "yuvj420p", "-q:v", "2"]);
            "jpeg_pipe"
        }
        Picture::Webp => {
            cmd.args(["-c:v", "libwebp", "-pix_fmt", "yuv420p", "-quality", "92"]);
            "webp_pipe"
        }
    };
    cmd.args(["-f", "image2", "-update", "1"]).arg(&file);
    run(&mut cmd, cancel, 60, |_| disk::check(dir), NO_PICTURE)?;
    let verified = fs::File::open(&file).map_err(|_| NO_PICTURE)?;
    let mut check = tool("ffprobe")?;
    check.args(["-count_frames", "-show_entries"]);
    check.args(["stream=width,height,nb_read_frames", "-of", "csv=p=0"]);
    check.args(["-protocol_whitelist", "file", "-f"]);
    check.args([reader, "-i"]);
    check.arg(&file);
    let answer = run(&mut check, cancel, 30, |_| Ok(()), NO_PICTURE)?;
    let numbers: Vec<u32> = std::str::from_utf8(&answer)
        .map_err(|_| NO_PICTURE)?
        .trim()
        .split(',')
        .filter_map(|n| n.parse().ok())
        .collect();
    let [width, height, 1] = numbers[..] else {
        return Err(NO_PICTURE.into());
    };
    publish_staged(&file, &output, dir, cancel)?;
    Ok((width, height, verified))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn sound_and_pictures_match_the_selection() {
        let dir = env::temp_dir().join(format!("ms-other-{:x}", RandomState::new().hash_one("o")));
        fs::create_dir(&dir).unwrap();
        let video = dir.join("film é.mp4");
        // Blue from the second second. The sound starts late and stops early.
        assert!(
            tool("ffmpeg")
                .unwrap()
                .args(["-f", "lavfi", "-i"])
                .arg("color=red:s=720x480:r=30:d=4,drawbox=color=blue:t=fill:enable='gte(t,1)',setsar=8/9")
                .args(["-itsoffset", "1", "-f", "lavfi", "-i", "sine=frequency=440:duration=2"])
                .args(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"])
                .arg(&video)
                .status()
                .unwrap()
                .success()
        );
        let original = fs::read(&video).unwrap();
        let cancel = AtomicBool::new(false);
        for (name, start, end, kind) in [
            ("a.m4a", 0, 4000, Sound::M4a),
            ("b.mp3", 500, 3700, Sound::Mp3),
            ("c.MP3", 1000, 1500, Sound::Mp3),
            ("d.wav", 0, 4000, Sound::Wav),
            ("e.flac", 500, 3700, Sound::Flac),
        ] {
            let output = dir.join(name);
            let (info, file) =
                sound_only(&video, &output, start, end, kind, &cancel, |_| ()).unwrap();
            assert!(
                info.duration_ms.abs_diff(end - start) <= 150,
                "{name}: {info:?}"
            );
            let again = inspect_sound(&output).unwrap();
            assert_eq!(again.mp3_audio, kind == Sound::Mp3);
            drop(file);
            let kept = fs::read(&output).unwrap();
            // Uncompressed really is, and lossless is smaller than that.
            let whole = (info.duration_ms * 88) as usize;
            assert!(kind != Sound::Wav || kept.starts_with(b"RIFF") && kept.len() > whole);
            assert!(kind != Sound::Flac || kept.starts_with(b"fLaC") && kept.len() < whole);
            assert!(sound_only(&video, &output, start, end, kind, &cancel, |_| ()).is_err());
            assert_eq!(fs::read(&output).unwrap(), kept);
            fs::remove_file(output).unwrap();
        }
        for (name, at, blue, kind) in [
            ("a.png", 500, false, Picture::Png),
            ("b.jpg", 1500, true, Picture::Jpg),
            ("c.jpeg", 3950, true, Picture::Jpg),
            ("d.webp", 500, false, Picture::Webp),
            ("e.webp", 3950, true, Picture::Webp),
        ] {
            let output = dir.join(name);
            let (width, height, file) = picture(&video, &output, at, kind, &cancel).unwrap();
            assert_eq!((width, height), (640, 480));
            drop(file);
            let pixel = tool("ffmpeg")
                .unwrap()
                .arg("-i")
                .arg(&output)
                .args([
                    "-vf",
                    "scale=1:1",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "-",
                ])
                .output()
                .unwrap()
                .stdout;
            assert_eq!(pixel[2] > pixel[0], blue, "{name}: {pixel:?}");
            assert!(picture(&video, &output, at, kind, &cancel).is_err());
            fs::remove_file(output).unwrap();
        }
        // The name must match what was chosen, so a WAV never hides in an MP3.
        let (mp3, png) = (Sound::Mp3, Picture::Png);
        for bad in ["a.gif", "a.mp4", "a.wav", "a.webp"] {
            assert!(sound_only(&video, &dir.join(bad), 0, 1000, mp3, &cancel, |_| ()).is_err());
            assert!(picture(&video, &dir.join(bad), 0, png, &cancel).is_err());
        }
        assert!(sound_only(&video, &dir.join("a.mp3"), 0, 9000, mp3, &cancel, |_| ()).is_err());
        assert!(picture(&video, &dir.join("a.png"), 9000, png, &cancel).is_err());
        let stopped = AtomicBool::new(true);
        assert!(sound_only(&video, &dir.join("a.mp3"), 0, 1000, mp3, &stopped, |_| ()).is_err());
        assert_eq!(fs::read(&video).unwrap(), original);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}

//! Every kind of video the trim screen opens, through every kind of save.
use super::*;

struct Kind {
    file: &'static str,
    args: &'static str,
    format: Option<&'static str>,
    hdr: bool,
    copies: bool,
    size: (u32, u32),
}

const KINDS: &[Kind] = &[
    // An iPhone: HEVC, 10-bit HLG, turned on its side, with pictures that lean on a later keyframe.
    Kind {
        file: "phone.MOV",
        args: "-vf format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc -c:v libx265 -preset ultrafast -tag:v hvc1 -x265-params log-level=error:keyint=60:open-gop=1:bframes=3:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc -c:a aac",
        format: Some("HEVC"),
        hdr: true,
        copies: false,
        size: (320, 180),
    },
    Kind {
        file: "plain hevc.mp4",
        args: "-c:v libx265 -preset ultrafast -tag:v hvc1 -x265-params log-level=error -pix_fmt yuv420p -c:a aac",
        format: Some("HEVC"),
        hdr: false,
        copies: false,
        size: (320, 180),
    },
    // OBS and most converters.
    Kind {
        file: "recording.mkv",
        args: "-c copy",
        format: None,
        hdr: false,
        copies: true,
        size: (320, 180),
    },
    Kind {
        file: "film.mkv",
        args: "-c:v libx265 -preset ultrafast -x265-params log-level=error -pix_fmt yuv420p10le -c:a ac3 -ac 6",
        format: Some("HEVC"),
        hdr: false,
        copies: false,
        size: (320, 180),
    },
    Kind {
        file: "opus.mkv",
        args: "-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -c:a libopus",
        format: Some("VP9"),
        hdr: false,
        copies: false,
        size: (320, 180),
    },
    Kind {
        file: "old.avi",
        args: "-c:v mpeg4 -vtag XVID -q:v 3 -bf 2 -g 60 -c:a libmp3lame",
        format: Some("MPEG-4"),
        hdr: false,
        copies: false,
        size: (320, 180),
    },
    Kind {
        file: "camera.avi",
        args: "-vf scale=321:181,setsar=1 -c:v mjpeg -q:v 3 -pix_fmt yuvj422p -c:a pcm_s16le",
        format: Some("Motion JPEG"),
        hdr: false,
        copies: false,
        size: (321, 181),
    },
    Kind {
        file: "h264.avi",
        args: "-c:v libx264 -bf 0 -g 60 -pix_fmt yuv420p -c:a libmp3lame",
        format: None,
        hdr: false,
        copies: false,
        size: (320, 180),
    },
];

/// Red until 3.3 s, green until 7.6 s, then blue.
fn colour(rgb: &[u8]) -> usize {
    (0..3).max_by_key(|i| rgb[*i]).unwrap()
}

fn whole_trip(tmp: &Fixture, base: &Path, kind: &Kind) {
    let name = kind.file;
    let src = tmp.0.join(name);
    let made = tool("ffmpeg")
        .unwrap()
        .arg("-i")
        .arg(base)
        .args(kind.args.split(' '))
        .arg(&src)
        .status()
        .unwrap();
    assert!(made.success(), "{name}");
    let never = AtomicBool::new(false);
    let info = open(&src).unwrap_or_else(|e| panic!("{name}: {e}"));
    assert_eq!((info.width, info.height), kind.size, "{name}");
    assert_eq!(
        (info.format, info.hdr, info.copies, info.has_audio),
        (kind.format, kind.hdr, kind.copies, true),
        "{name}"
    );
    assert!(info.duration_ms.abs_diff(12_000) <= 40, "{name}: {info:?}");
    // None of these is promised to play as it is, so none passes for a finished save.
    assert!(!info.plays && inspect(&src).is_err(), "{name}");

    for (at, want) in [
        (0, 0),
        (100, 0),
        (3200, 0),
        (3400, 1),
        (7500, 1),
        (7700, 2),
        (11_900, 2),
    ] {
        let frame = preview(&src, at, info.hdr).unwrap_or_else(|e| panic!("{name} {at}: {e}"));
        let middle = (200 * 1280 + 200) * 3;
        assert_eq!(colour(&frame[middle..middle + 3]), want, "{name} at {at}");
    }

    let save = |mode: Mode| {
        let out = tmp.0.join(format!("{name} {mode:?}.mp4"));
        export(&src, &out, 3300, 7600, mode, &never, |_| {}).map(|(info, _)| (info, out))
    };
    for mode in [Mode::Precise, Mode::Compact] {
        let (clip, out) = save(mode).unwrap_or_else(|e| panic!("{name} {mode:?}: {e}"));
        assert!(clip.plays && !clip.hdr && clip.has_audio, "{name} {clip:?}");
        assert!(clip.duration_ms.abs_diff(4300) <= 20, "{name} {clip:?}");
        let even = (kind.size.0 / 2 * 2, kind.size.1 / 2 * 2);
        assert_eq!((clip.width, clip.height), even, "{name} {mode:?}");
        let [red, green, blue] = colours(&out);
        assert!(
            red + blue <= 1 && green.abs_diff(129) <= 1,
            "{name} {mode:?} {red} {green} {blue}"
        );
    }
    // The first moments of a file are a place of their own for some formats.
    for start in [0, 100] {
        let out = tmp.0.join(format!("{name} from {start}.mp4"));
        let (clip, _) = export(&src, &out, start, 2000, Mode::Precise, &never, |_| {})
            .unwrap_or_else(|e| panic!("{name} from {start}: {e}"));
        assert!(
            clip.duration_ms.abs_diff(2000 - start) <= 20,
            "{name} {clip:?}"
        );
        let [red, others @ ..] = colours(&out);
        assert!(
            red.abs_diff((2000 - start as usize) * 30 / 1000) <= 1,
            "{name} {start} {red}"
        );
        assert_eq!(others, [0, 0], "{name} from {start}");
        let (stage, _file, _) = playing_copy(&src, start, 2000, &info, &never).unwrap();
        let first = preview(&stage.file(), 0, false).unwrap();
        assert_eq!(
            colour(&first[(200 * 1280 + 200) * 3..][..3]),
            0,
            "{name} {start}"
        );
        drop((stage, _file));
    }
    let copied = save(Mode::FastCopy);
    assert_eq!(copied.is_ok(), kind.copies, "{name} {:?}", copied.err());
    if let Ok((clip, _)) = copied {
        assert!(
            clip.plays && clip.duration_ms.abs_diff(4300) <= 250,
            "{clip:?}"
        );
        assert!(copy_lead(&src, 3300).unwrap().abs_diff(1300) <= 1);
    }

    // Every kind that opens can become a WebM too, in ordinary colour.
    let webm = Finish {
        webm: true,
        ..Default::default()
    };
    let (clip, _) = export_as(
        &src,
        &tmp.0.join(format!("{name}.webm")),
        3300,
        4100,
        Mode::Precise,
        webm,
        &never,
        |_| {},
    )
    .unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(
        clip.has_audio && !clip.hdr && clip.duration_ms.abs_diff(800) <= 100,
        "{name}: {clip:?}"
    );

    let (sound, _) = other::sound_only(
        &src,
        &tmp.0.join(format!("{name}.mp3")),
        3300,
        7600,
        other::Sound::Mp3,
        &never,
        |_| {},
    )
    .unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(sound.duration_ms.abs_diff(4300) <= 150, "{name}");
    let png = tmp.0.join(format!("{name}.png"));
    let (width, height, _) = other::picture(&src, &png, 5000, other::Picture::Png, &never).unwrap();
    assert_eq!((width, height), kind.size, "{name}");
    let look = serde_json::json!({
        "size": 320, "fps": 10, "quality": "medium", "speed": 100, "repeat": "forever", "fit": 0
    });
    let gif = tmp.0.join(format!("{name}.gif"));
    let look = serde_json::from_value(look).unwrap();
    let made = gif::export(&src, &gif, 5000, 6000, look, &never, |_| {}).unwrap();
    assert_eq!(made.duration_ms, 1000, "{name}");

    // What Play clip shows is the same moment, in a form the window can play.
    let (stage, _file, to) = playing_copy(&src, 3300, 7600, &info, &never).unwrap();
    let part = probe(&stage.file(), &never).unwrap();
    assert_eq!(to, 7600);
    assert!(
        part.duration_ms.abs_diff(4300) <= 40 && part.has_audio,
        "{name} {part:?}"
    );
    let [red, green, blue] = colours(&stage.file());
    assert!(
        red + blue <= 1 && green.abs_diff(129) <= 1,
        "{name} part {red} {green} {blue}"
    );
    let folder = stage.folder().to_owned();
    drop((stage, _file));
    assert!(!folder.exists(), "{name}");
}

#[test]
fn phone_mkv_and_avi_videos_open_play_and_save() {
    let tmp = Fixture::new();
    let base = tmp.video(true);
    // Side by side, but not all at once: each one runs FFmpeg itself.
    for some in KINDS.chunks(3) {
        thread::scope(|scope| {
            for kind in some {
                scope.spawn(|| whole_trip(&tmp, &base, kind));
            }
        });
    }
}

/// What each kind of file is taken as: whether the window plays it, and the
/// names it gives for a picture or a sound that the window may not play.
struct Kept {
    file: &'static str,
    args: &'static str,
    plays: bool,
    standard: bool,
    picture: Option<&'static str>,
    silent: Option<&'static str>,
}

const fn kept(file: &'static str, args: &'static str) -> Kept {
    Kept {
        file,
        args,
        plays: true,
        standard: false,
        picture: None,
        silent: None,
    }
}

const KEPT: &[Kept] = &[
    // What Instagram sends, and what the extension saves from it as it is.
    kept(
        "vp9.mp4",
        "-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -c:a aac",
    ),
    kept(
        "vp9.webm",
        "-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -c:a libopus",
    ),
    kept(
        "vp8.webm",
        "-c:v libvpx -deadline realtime -cpu-used 8 -c:a libvorbis",
    ),
    kept(
        "av1.mp4",
        "-c:v libaom-av1 -usage realtime -cpu-used 8 -threads 4 -pix_fmt yuv420p -c:a aac",
    ),
    kept(
        "ten bit.mp4",
        "-c:v libx264 -preset ultrafast -pix_fmt yuv420p10le -c:a aac",
    ),
    kept("flac.mp4", "-c:v copy -c:a flac"),
    kept("camera.mov", "-c:v copy -c:a pcm_s16le"),
    kept(
        "no sound.mp4",
        "-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -an",
    ),
    Kept {
        standard: true,
        ..kept("two sounds.mp4", "-map 0:v -map 0:a -map 0:a -c copy")
    },
    Kept {
        standard: true,
        ..kept(
            "uneven.m4v",
            "-vf select='not(mod(n\\,3))+lt(n\\,20)' -fps_mode vfr -c:v libx264 -preset ultrafast -c:a aac",
        )
    },
    Kept {
        plays: false,
        picture: Some("HEVC"),
        ..kept(
            "hevc.mp4",
            "-c:v libx265 -preset ultrafast -tag:v hvc1 -x265-params log-level=error -pix_fmt yuv420p -c:a aac",
        )
    },
    Kept {
        plays: false,
        silent: Some("AC-3"),
        ..kept("cinema.mp4", "-c:v copy -c:a ac3")
    },
];

fn bytes_of(path: &Path) -> Vec<u8> {
    fs::read(path).unwrap()
}

#[test]
fn the_library_keeps_what_the_trim_screen_opens() {
    let tmp = Fixture::new();
    let base = tmp.video(true);
    let shelf = tmp.0.join("shelf");
    let catalog = crate::library::Library::new(shelf.clone());
    let never = AtomicBool::new(false);
    for kind in KEPT {
        let name = kind.file;
        let src = tmp.0.join(name);
        let made = tool("ffmpeg")
            .unwrap()
            .args(["-t", "2", "-i"])
            .arg(&base)
            .args(kind.args.split(' '))
            .arg(&src)
            .status()
            .unwrap();
        assert!(made.success(), "{name}");
        let before = bytes_of(&src);

        let info = open(&src).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(
            (info.plays, info.standard),
            (kind.plays, kind.standard),
            "{name} {info:?}"
        );
        assert_eq!(info.shows, kind.picture.is_none(), "{name}");
        assert_eq!(info.sound.filter(|_| !info.heard), kind.silent, "{name}");
        if let Some(picture) = kind.picture {
            assert_eq!(info.format, Some(picture), "{name}");
        }
        // A finished MP4 still has to be the ordinary kind.
        assert_eq!(inspect(&src).is_ok(), kind.standard, "{name}");

        let entry =
            crate::shelf::add_file(&catalog, &src).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!((entry.kind, entry.status), ("video", "ready"), "{name}");
        assert_eq!((entry.width, entry.height), (320, 180), "{name}");
        let card = thumbnail(&src, 500).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(card.len() > 100, "{name}");

        let out = tmp.0.join(format!("{name} trimmed.mp4"));
        let (clip, _) = export(&src, &out, 500, 1500, Mode::Precise, &never, |_| {})
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(clip.standard && clip.plays, "{name} {clip:?}");
        assert!(clip.duration_ms.abs_diff(1000) <= 70, "{name} {clip:?}");
        assert!(crate::shelf::add_file(&catalog, &out).is_ok(), "{name}");
        assert!(before == bytes_of(&src), "{name} was changed");
    }
    assert_eq!(catalog.list().unwrap().len(), KEPT.len() * 2);
    fs::remove_dir_all(shelf).unwrap();
}

#[test]
fn every_kind_of_save_can_be_added() {
    let tmp = Fixture::new();
    let base = tmp.video(true);
    let shelf = tmp.0.join("shelf");
    let catalog = crate::library::Library::new(shelf.clone());
    let never = AtomicBool::new(false);
    let webm = Finish {
        webm: true,
        ..Default::default()
    };
    let saves = ["save.webm", "save.gif", "save.mp3", "save.m4a"].map(|name| tmp.0.join(name));
    let [film, picture, mp3, m4a] = &saves;
    export_as(&base, film, 0, 1000, Mode::Precise, webm, &never, |_| {}).unwrap();
    let look = serde_json::json!({
        "size": 320, "fps": 10, "quality": "medium", "speed": 100, "repeat": "forever", "fit": 0
    });
    let look = serde_json::from_value(look).unwrap();
    gif::export(&base, picture, 0, 1000, look, &never, |_| {}).unwrap();
    for (path, kind) in [(mp3, other::Sound::Mp3), (m4a, other::Sound::M4a)] {
        other::sound_only(&base, path, 0, 1000, kind, &never, |_| {}).unwrap();
    }
    let kinds = saves.each_ref().map(|path| {
        let entry =
            crate::shelf::add_file(&catalog, path).unwrap_or_else(|e| panic!("{path:?} {e}"));
        assert!(entry.duration_ms.abs_diff(1000) <= 100, "{path:?}");
        entry.kind
    });
    assert_eq!(kinds, ["video", "gif", "sound", "sound"]);
    // A picture joins right after its save, with no length and the size of the video.
    let join = |path: &Path, width, height| {
        let info = MediaInfo {
            width,
            height,
            ..Default::default()
        };
        crate::shelf::add_save(&catalog, path, &crate::Source::new(path, info))
    };
    for (name, kind) in [
        ("still.png", other::Picture::Png),
        ("still.jpg", other::Picture::Jpg),
        ("still.webp", other::Picture::Webp),
    ] {
        let path = tmp.0.join(name);
        let (width, height, _) = other::picture(&base, &path, 500, kind, &never).unwrap();
        let entry = join(&path, width, height).unwrap_or_else(|e| panic!("{name} {e}"));
        assert_eq!((entry.kind, entry.duration_ms), ("picture", 0), "{name}");
        assert_eq!((entry.width, entry.height), (width, height), "{name}");
    }
    // One the library can't show stays out, as it does through Add files.
    let huge = tmp.0.join("huge.png");
    let file = fs::File::create(&huge).unwrap();
    file.set_len(photo::MAX_BYTES + 1).unwrap();
    assert!(join(&huge, 640, 360).is_err());
    assert_eq!(catalog.list().unwrap().len(), 7);
    fs::remove_dir_all(shelf).unwrap();
}

#[test]
fn a_file_the_library_leaves_out_says_why() {
    let tmp = Fixture::new();
    let base = tmp.video(true);
    let shelf = tmp.0.join("shelf");
    let catalog = crate::library::Library::new(shelf.clone());
    let make = |name: &str, args: &str| {
        let path = tmp.0.join(name);
        let mut cmd = tool("ffmpeg").unwrap();
        cmd.args(["-t", "1", "-i"]).arg(&base).args(args.split(' '));
        assert!(cmd.arg(&path).status().unwrap().success(), "{name}");
        path
    };
    let whole = bytes_of(&base);
    let written = |name: &str, bytes: &[u8]| {
        let path = tmp.0.join(name);
        fs::write(&path, bytes).unwrap();
        path
    };
    let vp9 = "-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -c:a libopus";
    let webm = make("film.webm", vp9);
    for (path, words) in [
        (make("film.mkv", "-c copy"), "save it as an MP4"),
        (
            written("cut short.mp4", &whole[..whole.len() / 2]),
            "incomplete",
        ),
        (written("empty.mp4", b""), "Choose a file on this computer"),
        (
            written("notes.txt", b"words"),
            "Choose a video as MP4, MOV, M4V or WebM",
        ),
        (written("not.gif", b"GIF89a"), "read this GIF"),
        (
            written("wrong.mp4", &bytes_of(&webm)),
            "Rename it to end in .webm",
        ),
        (written("wrong.webm", &whole), "Rename it to end in .mp4"),
        // A recording that nobody finished has no length to show or trim to.
        (make("live.webm", &format!("{vp9} -live 1")), "Open video"),
    ] {
        let before = bytes_of(&path);
        let why = crate::shelf::add_file(&catalog, &path)
            .err()
            .unwrap_or_else(|| panic!("{path:?} was added"));
        assert!(why.contains(words), "{path:?}: {why}");
        assert!(before == bytes_of(&path), "{path:?} was changed");
    }
    assert!(!shelf.exists());
}

/// The person's own files, copied somewhere first: MS_REAL_CLIPS names the folder.
#[test]
#[ignore = "needs a folder of real clips"]
fn real_clips_open_keep_and_trim() {
    let folder = PathBuf::from(env::var_os("MS_REAL_CLIPS").expect("MS_REAL_CLIPS"));
    let tmp = Fixture::new();
    let shelf = tmp.0.join("shelf");
    let catalog = crate::library::Library::new(shelf.clone());
    let never = AtomicBool::new(false);
    for src in fs::read_dir(folder)
        .unwrap()
        .map(|item| item.unwrap().path())
    {
        let before = bytes_of(&src);
        let info = open(&src).unwrap_or_else(|e| panic!("{src:?}: {e}"));
        assert!(info.plays, "{src:?} {info:?}");
        let entry =
            crate::shelf::add_file(&catalog, &src).unwrap_or_else(|e| panic!("{src:?}: {e}"));
        assert_eq!(entry.status, "ready");
        assert!(thumbnail(&src, info.duration_ms / 3).unwrap().len() > 1000);
        let out = tmp.0.join("trimmed.mp4");
        let (clip, _) = export(&src, &out, 1000, 3000, Mode::Precise, &never, |_| {}).unwrap();
        assert!(
            clip.standard && clip.duration_ms.abs_diff(2000) <= 50,
            "{clip:?}"
        );
        fs::remove_file(out).unwrap();
        assert!(before == bytes_of(&src), "{src:?} was changed");
        println!("{} {info:?}", entry.filename);
    }
    fs::remove_dir_all(shelf).unwrap();
}

#[test]
fn a_card_reads_hdr_from_the_file_itself() {
    let tmp = Fixture::new();
    let made = |name: &str, transfer: &str| {
        let path = tmp.0.join(name);
        let filter = format!(
            "format=yuv420p10le,setparams=color_primaries=bt2020:color_trc={transfer}:colorspace=bt2020nc"
        );
        let mut cmd = tool("ffmpeg").unwrap();
        cmd.args([
            "-f",
            "lavfi",
            "-i",
            "color=gray:s=320x180:r=30:d=1",
            "-vf",
            &filter,
        ]);
        cmd.args(["-c:v", "libx264", "-preset", "ultrafast"]);
        assert!(cmd.arg(&path).status().unwrap().success());
        path
    };
    for (name, transfer, hdr) in [
        ("pq.mp4", "smpte2084", true),
        ("hlg.mov", "arib-std-b67", true),
        ("plain.mp4", "bt709", false),
    ] {
        let path = made(name, transfer);
        assert_eq!(says_hdr(&path), hdr, "{name}");
        assert!(thumbnail(&path, 0).is_ok(), "{name}");
    }
    fs::write(tmp.0.join("odd.mp4"), [0; 40]).unwrap();
    assert!(!says_hdr(&tmp.0.join("odd.mp4")));
}

#[test]
fn hdr_white_stays_white_and_the_clip_is_standard_video() {
    let tmp = Fixture::new();
    let src = tmp.0.join("bright.mov");
    // Ordinary white in HLG and PQ is far below the top of the range.
    for (transfer, level) in [("arib-std-b67", 721), ("smpte2084", 572)] {
        let _ = fs::remove_file(&src);
        let filter = format!(
            "format=yuv420p10le,geq=lum={level}:cb=512:cr=512,setparams=color_primaries=bt2020:color_trc={transfer}:colorspace=bt2020nc:range=tv"
        );
        let params = format!(
            "log-level=error:colorprim=bt2020:transfer={transfer}:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400"
        );
        let made = tool("ffmpeg")
            .unwrap()
            .args([
                "-f",
                "lavfi",
                "-i",
                "color=black:s=320x180:r=30:d=1",
                "-vf",
                &filter,
            ])
            .args([
                "-c:v",
                "libx265",
                "-preset",
                "ultrafast",
                "-x265-params",
                &params,
            ])
            .arg(&src)
            .status()
            .unwrap();
        assert!(made.success());
        let info = open(&src).unwrap();
        assert!(info.hdr);
        let frame = preview(&src, 500, true).unwrap();
        let middle = &frame[(360 * 1280 + 640) * 3..][..3];
        assert!(
            middle.iter().all(|v| (200..240).contains(v)),
            "{transfer} {middle:?}"
        );
        let out = tmp.0.join(format!("{transfer}.mp4"));
        export(
            &src,
            &out,
            0,
            1000,
            Mode::Precise,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let mut cmd = tool("ffprobe").unwrap();
        cmd.args(["-show_streams", "-show_frames", "-read_intervals", "%+#1"]);
        input(&mut cmd, &out);
        let told = String::from_utf8(cmd.output().unwrap().stdout).unwrap();
        assert!(told.contains("color_transfer=bt709") && told.contains("color_space=bt709"));
        for left in ["bt2020", "smpte2084", "arib", "Mastering", "Content light"] {
            assert!(!told.contains(left), "{transfer} {left}\n{told}");
        }
    }
}

#[test]
fn a_renamed_or_unknown_file_is_refused() {
    let tmp = Fixture::new();
    let video = tmp.video(false);
    for name in ["not really.mkv", "not really.avi"] {
        let fake = tmp.0.join(name);
        fs::copy(&video, &fake).unwrap();
        assert!(open(&fake).is_err(), "{name}");
    }
    assert!(format_name("cinepak").is_err());
    assert_eq!(clock_seconds("00:01:02.500000000"), Some(62.5));
    assert_eq!(clock_seconds("N/A"), None);
}

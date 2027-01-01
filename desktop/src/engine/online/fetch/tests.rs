//! Made-up media on a loopback server, the real helper and the real encoder.
//! No test here asks a public site for anything.
use super::*;
use std::{
    collections::HashMap,
    io::Write,
    net::{TcpListener, TcpStream},
    sync::Arc,
};

#[test]
fn names_are_readable_and_never_a_path() {
    assert_eq!(title("  Lava\n\u{202e}coast \u{7}walk "), "Lava coast walk");
    assert_eq!(
        file_name("Notes 4: lava, coast / sky?", "x"),
        "Notes 4 lava, coast sky"
    );
    assert_eq!(file_name(r"..\..\Windows\a", "x"), "Windows a");
    for bad in ["", "...", "CON", "nul.txt", "Com1", "LPT9.a", "???"] {
        assert_eq!(file_name(bad, "youtube-abc"), "youtube-abc", "{bad}");
    }
    assert_eq!(file_name("Command line", "x"), "Command line");
    assert!(file_name(&"é".repeat(400), "x").chars().count() <= 90);
}

#[test]
fn rows_state_sizes_and_refuse_live_or_grouped_posts() {
    let read = |row: &str| {
        super::row(format!(r#"{{"row":{row},"selected":{{}},"formats":[]}}"#).as_bytes())
    };
    let video = read(
        r#"{"title":"A","duration":10.5,"width":1080,"height":1920,"tbr":800,"vcodec":"avc1","acodec":"mp4a"}"#,
    )
    .unwrap();
    assert_eq!((video.lines, video.duration), (Some(1080), Some(10_500)));
    assert_eq!(video.bytes, Some(1_050_000));
    let sound =
        read(r#"{"vcodec":"none","acodec":"mp4a","filesize":5,"filesize_approx":9}"#).unwrap();
    assert!(!sound.picture && sound.sound);
    assert_eq!(sound.bytes, Some(5));
    for live in [
        r#"{"is_live":true}"#,
        r#"{"live_status":"is_live"}"#,
        r#"{"live_status":"is_upcoming"}"#,
    ] {
        assert_eq!(read(live).unwrap_err(), LIVE);
    }
    assert_eq!(read(r#"{"playlist_count":3}"#).unwrap_err(), SEVERAL);
    assert!(read(r#"{"live_status":"was_live","playlist_count":1}"#).is_ok());
    assert!(super::row(b"{broken").is_err());
}

#[test]
fn a_smaller_file_is_only_offered_when_it_is_smaller() {
    let make = |lines, bytes, picture| Row {
        title: String::new(),
        duration: Some(10_000),
        lines,
        bytes,
        picture,
        sound: true,
        silent: false,
    };
    let full = || make(Some(1080), Some(1000), true);
    let two = offers(vec![full(), make(Some(720), None, true)], "name").unwrap();
    assert_eq!(two.title, "name");
    assert!(two.small.is_some() && two.sound.is_none());
    let same = offers(vec![full(), full(), make(None, Some(7), false)], "n").unwrap();
    assert!(same.small.is_none());
    assert_eq!(same.sound.unwrap().bytes, Some(7));
    // Sound out of a video is an estimate of the sound, not of the video.
    let mixed = offers(vec![full(), full(), full()], "n").unwrap();
    assert_eq!(mixed.sound.unwrap().bytes, Some(160_000));
    assert!(offers(vec![full()], "n").is_err());
}

#[test]
fn progress_adds_up_over_two_files_and_ignores_noise() {
    let mut heard = Heard::default();
    for line in [
        "ms NA NA",
        "ms 10 100",
        "noise",
        "ms 100.0 100.0",
        "ms 5 50",
    ] {
        heard.line(line.as_bytes());
    }
    assert_eq!((heard.done(), heard.before + heard.total), (105, 150));
    heard.line(b"{\"row\":1}\r\n");
    heard.line(b"{\"row\":2}");
    assert_eq!(heard.receipt, b"{\"row\":1}");
}

#[test]
fn only_https_media_is_asked_for() {
    for site in ["youtube", "Reddit", "twitter"] {
        for list in [picture(site, false), picture(site, true), sound(site)] {
            // Mark the HTTPS rule, then drop every other filter.
            let marked = list.replace(secure(site), "!");
            let mut depth = 0;
            let plain: String = marked
                .chars()
                .filter(|c| match c {
                    '[' => {
                        depth += 1;
                        false
                    }
                    ']' => {
                        depth -= 1;
                        false
                    }
                    _ => depth == 0,
                })
                .collect();
            for choice in plain.split(['/', '+', '(', ')']).filter(|c| !c.is_empty()) {
                assert!(
                    matches!(choice, "b!" | "ba!" | "bv!" | "bv*!"),
                    "{site}: {choice}"
                );
            }
        }
    }
}

type Files = HashMap<String, (Vec<u8>, &'static str)>;

/// Every request with a range that ends before the file does.
static PARTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// A path that starts with /unsplit/ refuses those. Slow paths start with /slow/ and send a little at a time.
fn answer(mut stream: TcpStream, files: &Files) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
    let Some(Ok(first)) = lines.next() else {
        return;
    };
    let mut range = None;
    let mut end = None;
    for line in lines.map_while(|l| l.ok()).take_while(|l| !l.is_empty()) {
        if let Some(v) = line.to_lowercase().strip_prefix("range: bytes=") {
            let mut ends = v.split('-').map(|n| n.trim().parse::<usize>().ok());
            range = ends.next().flatten();
            end = ends.next().flatten();
        }
    }
    let mut words = first.split(' ');
    let (verb, path) = (words.next().unwrap_or(""), words.next().unwrap_or(""));
    if end.is_some() {
        PARTS.lock().unwrap().push(path.to_owned());
    }
    let name = path
        .trim_start_matches("/slow")
        .trim_start_matches("/unsplit");
    let known = files
        .get(name)
        .filter(|_| end.is_none() || !path.starts_with("/unsplit"));
    let Some((bytes, kind)) = known else {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
    };
    let from = range.unwrap_or(0).min(bytes.len());
    let upto = end.map_or(bytes.len(), |end| (end + 1).min(bytes.len()));
    let part = &bytes[from..upto];
    let head = if range.is_some() {
        format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {from}-{}/{}\r\n",
            upto.saturating_sub(1),
            bytes.len()
        )
    } else {
        "HTTP/1.1 200 OK\r\n".to_owned()
    };
    let _ = write!(
        stream,
        "{head}Content-Type: {kind}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        part.len()
    );
    if verb == "HEAD" {
        return;
    }
    if path.starts_with("/slow") {
        for piece in part.chunks(2048) {
            if stream.write_all(piece).is_err() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
    } else {
        let _ = stream.write_all(part);
    }
}

struct Site {
    dir: PathBuf,
    base: String,
}

impl Site {
    fn new(name: &str) -> Self {
        let dir = env::temp_dir().join(format!("moment-fetch-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("web")).unwrap();
        fs::create_dir_all(dir.join("saved")).unwrap();
        Self {
            dir,
            base: String::new(),
        }
    }
    fn make(&self, args: &str, name: &str) {
        let status = tool("ffmpeg")
            .unwrap()
            .current_dir(self.dir.join("web"))
            .args(args.split_whitespace())
            .arg(name)
            .status()
            .unwrap();
        assert!(status.success(), "{name}");
    }
    fn open(&mut self) {
        let mut files = Files::new();
        for entry in fs::read_dir(self.dir.join("web")).unwrap().flatten() {
            let name = entry.file_name().into_string().unwrap();
            let kind = match name.rsplit('.').next() {
                Some("m3u8") => "application/vnd.apple.mpegurl",
                Some("ts") => "video/mp2t",
                Some("webm") => "video/webm",
                _ => "video/mp4",
            };
            files.insert(format!("/{name}"), (fs::read(entry.path()).unwrap(), kind));
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        self.base = format!("http://{}", listener.local_addr().unwrap());
        let files = Arc::new(files);
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let files = files.clone();
                thread::spawn(move || answer(stream, &files));
            }
        });
    }
    fn video(&self, path: &str) -> Video {
        Video {
            name: "generic-test".into(),
            url: format!("{}{path}", self.base),
            extractor: "generic",
        }
    }
    fn saved(&self, name: &str) -> PathBuf {
        self.dir.join("saved").join(name)
    }
    fn leftovers(&self) -> Vec<String> {
        fs::read_dir(self.dir.join("saved"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect()
    }
}

impl Drop for Site {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn ready() -> bool {
    let ready = tools_ready().is_ok();
    // CI and packaging set this, so a missing tool can't pass as a tested one.
    assert!(
        ready || env::var_os("MS_REQUIRE_TOOLS").is_none(),
        "yt-dlp, Node.js and FFmpeg are needed: {:?}",
        tools_ready()
    );
    if !ready {
        eprintln!("skipped: yt-dlp, Node.js and FFmpeg are needed for this test");
    }
    ready
}

const HD: &str = "-f lavfi -i testsrc2=s=1920x1080:r=10:d=8 -f lavfi -i sine=f=440:d=8 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -g 20 -c:a aac";

#[test]
fn saves_a_whole_video_a_smaller_one_and_its_sound() {
    if !ready() {
        return;
    }
    let mut site = Site::new("whole");
    site.make(
        &format!("{HD} -map 0:v -hls_time 2 -hls_playlist_type vod"),
        "hi.m3u8",
    );
    site.make(
        "-f lavfi -i testsrc2=s=1280x720:r=10:d=8 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -g 20 -hls_time 2 -hls_playlist_type vod",
        "lo.m3u8",
    );
    site.make(
        "-f lavfi -i sine=f=440:d=8 -c:a aac -hls_time 2 -hls_playlist_type vod",
        "au.m3u8",
    );
    fs::write(
        site.dir.join("web/master.m3u8"),
        "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"en\",DEFAULT=YES,URI=\"au.m3u8\"\n\
         #EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS=\"avc1.640028,mp4a.40.2\",AUDIO=\"a\"\nhi.m3u8\n\
         #EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS=\"avc1.64001f,mp4a.40.2\",AUDIO=\"a\"\nlo.m3u8\n",
    )
    .unwrap();
    // The same list with one piece gone from the site.
    let gap = fs::read_to_string(site.dir.join("web/hi.m3u8")).unwrap();
    fs::write(
        site.dir.join("web/gap.m3u8"),
        gap.replace("hi2.ts", "gone.ts"),
    )
    .unwrap();
    site.open();
    let go = AtomicBool::new(false);
    let video = site.video("/master.m3u8");

    let found = look(&video, &go).unwrap();
    assert_eq!(found.whole.lines, Some(1080));
    assert_eq!(found.small.as_ref().unwrap().lines, Some(720));
    assert!(found.sound.is_some());
    assert!(found.duration.is_some_and(|ms| ms.abs_diff(8000) < 200));
    let page = serde_json::to_string(&found).unwrap();
    assert!(!page.contains("127.0.0.1"), "{page}");

    let mut steps = Vec::new();
    let (info, held) = fetch(&video, Want::Whole, &site.saved("a.mp4"), &go, |s| {
        steps.push(s)
    })
    .unwrap();
    assert_eq!(
        (info.width, info.height, info.has_audio),
        (1920, 1080, true)
    );
    assert!(info.duration_ms.abs_diff(8000) < 200);
    drop(held);
    assert!(
        steps
            .iter()
            .any(|s| matches!(s, Step::Downloading { done, total } if *done > 0 && total >= done))
    );
    assert!(steps.iter().any(|s| matches!(s, Step::Checking { .. })));
    assert!(!steps.iter().any(|s| matches!(s, Step::Converting { .. })));

    let (info, _) = fetch(&video, Want::Small, &site.saved("b.mp4"), &go, |_| {}).unwrap();
    assert_eq!((info.width, info.height, info.has_audio), (1280, 720, true));
    for (want, name) in [(Want::Sound, "c.m4a"), (Want::Mp3, "d.mp3")] {
        let (info, _) = fetch(&video, want, &site.saved(name), &go, |_| {}).unwrap();
        assert_eq!((info.width, info.mp3_audio), (0, want == Want::Mp3));
        assert!(info.duration_ms.abs_diff(8000) < 200, "{name}: {info:?}");
    }
    let kept = fs::read(site.saved("c.m4a")).unwrap();
    assert_eq!(
        super::super::super::inspect_sound(&site.saved("d.mp3"))
            .unwrap()
            .width,
        0
    );
    // Sound never goes into a file named like a video, or the other way round.
    assert!(fetch(&video, Want::Sound, &site.saved("e.mp4"), &go, |_| {}).is_err());
    assert!(fetch(&video, Want::Whole, &site.saved("e.m4a"), &go, |_| {}).is_err());
    assert!(fetch(&video, Want::Mp3, &site.saved("e.m4a"), &go, |_| {}).is_err());

    assert!(
        fetch(
            &site.video("/gap.m3u8"),
            Want::Whole,
            &site.saved("f.mp4"),
            &go,
            |_| {}
        )
        .is_err()
    );
    let mut left = site.leftovers();
    left.sort();
    assert_eq!(left, ["a.mp4", "b.mp4", "c.m4a", "d.mp3"]);
    assert_eq!(fs::read(site.saved("c.m4a")).unwrap(), kept);
}

#[test]
fn converts_other_formats_and_leaves_nothing_after_a_stop() {
    if !ready() {
        return;
    }
    let mut site = Site::new("other");
    site.make(
        "-f lavfi -i testsrc2=s=320x180:r=10:d=4 -f lavfi -i sine=f=440:d=4 -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -c:a libopus",
        "clip.webm",
    );
    site.make(HD, "full.mp4");
    site.make(
        "-f lavfi -i testsrc2=s=320x180:r=10:d=4 -c:v libx264 -preset ultrafast -pix_fmt yuv420p",
        "mute.mp4",
    );
    site.open();
    let go = AtomicBool::new(false);

    let mut steps = Vec::new();
    let (info, _) = fetch(
        &site.video("/clip.webm"),
        Want::Whole,
        &site.saved("a.mp4"),
        &go,
        |s| steps.push(s),
    )
    .unwrap();
    assert_eq!((info.width, info.height, info.has_audio), (320, 180, true));
    assert!(steps.iter().any(|s| matches!(s, Step::Converting { .. })));

    // The site never said this one is silent, so it isn't passed off as whole.
    let mute = fetch(
        &site.video("/mute.mp4"),
        Want::Whole,
        &site.saved("b.mp4"),
        &go,
        |_| {},
    );
    assert!(mute.unwrap_err().contains("no sound"));
    let mute = fetch(
        &site.video("/mute.mp4"),
        Want::Sound,
        &site.saved("b.m4a"),
        &go,
        |_| {},
    );
    assert_eq!(mute.unwrap_err(), NO_SOUND);

    let clock = Instant::now();
    let stopped = fetch(
        &site.video("/slow/full.mp4"),
        Want::Whole,
        &site.saved("c.mp4"),
        &go,
        |s| {
            if matches!(s, Step::Downloading { done, .. } if done > 0) {
                go.store(true, Ordering::Relaxed);
            }
        },
    );
    assert_eq!(stopped.unwrap_err(), "Cancelled");
    assert!(
        go.load(Ordering::Relaxed),
        "it stopped before any byte arrived"
    );
    assert!(clock.elapsed() < Duration::from_secs(30));
    assert_eq!(site.leftovers(), ["a.mp4"]);

    go.store(false, Ordering::Relaxed);
    assert!(look(&site.video("/nothing.mp4"), &go).is_err());
    go.store(true, Ordering::Relaxed);
    assert_eq!(
        look(&site.video("/full.mp4"), &go).unwrap_err(),
        "Cancelled"
    );
}

#[test]
fn a_plain_file_comes_in_parts_and_still_arrives_if_the_site_refuses_them() {
    if !ready() {
        return;
    }
    assert!(parts_helper().is_some(), "run cargo build --bins first");
    let mut site = Site::new("parts");
    // Noise doesn't compress, so eight seconds is well over one part.
    site.make(
        "-f lavfi -i nullsrc=s=1280x720:r=10:d=8,geq=random(1)*255:128:128 -f lavfi -i sine=f=440:d=8 -c:v libx264 -preset ultrafast -b:v 24M -pix_fmt yuv420p -c:a aac -movflags +faststart",
        "noise.mp4",
    );
    let size = fs::metadata(site.dir.join("web/noise.mp4")).unwrap().len();
    assert!(size > 17 * 1024 * 1024, "{size}");
    site.open();
    let go = AtomicBool::new(false);
    let mut runs = Vec::new();
    for (path, name) in [("/noise.mp4", "a.mp4"), ("/unsplit/noise.mp4", "b.mp4")] {
        let mut most = 0;
        let (info, _held) = fetch(
            &site.video(path),
            Want::Whole,
            &site.saved(name),
            &go,
            |s| {
                if let Step::Downloading { done, .. } = s {
                    most = most.max(done);
                }
            },
        )
        .unwrap();
        assert!(info.has_audio && info.duration_ms.abs_diff(8000) < 200);
        assert!(most <= size, "{most} of {size}");
        let parts = PARTS.lock().unwrap();
        runs.push(parts.iter().filter(|p| *p == path).count());
    }
    assert!(runs[0] >= 3, "{runs:?}");
    assert_eq!(runs[1], 1, "{runs:?}");
    let same = |name| fs::read(site.saved(name)).unwrap();
    assert!(same("a.mp4") == same("b.mp4"));
    assert_eq!(site.leftovers().len(), 2);
}

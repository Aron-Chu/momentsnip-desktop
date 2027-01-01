//! Pictures in the library. The window shows the file itself, and the wall gets a small copy.
use super::*;

pub const MAX_BYTES: u64 = 64 * 1024 * 1024;
/// More than any phone or camera makes. A small file can claim far more, and would take all the memory.
const MAX_PIXELS: u64 = 250_000_000;
const ERROR: &str =
    "Couldn’t read this picture. Try opening it in another app and saving it again.";
/// iPhones keep their photos this way, and neither the window nor most apps on Windows show them.
pub const HEIC: &str =
    "Momentsnip can’t show HEIC or AVIF pictures. Save it as a JPG or PNG, then add that.";

/// The ending that belongs to this picture, from what is in the file.
pub fn ending(head: &[u8]) -> Option<&'static str> {
    match head {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => Some("png"),
        [0xff, 0xd8, 0xff, ..] => Some("jpg"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("webp"),
        _ => None,
    }
}

/// HEIC and AVIF share the shape of an MP4 and differ in the name after `ftyp`.
pub fn is_heic(head: &[u8]) -> bool {
    head.get(4..8) == Some(b"ftyp")
        && matches!(
            head.get(8..12),
            Some(
                b"heic"
                    | b"heix"
                    | b"heim"
                    | b"heis"
                    | b"hevc"
                    | b"hevx"
                    | b"mif1"
                    | b"msf1"
                    | b"avif"
                    | b"avis"
            )
        )
}

/// Which way up a phone held the camera, 1 to 8 as cameras count it. Only a JPEG says so in practice.
fn turned(head: &[u8]) -> u8 {
    fn find(head: &[u8]) -> Option<u8> {
        let mut at = 2;
        loop {
            let [0xff, marker, high, low] = *head.get(at..at + 4)? else {
                return None;
            };
            let length = usize::from(u16::from_be_bytes([high, low]));
            if marker == 0xe1
                && let Some(tiff) = head.get(at + 4..at + 2 + length)?.strip_prefix(b"Exif\0\0")
            {
                return tag(tiff);
            }
            // The picture itself starts here, so there is no more to find.
            if marker == 0xda || length < 2 {
                return None;
            }
            at += 2 + length;
        }
    }
    fn tag(tiff: &[u8]) -> Option<u8> {
        let little = tiff.starts_with(b"II");
        let two = |at: usize| -> Option<u16> {
            let pair: [u8; 2] = tiff.get(at..at + 2)?.try_into().ok()?;
            Some(if little {
                u16::from_le_bytes(pair)
            } else {
                u16::from_be_bytes(pair)
            })
        };
        let four: [u8; 4] = tiff.get(4..8)?.try_into().ok()?;
        let list = if little {
            u32::from_le_bytes(four)
        } else {
            u32::from_be_bytes(four)
        } as usize;
        let count = usize::from(two(list)?);
        (0..count)
            .map(|n| list + 2 + n * 12)
            .find(|at| two(*at) == Some(0x0112))
            .and_then(|at| two(at + 8))
            .and_then(|n| u8::try_from(n).ok())
    }
    find(head).filter(|n| (1..=8).contains(n)).unwrap_or(1)
}

fn read(path: &Path) -> Result<(&'static str, u8)> {
    let file = fs::File::open(path).map_err(|_| ERROR)?;
    if file.metadata().map_err(|_| ERROR)?.len() > MAX_BYTES {
        return Err("This picture is over 64 MB, which is too large for the library.".into());
    }
    let mut head = Vec::new();
    file.take(256 * 1024)
        .read_to_end(&mut head)
        .map_err(|_| ERROR)?;
    if is_heic(&head) {
        return Err(HEIC.into());
    }
    let ending = ending(&head).ok_or(ERROR)?;
    let named = kind(path);
    if named != ending && !(ending == "jpg" && named == "jpeg") {
        return Err(format!(
            "This file is named .{named}, but it is a {} picture. Rename it to end in .{ending}, then add it again.",
            ending.to_uppercase()
        ));
    }
    let turn = if ending == "jpg" { turned(&head) } else { 1 };
    Ok((
        match ending {
            "png" => "png_pipe",
            "jpg" => "jpeg_pipe",
            _ => "webp_pipe",
        },
        turn,
    ))
}

/// Check a picture for the library. Its size is the one people see, with a phone's turn taken in.
pub fn inspect(path: &Path) -> Result<MediaInfo> {
    let (reader, turn) = read(path)?;
    let mut cmd = tool("ffprobe")?;
    cmd.args(["-select_streams", "v:0", "-show_entries"]);
    cmd.args(["stream=width,height", "-of", "csv=p=0"]);
    cmd.args(["-protocol_whitelist", "file", "-f", reader, "-i"]);
    cmd.arg(path);
    let data = run(&mut cmd, &AtomicBool::new(false), 30, |_| Ok(()), ERROR)?;
    let edges: Vec<u32> = std::str::from_utf8(&data)
        .map_err(|_| ERROR)?
        .trim()
        .split(',')
        .filter_map(|n| n.parse().ok())
        .filter(|n| *n > 0)
        .collect();
    let [wide, tall] = edges[..] else {
        return Err(ERROR.into());
    };
    if u64::from(wide) * u64::from(tall) > MAX_PIXELS {
        return Err("This picture is too large for the library.".into());
    }
    let (width, height) = if turn > 4 { (tall, wide) } else { (wide, tall) };
    // Reading one frame also proves that the picture is whole enough to show.
    poster(path)?;
    Ok(MediaInfo {
        width,
        height,
        plays: true,
        shows: true,
        heard: true,
        ..Default::default()
    })
}

/// A small copy for the wall, the right way up.
pub fn poster(path: &Path) -> Result<Vec<u8>> {
    let (reader, turn) = read(path)?;
    let upright = match turn {
        2 => "hflip,",
        3 => "hflip,vflip,",
        4 => "vflip,",
        5 => "transpose=0,",
        6 => "transpose=1,",
        7 => "transpose=3,",
        8 => "transpose=2,",
        _ => "",
    };
    let mut cmd = tool("ffmpeg")?;
    // The turn is made here, so it is the same with every FFmpeg.
    cmd.args([
        "-noautorotate",
        "-protocol_whitelist",
        "file",
        "-f",
        reader,
        "-i",
    ]);
    cmd.arg(path);
    cmd.args([
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-map_metadata",
        "-1",
        "-vf",
    ]);
    cmd.arg(format!("{upright}scale=w='min(540,iw)':h='min(800,ih)':force_original_aspect_ratio=decrease,sidedata=mode=delete"));
    cmd.args(["-pix_fmt", "rgba", "-c:v", "png", "-f", "image2pipe", "-"]);
    let image = run(&mut cmd, &AtomicBool::new(false), 30, |_| Ok(()), ERROR)?;
    if ending(&image) != Some("png") {
        return Err(ERROR.into());
    }
    Ok(image)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// The colour in the top left and the size of a picture.
    fn corner(image: &[u8], dir: &Path) -> ([u8; 3], u32, u32) {
        let file = dir.join("poster.png");
        fs::write(&file, image).unwrap();
        let pixels = tool("ffmpeg")
            .unwrap()
            .arg("-i")
            .arg(&file)
            .args([
                "-vf",
                "crop=8:8:4:4,scale=1:1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()
            .unwrap()
            .stdout;
        fs::remove_file(file).unwrap();
        let edge = |at: usize| u32::from_be_bytes(image[at..at + 4].try_into().unwrap());
        ([pixels[0], pixels[1], pixels[2]], edge(16), edge(20))
    }

    #[test]
    fn pictures_are_read_the_right_way_up_and_others_say_why() {
        let dir = env::temp_dir().join(format!("ms-photo-{:x}", RandomState::new().hash_one("p")));
        fs::create_dir(&dir).unwrap();
        // Red in the top left, green right of it, blue under both.
        let draw = "color=blue:s=1200x600,drawbox=w=600:h=300:color=red:t=fill,drawbox=x=600:w=600:h=300:color=lime:t=fill";
        for name in ["a.png", "b.jpg", "c.webp"] {
            let file = dir.join(name);
            let made = tool("ffmpeg")
                .unwrap()
                .args(["-f", "lavfi", "-i", draw, "-frames:v", "1"])
                .arg(&file)
                .status()
                .unwrap();
            assert!(made.success(), "{name}");
            let info = inspect(&file).unwrap();
            assert_eq!(
                (info.width, info.height, info.duration_ms),
                (1200, 600, 0),
                "{name}"
            );
            let (colour, wide, tall) = corner(&poster(&file).unwrap(), &dir);
            assert!(colour[0] > 200 && colour[2] < 60, "{name}: {colour:?}");
            assert_eq!((wide, tall), (540, 270));
        }
        // The same JPEG with each turn a phone can write, in both byte orders.
        let plain = fs::read(dir.join("b.jpg")).unwrap();
        let (red, green, blue) = (0, 1, 2);
        for (turn, first, size) in [
            (1u8, red, (1200, 600)),
            (2, green, (1200, 600)),
            (3, blue, (1200, 600)),
            (4, blue, (1200, 600)),
            (5, red, (600, 1200)),
            (6, blue, (600, 1200)),
            (7, blue, (600, 1200)),
            (8, green, (600, 1200)),
        ] {
            for little in [true, false] {
                let mut exif = b"Exif\0\0".to_vec();
                if little {
                    exif.extend(b"II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0");
                    exif.extend([turn, 0, 0, 0, 0, 0, 0, 0]);
                } else {
                    exif.extend(b"MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01");
                    exif.extend([0, turn, 0, 0, 0, 0, 0, 0]);
                }
                let mut bytes = vec![0xff, 0xd8, 0xff, 0xe1];
                bytes.extend(((exif.len() + 2) as u16).to_be_bytes());
                bytes.extend(exif);
                bytes.extend(&plain[2..]);
                let file = dir.join("turned.jpeg");
                fs::write(&file, bytes).unwrap();
                let info = inspect(&file).unwrap();
                assert_eq!((info.width, info.height), size, "turn {turn}");
                let (colour, wide, tall) = corner(&poster(&file).unwrap(), &dir);
                assert_eq!(wide > tall, size.0 > size.1, "turn {turn}");
                let most = (0..3).max_by_key(|n| colour[*n]).unwrap();
                assert_eq!(most, first, "turn {turn}: {colour:?}");
            }
        }
        fs::copy(dir.join("a.png"), dir.join("named.jpg")).unwrap();
        assert!(
            inspect(&dir.join("named.jpg"))
                .unwrap_err()
                .contains("end in .png")
        );
        fs::write(dir.join("phone.jpg"), b"\0\0\0\x18ftypheic\0\0\0\0mif1heic").unwrap();
        assert_eq!(inspect(&dir.join("phone.jpg")).unwrap_err(), HEIC);
        // A PNG that claims to be enormous is refused by its own header, before it is opened.
        let mut huge = fs::read(dir.join("a.png")).unwrap();
        huge[16..20].copy_from_slice(&60000u32.to_be_bytes());
        huge[20..24].copy_from_slice(&60000u32.to_be_bytes());
        for (name, bytes) in [
            ("huge.png", &huge[..]),
            ("cut.jpg", &plain[..300]),
            ("words.png", b"not a picture"),
            ("empty.jpg", b""),
            ("exif.jpg", b"\xff\xd8\xff\xe1\xff\xffExif\0\0II"),
        ] {
            fs::write(dir.join(name), bytes).unwrap();
            assert!(inspect(&dir.join(name)).is_err(), "{name}");
        }
        fs::remove_dir_all(dir).unwrap();
    }
}

//! One Chrome request per invocation. The legacy preview sends a public
//! permalink. The connected build sends a saved MP4 to the native trimmer.
//! No page can supply a path via WebView IPC. No network fetch or auto-save.
use crate::engine::online;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::process::{Command, Stdio};

const ORIGIN: &str = "chrome-extension://gdheemiodmabimgedlhealelcdlhdhih/";
const SAVED_ORIGIN: &str = "chrome-extension://cckmicfaeckjfppmcmfknhjkkcblnpjl/";
const REVIEW: &str = "--review-selection";
// A file name can be long, and Chrome can name many files to copy at once.
const MAX: usize = 64 * 1024;

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    version: u8,
    link: String,
    start: u64,
    end: u64,
}

/// Only this native request can carry a path from Chrome. Forward it to
/// the existing process over the same-user, same-executable pipe if needed.
#[derive(Serialize, Deserialize, Debug)]
#[serde(untagged)]
pub enum Request {
    Link(Selection),
    Saved(SavedClip),
}

/// The WebView only learns that a saved file is waiting and what it is called, never its location.
#[derive(Serialize)]
#[serde(untagged)]
pub enum Review {
    Link(Selection),
    Saved {
        version: u8,
        /// For the person to read. Nothing is ever opened by it.
        name: String,
        /// This very file is the one Chrome opened here last.
        same: bool,
    },
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct SavedClip {
    version: u8,
    path: String,
    size: u64,
    sha256: String,
    /// A random name Chrome gives one handoff, so it can ask later what came of it.
    /// Chrome leaves it out for a Desktop that doesn't say it can be asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ticket: Option<String>,
    /// The name of the site it was cut from, for the library’s lists. Never its address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    site: Option<String>,
}

/// Chrome asking what came of a handoff. It names no file, and it opens nothing.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    version: u8,
    ticket: String,
}

fn lower_hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/// The ticket in a question about an earlier handoff, or nothing for any other message.
pub fn asked(buf: &[u8]) -> Option<String> {
    let ask: Ask = serde_json::from_slice(buf).ok()?;
    (ask.version == 2 && lower_hex(&ask.ticket, 32)).then_some(ask.ticket)
}

/// Chrome asking for files it saved to be put on the clipboard, so they can be pasted into a chat or a folder.
/// Nothing is opened, moved or added to the shelf.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Copy {
    version: u8,
    copy: Vec<Named>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Named {
    path: String,
    size: u64,
}

const COPIES: usize = 100;

/// The files in a request to copy, or nothing for any other message.
pub fn copies(buf: &[u8]) -> Option<Copy> {
    let ask: Copy = serde_json::from_slice(buf).ok()?;
    (ask.version == 2
        && (1..=COPIES).contains(&ask.copy.len())
        && ask.copy.iter().all(|f| f.size > 0 && media(&f.path)))
    .then_some(ask)
}

impl Copy {
    /// Each file has to be there still, with the size Chrome saved. One that isn't stops them all, so nobody
    /// pastes fewer than they chose.
    fn run(
        &self,
        put: impl FnOnce(&[&std::path::Path]) -> Result<(), String>,
    ) -> serde_json::Value {
        let paths: Vec<_> = self
            .copy
            .iter()
            .map(|f| std::path::Path::new(&f.path))
            .collect();
        let there = self
            .copy
            .iter()
            .all(|f| std::fs::metadata(&f.path).is_ok_and(|m| m.is_file() && m.len() == f.size));
        if !there {
            return serde_json::json!({"ok":false,"reason":"file"});
        }
        match put(&paths) {
            Ok(()) => serde_json::json!({"ok":true,"protocol":2}),
            Err(_) => serde_json::json!({"ok":false,"reason":"clipboard"}),
        }
    }
}

/// Chrome telling the library about files it has just saved. Nothing opens and no window comes forward.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Keep {
    version: u8,
    keep: Vec<Kept>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Kept {
    path: String,
    size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    site: Option<String>,
}

/// The files in a message for the library, or nothing for any other message.
pub fn keeps(buf: &[u8]) -> Option<Keep> {
    let ask: Keep = serde_json::from_slice(buf).ok()?;
    // How many is bounded by how long a message may be.
    (ask.version == 2 && !ask.keep.is_empty()).then_some(ask)
}

impl Keep {
    /// One file that can’t join, as a ZIP, doesn’t keep the others out. `add` says whether the library took it.
    fn run(
        &self,
        mut add: impl FnMut(&std::path::Path, u64, Option<&'static str>) -> Result<bool, String>,
    ) -> serde_json::Value {
        let added = self
            .keep
            .iter()
            .filter(|f| f.size > 0 && media(&f.path) && !ends(&f.path, ".zip"))
            .filter(|f| {
                let site = f.site.as_deref().and_then(crate::library::site_named);
                add(std::path::Path::new(&f.path), f.size, site).unwrap_or(false)
            })
            .count();
        serde_json::json!({"ok":true,"protocol":2,"added":added})
    }
}

/// What Chrome saves, by a plain local name.
fn media(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    ["mp4", "gif", "png", "jpg", "jpeg", "webp", "zip"]
        .iter()
        .any(|end| lower.ends_with(&format!(".{end}")))
        && local(name)
}

fn ends(name: &str, end: &str) -> bool {
    name.to_ascii_lowercase().ends_with(end)
}

fn local_mp4(name: &str) -> bool {
    ends(name, ".mp4") && local(name)
}

fn local(name: &str) -> bool {
    // No UNC/device prefixes, alternate streams or Win32 name normalization.
    if name.as_bytes().get(1..3) != Some(b":\\") || !name.as_bytes()[0].is_ascii_alphabetic() {
        return false;
    }
    name[3..].split('\\').all(|part| {
        let stem = part
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        let device = stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"));
        !part.is_empty()
            && !part.ends_with([' ', '.'])
            && !part.contains([':', '/', '*', '?', '|', '"', '<', '>'])
            && !part.chars().any(char::is_control)
            && !matches!(
                stem.as_str(),
                "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
            )
            && !device.is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
    })
}

#[cfg(windows)]
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

impl SavedClip {
    fn valid(&self) -> bool {
        self.version == 2
            && (1..=8 * 1024 * 1024 * 1024).contains(&self.size)
            && lower_hex(&self.sha256, 64)
            && self.ticket.as_ref().is_none_or(|t| lower_hex(t, 32))
            && self.site.as_ref().is_none_or(|s| s.len() <= 32)
            && local_mp4(&self.path)
    }

    pub fn ticket(&self) -> Option<&str> {
        self.ticket.as_deref()
    }

    /// The site it came from, if it’s one this copy knows.
    pub fn site(&self) -> Option<&'static str> {
        crate::library::site_named(self.site.as_deref()?)
    }

    /// The file name without its folder, short enough to show. Marks that turn text around are left out, so a name
    /// can't pass for another one, and a long name keeps its ending.
    pub fn name(&self) -> String {
        let name: Vec<char> = self
            .path
            .rsplit('\\')
            .next()
            .unwrap_or_default()
            .chars()
            .filter(|c| {
                !c.is_control()
                    && !matches!(c, '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
            })
            .collect();
        if name.len() <= 100 {
            return name.into_iter().collect();
        }
        let (start, end) = (&name[..70], &name[name.len() - 28..]);
        start.iter().chain(&['…']).chain(end).collect()
    }

    /// The same bytes in the same place, whichever handoff they came with.
    pub fn same_file(&self, other: &Self) -> bool {
        (&self.path, self.size, &self.sha256) == (&other.path, other.size, &other.sha256)
    }

    #[cfg(windows)]
    pub fn open(
        self,
        stop: &std::sync::atomic::AtomicBool,
    ) -> Result<(std::path::PathBuf, Vec<std::fs::File>), String> {
        use sha2::{Digest, Sha256};
        use std::sync::atomic::Ordering;
        const CHANGED: &str = "The MP4 changed or moved. Check the file in Chrome Downloads.";
        let path = std::path::PathBuf::from(self.path);
        let mut pins = crate::clipboard::pin_local(&path).map_err(|_| CHANGED)?;
        let file = pins.last_mut().ok_or(CHANGED)?;
        if file.metadata().map_err(|_| CHANGED)?.len() != self.size {
            return Err(CHANGED.into());
        }
        // Verify the complete file, including the audio track, using the
        // same handle that prevents replacement throughout editing.
        let mut digest = Sha256::new();
        let mut block = vec![0; 256 * 1024];
        loop {
            if stop.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            let n = file.read(&mut block).map_err(|_| CHANGED)?;
            if n == 0 {
                break;
            }
            digest.update(&block[..n]);
        }
        if hex(&digest.finalize()) != self.sha256 {
            return Err(CHANGED.into());
        }
        Ok((path, pins))
    }

    #[cfg(not(windows))]
    pub fn open(
        self,
        _: &std::sync::atomic::AtomicBool,
    ) -> Result<(std::path::PathBuf, Vec<std::fs::File>), String> {
        Err("Open in Desktop requires Windows.".into())
    }
}

fn frame(mut pipe: impl Read) -> Option<Vec<u8>> {
    let mut len = [0; 4];
    pipe.read_exact(&mut len).ok()?;
    let size = u32::from_le_bytes(len) as usize;
    if !(1..=MAX).contains(&size) {
        return None;
    }
    let mut buf = vec![0; size];
    pipe.read_exact(&mut buf).ok()?;
    Some(buf)
}
fn read(pipe: impl Read) -> Option<Request> {
    validate(&frame(pipe)?)
}
pub(crate) fn validate(buf: &[u8]) -> Option<Request> {
    let mut req: Request = serde_json::from_slice(buf).ok()?;
    match &mut req {
        Request::Link(data) if data.version == 1 => {
            online::range(data.start, data.end).ok()?;
            data.link = online::parse(&data.link).ok()?.url;
        }
        Request::Saved(data) if data.valid() => {}
        _ => return None,
    }
    Some(req)
}

fn write(mut pipe: impl Write, data: &[u8]) -> std::io::Result<()> {
    pipe.write_all(&(data.len() as u32).to_le_bytes())?;
    pipe.write_all(data)?;
    pipe.flush()
}

// Chrome owns its host process. Give the editor an independent lifetime.
// The payload never enters a command line, disk file or a network listener.
fn launch(data: Request) -> Answer {
    start(data).unwrap_or(Answer::No)
}

fn start(data: Request) -> Option<Answer> {
    let wait = if matches!(data, Request::Saved(_)) {
        30
    } else {
        12
    };
    let bytes = serde_json::to_vec(&data).ok()?;
    let mut child = Command::new(std::env::current_exe().ok()?)
        .arg(REVIEW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    write(child.stdin.take()?, &bytes).ok()?;
    let mut out = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut ack = [0u8; 1];
        let _ = tx.send(out.read_exact(&mut ack).ok().map(|()| Answer::from(ack[0])));
    });
    rx.recv_timeout(std::time::Duration::from_secs(wait)).ok()?
}

/// What the window did with a clip or a link from Chrome. It crosses both pipes as one byte.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Answer {
    No = 0,
    Opened = 1,
    /// An edit is open. The clip waits while the person chooses.
    Waiting = 2,
    /// A save, a download or a file picker is running.
    Busy = 3,
    /// The person kept what was open. The clip was not opened.
    Kept = 4,
}

impl From<u8> for Answer {
    fn from(byte: u8) -> Self {
        match byte {
            1 => Self::Opened,
            2 => Self::Waiting,
            3 => Self::Busy,
            4 => Self::Kept,
            _ => Self::No,
        }
    }
}

pub fn acknowledge(answer: Answer) {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(REVIEW)) {
        let _ = std::io::stdout().write_all(&[answer as u8]);
        let _ = std::io::stdout().flush();
    }
}

fn respond(origin: &str, buf: &[u8], accept: impl FnOnce(Request) -> Answer) -> serde_json::Value {
    use serde_json::json;
    let refusal = json!({"ok":false, "reason":"desktop"});
    let Ok(msg) = serde_json::from_slice::<serde_json::Value>(buf) else {
        return refusal;
    };
    let protocol = match origin {
        ORIGIN => 1,
        SAVED_ORIGIN => 2,
        _ => return json!({"ok":false, "reason":"extension"}),
    };
    if msg["version"] != protocol {
        return json!({"ok":false,"reason":"version"});
    }
    if msg == json!({"version":protocol,"ping":true}) {
        let mut pong = json!({"ok":true,"version":env!("CARGO_PKG_VERSION"),"protocol":protocol});
        if protocol == 2 {
            // This Desktop can be asked what came of a clip. Older ones refuse a ticket.
            pong["asks"] = json!(true);
            // And it can put saved files on the clipboard.
            pong["copies"] = json!(true);
            // And it takes the name of the site a clip came from. Older ones refuse it.
            pong["sites"] = json!(true);
            // And its library takes what Chrome saves, without opening anything.
            pong["keeps"] = json!(true);
        }
        return pong;
    }
    match validate(buf).map(accept) {
        Some(Answer::Opened) => json!({"ok":true,"protocol":protocol}),
        Some(Answer::Waiting) => json!({"ok":false,"reason":"waiting"}),
        Some(Answer::Busy) => json!({"ok":false,"reason":"busy"}),
        _ => refusal,
    }
}

/// What Chrome hears when it asks about a handoff.
fn outcome(answer: Answer) -> serde_json::Value {
    let state = match answer {
        Answer::Opened => "opened",
        Answer::Waiting => "waiting",
        Answer::Kept => "kept",
        Answer::Busy => "opening",
        Answer::No => "gone",
    };
    serde_json::json!({"ok":true,"protocol":2,"state":state})
}

pub fn startup() -> Option<Request> {
    let arg = std::env::args_os().nth(1)?;
    if arg == REVIEW {
        return Some(read(std::io::stdin()).unwrap_or_else(|| std::process::exit(1)));
    }
    if arg.to_string_lossy().starts_with("chrome-extension://") {
        let origin = arg.to_string_lossy();
        let reply = if matches!(origin.as_ref(), ORIGIN | SAVED_ORIGIN) {
            let message = frame(std::io::stdin()).unwrap_or_default();
            let copy = copies(&message).filter(|_| origin == SAVED_ORIGIN);
            let keep = keeps(&message).filter(|_| origin == SAVED_ORIGIN);
            match asked(&message).filter(|_| origin == SAVED_ORIGIN) {
                // Done right here: Desktop's window has no part in it and doesn't have to be open.
                _ if copy.is_some() => copy.unwrap().run(crate::clipboard::copy_files),
                _ if keep.is_some() => {
                    let done = keep.unwrap().run(crate::shelf::keep_saved);
                    #[cfg(windows)]
                    if done["added"] != 0 {
                        crate::instance::library_changed();
                    }
                    done
                }
                #[cfg(windows)]
                Some(_) => outcome(crate::instance::ask(&message)),
                #[cfg(not(windows))]
                Some(_) => outcome(Answer::No),
                None => respond(&origin, &message, launch),
            }
        } else {
            serde_json::json!({"ok":false,"reason":"extension"})
        };
        let _ = write(std::io::stdout(), reply.to_string().as_bytes());
        std::process::exit(0);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ping_never_launches_and_replies_require_acceptance() {
        let ping = respond(ORIGIN, br#"{"version":1,"ping":true}"#, |_| panic!());
        assert_eq!(ping["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(
            respond(ORIGIN, br#"{"version":2}"#, |_| panic!())["reason"],
            "version"
        );
        let msg =
            br#"{"version":1,"link":"https://www.twitch.tv/videos/123","start":1000,"end":4000}"#;
        assert_eq!(respond(ORIGIN, msg, |_| Answer::No)["reason"], "desktop");
        assert_eq!(respond(ORIGIN, msg, |_| Answer::Opened)["ok"], true);
        assert_eq!(
            respond(
                ORIGIN,
                br#"{"version":1,"ping":true,"extra":true}"#,
                |_| panic!()
            )["ok"],
            false
        );
    }

    fn clip_json() -> serde_json::Value {
        serde_json::json!({
            "version": 2, "path": r"C:\Downloads\Film 2 — demo.mp4", "size": 42, "sha256": "ca".repeat(32)
        })
    }

    #[test]
    fn file_and_link_origins_are_disjoint_and_ping_never_launches() {
        let ping = br#"{"version":2,"ping":true}"#;
        assert_eq!(respond(SAVED_ORIGIN, ping, |_| panic!())["protocol"], 2);
        let clip = serde_json::to_vec(&clip_json()).unwrap();
        for origin in [ORIGIN, "chrome-extension://unrelated/"] {
            for bytes in [ping.as_slice(), &clip] {
                assert_eq!(respond(origin, bytes, |_| panic!())["ok"], false);
            }
        }
        let url =
            br#"{"version":1,"link":"https://www.twitch.tv/videos/123","start":1000,"end":4000}"#;
        assert_eq!(respond(SAVED_ORIGIN, url, |_| panic!())["ok"], false);
        assert_eq!(respond(SAVED_ORIGIN, &clip, |_| Answer::No)["ok"], false);
        assert_eq!(
            respond(SAVED_ORIGIN, &clip, |req| {
                assert!(matches!(req, Request::Saved(_)));
                Answer::Opened
            })["protocol"],
            2
        );
    }

    #[test]
    fn chrome_hears_why_a_clip_did_not_open() {
        let clip = serde_json::to_vec(&clip_json()).unwrap();
        for (answer, reason) in [
            (Answer::No, "desktop"),
            (Answer::Waiting, "waiting"),
            (Answer::Busy, "busy"),
        ] {
            assert_eq!(Answer::from(answer as u8), answer);
            let reply = respond(SAVED_ORIGIN, &clip, |_| answer);
            assert_eq!(reply, serde_json::json!({"ok":false,"reason":reason}));
        }
        assert_eq!(Answer::from(1), Answer::Opened);
        assert_eq!(Answer::from(9), Answer::No);
    }

    #[test]
    fn a_held_clip_stays_until_the_person_answers() {
        let mut app = crate::Session::default();
        let request = || validate(&serde_json::to_vec(&clip_json()).unwrap()).unwrap();
        let ask = |app: &mut crate::Session, id, why| {
            let (tx, rx) = std::sync::mpsc::channel();
            app.response = Some((id, tx));
            app.review(id, request());
            app.answered(id, false, why);
            rx.try_recv().unwrap()
        };
        assert_eq!(ask(&mut app, 1, Some("waiting")), Answer::Waiting);
        // An answer about another clip changes nothing. Keeping the edit drops this one.
        app.answered(7, false, None);
        assert!(app.waiting_clip.is_some());
        app.answered(1, false, None);
        assert!(app.waiting_clip.is_none() && app.held.is_none());
        // The latest clip is the one that waits.
        ask(&mut app, 2, Some("waiting"));
        ask(&mut app, 3, Some("waiting"));
        app.answered(2, false, None);
        assert_eq!(app.held, Some(3));
        assert!(app.take_clip(2).is_err());
        assert!(app.take_clip(3).is_ok());
        assert_eq!(ask(&mut app, 4, Some("busy")), Answer::Busy);
        assert_eq!(ask(&mut app, 5, Some("anything else")), Answer::No);
    }

    #[test]
    fn chrome_can_have_saved_files_copied() {
        let ping = respond(SAVED_ORIGIN, br#"{"version":2,"ping":true}"#, |_| panic!());
        assert_eq!(ping["copies"], true);
        let dir = std::env::temp_dir().join(format!("ms-copy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, bytes: &[u8]| {
            let path = dir.join(name);
            std::fs::write(&path, bytes).unwrap();
            path.to_str().unwrap().to_owned()
        };
        let (a, b) = (
            file("Lift-off 流星.mp4", b"clip"),
            file("two looks.zip", b"zip!!"),
        );
        let ask = |files: serde_json::Value| {
            let ask = serde_json::json!({"version":2,"copy":files});
            copies(&serde_json::to_vec(&ask).unwrap())
        };
        let both = ask(serde_json::json!([{"path":a,"size":4},{"path":b,"size":5}])).unwrap();
        // Both, in the order they were chosen.
        let done = both.run(|paths| {
            assert_eq!(paths, [std::path::Path::new(&a), std::path::Path::new(&b)]);
            Ok(())
        });
        assert_eq!(done, serde_json::json!({"ok":true,"protocol":2}));
        assert_eq!(both.run(|_| Err("busy".into()))["reason"], "clipboard");
        // One that changed, or left, stops them all.
        std::fs::write(&b, b"changed since").unwrap();
        assert_eq!(both.run(|_| panic!())["reason"], "file");
        std::fs::remove_file(&b).unwrap();
        assert_eq!(both.run(|_| panic!())["reason"], "file");
        std::fs::remove_dir_all(&dir).unwrap();
        // Only media Chrome saved, by a plain local name, and only so many.
        for bad in [
            serde_json::json!([]),
            serde_json::json!([{"path":r"C:\a.exe","size":1}]),
            serde_json::json!([{"path":r"\\server\share\a.mp4","size":1}]),
            serde_json::json!([{"path":r"C:\a.gif:x.mp4","size":1}]),
            serde_json::json!([{"path":r"C:\..\a.png","size":1}]),
            serde_json::json!([{"path":r"C:\a.png","size":0}]),
            serde_json::json!([{"path":r"C:\a.png","size":1,"open":true}]),
            serde_json::json!(vec![serde_json::json!({"path":r"C:\a.png","size":1}); 101]),
        ] {
            assert!(ask(bad.clone()).is_none(), "{bad}");
        }
        // It is no request to open anything, and no other message is one to copy.
        let wire = serde_json::json!({"version":2,"copy":[{"path":r"C:\a.mp4","size":1}]});
        assert!(validate(&serde_json::to_vec(&wire).unwrap()).is_none());
        assert!(copies(&serde_json::to_vec(&clip_json()).unwrap()).is_none());
    }

    #[test]
    fn chrome_can_tell_the_library_what_it_saved() {
        let ping = respond(SAVED_ORIGIN, br#"{"version":2,"ping":true}"#, |_| panic!());
        assert_eq!(ping["keeps"], true);
        let ask = |files: serde_json::Value| {
            keeps(&serde_json::to_vec(&serde_json::json!({"version":2,"keep":files})).unwrap())
        };
        let wire = serde_json::json!([
            {"path":r"C:\Downloads\a.mp4","size":4,"site":"x.com"},
            {"path":r"C:\Downloads\b.JPG","size":5,"site":"example.test"},
            {"path":r"C:\Downloads\c.png","size":6},
            // None of these is ever looked at.
            {"path":r"C:\a.zip","size":1},
            {"path":r"C:\a.exe","size":1},
            {"path":r"\\server\share\a.mp4","size":1},
            {"path":r"C:\..\a.png","size":1},
            {"path":r"C:\a.png","size":0}]);
        let mut seen = Vec::new();
        let done = ask(wire.clone()).unwrap().run(|path, size, site| {
            seen.push((path.to_str().unwrap().to_owned(), size, site));
            // One is there already and one can't be read. The third still joins.
            match size {
                4 => Ok(false),
                5 => Err("unreadable".into()),
                _ => Ok(true),
            }
        });
        assert_eq!(done, serde_json::json!({"ok":true,"protocol":2,"added":1}));
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[1], (r"C:\Downloads\b.JPG".to_owned(), 5, None));
        for bad in [
            serde_json::json!([]),
            serde_json::json!([{"path":r"C:\a.png","size":1,"open":true}]),
        ] {
            assert!(ask(bad.clone()).is_none(), "{bad}");
        }
        // Many saves of one moment go together.
        let many = vec![serde_json::json!({"path":r"C:\a.png","size":1}); 250];
        let done = ask(many.into()).unwrap().run(|_, _, _| Ok(true));
        assert_eq!(done["added"], 250);
        // It opens nothing and copies nothing, and the other extension can't send it.
        let wire = serde_json::to_vec(&serde_json::json!({"version":2,"keep":wire})).unwrap();
        assert!(validate(&wire).is_none() && copies(&wire).is_none());
        assert_eq!(respond(SAVED_ORIGIN, &wire, |_| panic!())["ok"], false);
        assert!(keeps(&serde_json::to_vec(&clip_json()).unwrap()).is_none());
    }

    fn ticketed(ticket: &str) -> Request {
        let mut clip = clip_json();
        clip["ticket"] = serde_json::json!(ticket);
        validate(&serde_json::to_vec(&clip).unwrap()).unwrap()
    }

    #[test]
    fn chrome_can_ask_what_came_of_a_clip() {
        let ping = respond(SAVED_ORIGIN, br#"{"version":2,"ping":true}"#, |_| panic!());
        assert_eq!(ping["asks"], true);
        let ticket = "0a".repeat(16);
        let ask = serde_json::json!({"version":2,"ticket":ticket});
        assert_eq!(
            asked(&serde_json::to_vec(&ask).unwrap()),
            Some(ticket.clone())
        );
        // A question is never a request to open, and carries nothing but the ticket.
        assert!(validate(&serde_json::to_vec(&ask).unwrap()).is_none());
        for bad in [
            serde_json::json!({"version":1,"ticket":ticket}),
            serde_json::json!({"version":2,"ticket":"0A".repeat(16)}),
            serde_json::json!({"version":2,"ticket":"0a"}),
            serde_json::json!({"version":2,"ticket":ticket,"path":r"C:\a.mp4"}),
            serde_json::json!({"version":2}),
        ] {
            assert!(asked(&serde_json::to_vec(&bad).unwrap()).is_none());
        }
        for (answer, state) in [
            (Answer::Opened, "opened"),
            (Answer::Waiting, "waiting"),
            (Answer::Kept, "kept"),
            (Answer::Busy, "opening"),
            (Answer::No, "gone"),
        ] {
            assert_eq!(Answer::from(answer as u8), answer);
            assert_eq!(outcome(answer)["state"], state);
        }
        // So is the site, and only a name this copy knows is ever used.
        assert_eq!(ping["sites"], true);
        for (name, site) in [
            ("Twitch", Some("Twitch")),
            ("twitch.tv", Some("Twitch")),
            ("https://x.test/me", None),
        ] {
            let mut clip = serde_json::to_value(ticketed(&ticket)).unwrap();
            clip["site"] = serde_json::json!(name);
            let sent = validate(&serde_json::to_vec(&clip).unwrap()).unwrap();
            let Request::Saved(sent) = sent else { panic!() };
            assert_eq!(sent.site(), site);
        }
        let mut long = serde_json::to_value(ticketed(&ticket)).unwrap();
        long["site"] = serde_json::json!("x".repeat(33));
        assert!(validate(&serde_json::to_vec(&long).unwrap()).is_none());
        // A ticket is optional on a clip, and strict.
        let mut clip = clip_json();
        clip["ticket"] = serde_json::json!("not a ticket");
        assert!(validate(&serde_json::to_vec(&clip).unwrap()).is_none());
        let wire = serde_json::to_vec(&ticketed(&ticket)).unwrap();
        assert!(validate(&wire).is_some());
    }

    #[test]
    fn a_ticket_follows_the_clip_to_its_end() {
        let mut app = crate::Session::default();
        let [a, b, c, d] = ["a", "b", "c", "d"].map(|x| x.repeat(32));
        let hold = |app: &mut crate::Session, id, ticket: &str| {
            let (tx, _rx) = std::sync::mpsc::channel();
            app.response = Some((id, tx));
            app.review(id, ticketed(ticket));
            assert_eq!(app.fate(ticket), Answer::Busy, "not decided yet");
            app.answered(id, false, Some("waiting"));
            assert_eq!(app.fate(ticket), Answer::Waiting);
        };
        assert_eq!(app.fate(&a), Answer::No, "never heard of it");
        hold(&mut app, 1, &a);
        // Keeping the edit is remembered. So is opening, once the file really opened.
        app.answered(1, false, None);
        assert_eq!(app.fate(&a), Answer::Kept);
        hold(&mut app, 2, &b);
        assert!(app.take_clip(2).is_ok());
        assert_eq!(app.fate(&b), Answer::Waiting, "asked for, not open yet");
        app.settle(2, Answer::Opened);
        assert_eq!(app.fate(&b), Answer::Opened);
        // Nothing later turns an opened clip into one to send again.
        app.settle(2, Answer::No);
        app.answered(2, false, None);
        assert_eq!(app.fate(&b), Answer::Opened);
        // A newer clip takes the place of the one that waited.
        hold(&mut app, 3, &c);
        hold(&mut app, 4, &d);
        assert_eq!(app.fate(&c), Answer::No);
        // The window closes while it asks.
        app.unanswered();
        assert_eq!(app.fate(&d), Answer::No);
        assert_eq!(app.fate(&b), Answer::Opened);
        // The same clip sent again starts over.
        hold(&mut app, 5, &a);
        // One that starts Desktop is known before the window can look at it.
        let mut cold = crate::Session {
            pending: Some(ticketed(&a)),
            ..Default::default()
        };
        assert_eq!(cold.fate(&a), Answer::Busy);
        let request = cold.pending.take().unwrap();
        cold.review(0, request);
        assert_eq!(cold.fate(&a), Answer::Busy);
        cold.settle(0, Answer::Opened);
        assert_eq!(cold.fate(&a), Answer::Opened);
        // The list stays short.
        for id in 10..200 {
            cold.review(id, ticketed(&format!("{id:032x}")));
        }
        assert!(cold.fates.len() <= 64);
    }

    #[test]
    fn saved_file_request_is_strict_and_path_is_not_webview_ipc() {
        let mut app = crate::Session::default();
        let clip = serde_json::to_vec(&clip_json()).unwrap();
        let request = validate(&clip).unwrap();
        let wire = serde_json::to_vec(&request).unwrap();
        let message = app.review(43, validate(&wire).unwrap());
        assert_eq!(
            serde_json::to_value(&message).unwrap(),
            serde_json::json!({"version":2,"name":"Film 2 — demo.mp4","same":false})
        );
        assert!(app.take_clip(42).is_err());
        assert_eq!(app.take_clip(43).unwrap().size, 42);
        assert!(app.take_clip(43).is_err());
        for (field, bad) in [
            ("version", serde_json::json!(1)),
            ("size", serde_json::json!(0)),
            ("size", serde_json::json!(-1)),
            ("size", serde_json::json!(8 * 1024 * 1024 * 1024u64 + 1)),
            ("sha256", serde_json::json!("A".repeat(64))),
            ("sha256", serde_json::json!("g".repeat(64))),
            ("sha256", serde_json::json!("a".repeat(63))),
            ("save", serde_json::json!(true)),
            ("link", serde_json::json!("https://example.org")),
        ] {
            let mut msg = clip_json();
            msg[field] = bad;
            assert!(validate(&serde_json::to_vec(&msg).unwrap()).is_none());
        }
    }

    #[test]
    fn the_name_shown_is_short_plain_and_never_a_path() {
        let named = |file: &str| {
            let mut clip = clip_json();
            clip["path"] = serde_json::json!(format!(r"C:\Users\someone\Downloads\{file}"));
            match validate(&serde_json::to_vec(&clip).unwrap()) {
                Some(Request::Saved(clip)) => clip.name(),
                _ => panic!("{file:?}"),
            }
        };
        assert_eq!(named("Café (1).mp4"), "Café (1).mp4");
        // A name can't turn itself around to look like another kind of file.
        assert_eq!(named("a\u{202e}4pm.x\u{2066}\u{200b}.mp4"), "a4pm.x.mp4");
        let long = named(&format!("{} (1).mp4", "é".repeat(200)));
        assert_eq!(long.chars().count(), 99);
        assert!(long.contains('…') && long.ends_with("é (1).mp4"));
        // Markup stays text. Windows doesn't allow < and > in a name, and the window shows it as text anyway.
        assert_eq!(named("&lt;b&gt;.mp4"), "&lt;b&gt;.mp4");
    }

    #[test]
    fn the_clip_that_is_already_open_is_known_again() {
        let mut app = crate::Session::default();
        let clip = |ticket: &str, change: &[(&str, serde_json::Value)]| {
            let mut clip = clip_json();
            clip["ticket"] = serde_json::json!(ticket.repeat(32));
            for (field, value) in change {
                clip[*field] = value.clone();
            }
            validate(&serde_json::to_vec(&clip).unwrap()).unwrap()
        };
        let same = |app: &mut crate::Session, id, request| match app.review(id, request) {
            Review::Saved { same, .. } => same,
            _ => panic!(),
        };
        assert!(!same(&mut app, 1, clip("a", &[])));
        app.from_chrome = Some(app.take_clip(1).unwrap());
        // Chrome gives each handoff a new ticket.
        assert!(same(&mut app, 2, clip("b", &[])));
        for change in [
            (
                "path",
                serde_json::json!(r"C:\Downloads\Film 2 — demo (1).mp4"),
            ),
            ("size", serde_json::json!(43)),
            ("sha256", serde_json::json!("cb".repeat(32))),
        ] {
            assert!(!same(&mut app, 3, clip("c", &[change])));
        }
        app.from_chrome = None;
        assert!(!same(&mut app, 4, clip("d", &[])));
    }

    #[test]
    fn a_question_that_has_gone_stops_reading_its_picture() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };
        let mut app = crate::Session::default();
        let clip = || validate(&serde_json::to_vec(&clip_json()).unwrap()).unwrap();
        let reading = |app: &mut crate::Session| {
            let stop = Arc::new(AtomicBool::new(false));
            app.picture = Some(stop.clone());
            stop
        };
        app.review(1, clip());
        let stop = reading(&mut app);
        app.review(2, clip());
        assert!(stop.load(Ordering::Acquire), "a newer clip came");
        let stop = reading(&mut app);
        app.held = Some(2);
        app.answered(2, false, None);
        assert!(stop.load(Ordering::Acquire), "the open clip was kept");
        app.review(3, clip());
        let stop = reading(&mut app);
        app.take_clip(3).unwrap();
        assert!(stop.load(Ordering::Acquire), "the new clip is opening");
    }

    #[test]
    fn rejects_unsafe_file_names_before_accessing_disk() {
        assert!(local_mp4(r"C:\Film é.mp4"));
        assert!(local_mp4(r"d:\Downloads\test (1).MP4"));
        for path in [
            "",
            "a.mp4",
            r"\\server\share\test.mp4",
            r"\\?\C:\test.mp4",
            r"\\.\C:\test.mp4",
            r"C:test.mp4",
            r"C:/file.mp4",
            r"C:\dir\.\file.mp4",
            r"C:\..\file.mp4",
            r"C:\dir \\file.mp4",
            r"C:\movie.mp4:other.mp4",
            r"C:\aux.mp4",
            r"C:\NUL .mp4",
            r"C:\foo\CoM1.mp4",
            r"C:\LPT².mp4",
            r"C:\*.mp4",
            r"C:\Downloads\a.mp4.exe",
            r"C:\test.mp4 ",
            "C:\\movie\0.mp4",
            r"C:\dir.\a.mp4",
        ] {
            assert!(!local_mp4(path), "{path}");
        }
    }

    #[test]
    #[cfg(windows)]
    fn native_verification_uses_whole_file_and_holds_the_file_and_parent() {
        use sha2::{Digest, Sha256};
        use std::{fs, sync::atomic::AtomicBool};
        let dir = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("saved-clip-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("test.mp4");
        let bytes = vec![0x15; 512 * 1024 + 1];
        fs::write(&file, &bytes).unwrap();
        let make = || SavedClip {
            path: file.to_str().unwrap().to_string(),
            version: 2,
            size: bytes.len() as u64,
            sha256: hex(&Sha256::digest(&bytes)),
            ticket: None,
            site: None,
        };
        let before = make();
        let cancel = AtomicBool::new(false);
        assert!(make().open(&AtomicBool::new(true)).is_err());
        let mut bad_size = make();
        bad_size.size -= 1;
        assert!(bad_size.open(&cancel).is_err());
        let (_, held) = make().open(&cancel).unwrap();
        // The question can still be reading its picture when the person opens the clip.
        assert!(make().open(&cancel).is_ok());
        assert!(fs::write(&file, b"replacement").is_err());
        assert!(fs::rename(&dir, dir.with_extension("other")).is_err());
        drop(held);
        let mut changed = bytes.clone();
        *changed.last_mut().unwrap() += 1;
        fs::write(&file, &changed).unwrap();
        assert!(before.open(&cancel).is_err());
        fs::write(&file, &bytes).unwrap();
        let hardlink = dir.join("copy.mp4");
        fs::hard_link(&file, &hardlink).unwrap();
        assert!(make().open(&cancel).is_err());
        fs::remove_file(hardlink).unwrap();
        fs::remove_file(&file).unwrap();
        assert!(make().open(&cancel).is_err());
        fs::remove_dir(dir).unwrap();
    }

    fn decode(body: &str) -> Option<Selection> {
        let mut frame = Vec::new();
        write(&mut frame, body.as_bytes()).unwrap();
        match read(frame.as_slice())? {
            Request::Link(link) => Some(link),
            _ => None,
        }
    }
    #[test]
    fn canonicalizes_and_preserves_milliseconds() {
        let v=decode(r#"{"version":1,"link":"https://youtu.be/aqz-KE-bpKQ?si=secret&t=95","start":2123,"end":7123}"#).unwrap();
        assert_eq!(v.link, "https://www.youtube.com/watch?v=aqz-KE-bpKQ");
        assert_eq!((v.start, v.end), (2123, 7123));
    }
    #[test]
    fn rejects_malformed_and_oversized_messages() {
        assert!(read([0xff; 4].as_slice()).is_none());
        assert!(read([5, 0, 0, 0, 3].as_slice()).is_none());
        let ok =
            r#"{"version":1,"link":"https://www.twitch.tv/videos/123","start":1000,"end":4000}"#;
        for s in [
            ok.replace("4000", "1000"),
            ok.replace("4000", "90000"),
            ok.replace("1000", "-2"),
            ok.replace("https:", "file:"),
            ok.replace("twitch.tv", "example.org"),
            ok.replace("1,", "2,"),
            ok.replace('}', r#","save":true}"#),
        ] {
            assert!(decode(&s).is_none());
        }
    }
}

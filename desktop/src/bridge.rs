//! Chrome native messaging, one request per invocation. The GUI receives only
//! a validated public permalink and millisecond range. No fetch or auto-save.
use crate::engine::online;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::process::{Command, Stdio};

const ORIGIN: &str = "chrome-extension://gdheemiodmabimgedlhealelcdlhdhih/";
const REVIEW: &str = "--review-selection";
const MAX: usize = 4096;

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    version: u8,
    link: String,
    start: u64,
    end: u64,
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
fn read(pipe: impl Read) -> Option<Selection> {
    validate(&frame(pipe)?)
}
pub(crate) fn validate(buf: &[u8]) -> Option<Selection> {
    let mut data: Selection = serde_json::from_slice(buf).ok()?;
    if data.version != 1 {
        return None;
    }
    online::range(data.start, data.end).ok()?;
    data.link = online::parse(&data.link).ok()?.url;
    Some(data)
}

fn write(mut pipe: impl Write, data: &[u8]) -> std::io::Result<()> {
    pipe.write_all(&(data.len() as u32).to_le_bytes())?;
    pipe.write_all(data)?;
    pipe.flush()
}

// Chrome owns its host process. Give the editor an independent lifetime.
// The payload never enters a command line, disk file or a network listener.
fn launch(data: Selection) -> Option<()> {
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
        let _ = tx.send(out.read_exact(&mut ack).is_ok() && ack[0] == 1);
    });
    rx.recv_timeout(std::time::Duration::from_secs(12))
        .ok()?
        .then_some(())
}

pub fn acknowledge(accepted: bool) {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(REVIEW)) {
        let _ = std::io::stdout().write_all(&[u8::from(accepted)]);
        let _ = std::io::stdout().flush();
    }
}

fn respond(buf: &[u8], accept: impl FnOnce(Selection) -> Option<()>) -> serde_json::Value {
    use serde_json::json;
    let refusal = json!({"ok":false, "reason":"desktop"});
    let Ok(msg) = serde_json::from_slice::<serde_json::Value>(buf) else {
        return refusal;
    };
    if msg["version"] != 1 {
        return json!({"ok":false,"reason":"version"});
    }
    if msg == json!({"version":1,"ping":true}) {
        return json!({"ok":true,"version":env!("CARGO_PKG_VERSION"),"protocol":1});
    }
    if validate(buf).and_then(accept).is_some() {
        json!({"ok":true,"protocol":1})
    } else {
        refusal
    }
}

pub fn startup() -> Option<Selection> {
    let arg = std::env::args_os().nth(1)?;
    if arg == REVIEW {
        return Some(read(std::io::stdin()).unwrap_or_else(|| std::process::exit(1)));
    }
    if arg.to_string_lossy().starts_with("chrome-extension://") {
        let reply = if arg == ORIGIN {
            respond(&frame(std::io::stdin()).unwrap_or_default(), launch)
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
        let ping = respond(br#"{"version":1,"ping":true}"#, |_| panic!());
        assert_eq!(ping["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(
            respond(br#"{"version":2}"#, |_| panic!())["reason"],
            "version"
        );
        let msg =
            br#"{"version":1,"link":"https://www.twitch.tv/videos/123","start":1000,"end":4000}"#;
        assert_eq!(respond(msg, |_| None)["reason"], "desktop");
        assert_eq!(respond(msg, |_| Some(()))["ok"], true);
        assert_eq!(
            respond(br#"{"version":1,"ping":true,"extra":true}"#, |_| panic!())["ok"],
            false
        );
    }

    fn decode(body: &str) -> Option<Selection> {
        let mut frame = Vec::new();
        write(&mut frame, body.as_bytes()).unwrap();
        read(frame.as_slice())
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

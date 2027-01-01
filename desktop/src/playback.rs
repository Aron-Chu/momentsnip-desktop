//! Play one library clip in the main window. The file stays pinned while it is
//! open and is served in small ranges. The webview only ever holds a random
//! token, so a page can't name a file, a folder or a second clip.
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::{Arc, Mutex},
};
use tauri::http::{Request, Response, StatusCode, header};

/// Enough for smooth playback without holding a long recording in memory.
const CHUNK: u64 = 1024 * 1024;

struct Playing {
    token: String,
    size: u64,
    /// Decided here from the checked kind of file, never by the page.
    media: &'static str,
    file: Arc<Mutex<File>>,
}

#[derive(Default)]
pub struct Player(Mutex<Option<Playing>>);

impl Player {
    pub fn start(&self, file: File, size: u64, media: &'static str) -> Result<String, String> {
        let token = crate::connector::nonce().map_err(|_| "This clip can’t play right now.")?;
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(Playing {
            token: token.clone(),
            size,
            media,
            file: Arc::new(Mutex::new(file)),
        });
        Ok(token)
    }

    /// Let go of one clip, unless something else started playing since.
    pub fn end(&self, token: &str) {
        let mut playing = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if playing.as_ref().is_some_and(|clip| clip.token == token) {
            playing.take();
        }
    }

    pub fn stop(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }

    /// Answer one media request. `label` is the webview that asked for it.
    pub fn serve(&self, label: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        let wanted = request.uri().path().trim_start_matches('/');
        let found = (label == "main" && request.method() == "GET")
            .then(|| {
                let current = self.0.lock().unwrap_or_else(|e| e.into_inner());
                current
                    .as_ref()
                    .filter(|clip| clip.token == wanted)
                    .map(|clip| (clip.file.clone(), clip.size, clip.media))
            })
            .flatten();
        let Some((file, size, media)) = found else {
            return empty(StatusCode::NOT_FOUND, None);
        };
        let range = request
            .headers()
            .get(header::RANGE)
            .and_then(|value| value.to_str().ok());
        let Some((from, to)) = span(range, size) else {
            return empty(StatusCode::RANGE_NOT_SATISFIABLE, Some(size));
        };
        let mut bytes = vec![0; (to - from + 1) as usize];
        let read = {
            let mut file = file.lock().unwrap_or_else(|e| e.into_inner());
            file.seek(SeekFrom::Start(from))
                .and_then(|_| file.read_exact(&mut bytes))
        };
        if read.is_err() {
            return empty(StatusCode::INTERNAL_SERVER_ERROR, None);
        }
        Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, media)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::CONTENT_RANGE, format!("bytes {from}-{to}/{size}"))
            .header(header::CONTENT_LENGTH, bytes.len())
            .body(bytes)
            .unwrap_or_default()
    }
}

fn empty(status: StatusCode, size: Option<u64>) -> Response<Vec<u8>> {
    let mut answer = Response::builder().status(status);
    if let Some(size) = size {
        answer = answer.header(header::CONTENT_RANGE, format!("bytes */{size}"));
    }
    answer.body(Vec::new()).unwrap_or_default()
}

/// The inclusive byte span to send, at most one chunk. One range only.
fn span(range: Option<&str>, size: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let (from, to) = match range {
        None => (0, last),
        Some(text) => {
            let (from, to) = text.strip_prefix("bytes=")?.split_once('-')?;
            if from.is_empty() {
                let tail: u64 = to.parse().ok().filter(|n| *n > 0)?;
                (size.saturating_sub(tail), last)
            } else {
                let from = from.parse().ok()?;
                let to = if to.is_empty() {
                    last
                } else {
                    to.parse().ok()?
                };
                (from, to.min(last))
            }
        }
    };
    (from <= to).then(|| (from, to.min(from.saturating_add(CHUNK - 1))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(player: &Player, label: &str, path: &str, range: Option<&str>) -> Response<Vec<u8>> {
        let mut request = Request::builder().uri(format!("http://clip.localhost/{path}"));
        if let Some(range) = range {
            request = request.header(header::RANGE, range);
        }
        player.serve(label, &request.body(Vec::new()).unwrap())
    }

    #[test]
    fn ranges_stay_inside_the_file_and_one_chunk() {
        assert_eq!(span(None, 10), Some((0, 9)));
        assert_eq!(span(Some("bytes=0-"), 5 * CHUNK), Some((0, CHUNK - 1)));
        assert_eq!(span(Some("bytes=4-6"), 10), Some((4, 6)));
        assert_eq!(span(Some("bytes=4-99"), 10), Some((4, 9)));
        assert_eq!(span(Some("bytes=-3"), 10), Some((7, 9)));
        assert_eq!(span(Some("bytes=-99"), 10), Some((0, 9)));
        for bad in [
            "bytes=10-",
            "bytes=6-4",
            "bytes=-0",
            "bytes=-",
            "bytes=1-2,4-5",
            "items=0-1",
            "bytes=x-",
        ] {
            assert_eq!(span(Some(bad), 10), None, "{bad}");
        }
        assert_eq!(span(None, 0), None);
        assert_eq!(span(Some(&format!("bytes={}-", u64::MAX)), 10), None);
    }

    #[test]
    fn only_the_open_clip_plays_and_only_in_the_main_window() {
        let path = std::env::temp_dir().join(format!("moment-play-{}.bin", std::process::id()));
        std::fs::write(&path, b"0123456789").unwrap();
        let player = Player::default();
        assert_eq!(ask(&player, "main", "", None).status(), 404);
        let old = player
            .start(File::open(&path).unwrap(), 10, "video/mp4")
            .unwrap();
        let token = player
            .start(File::open(&path).unwrap(), 10, "audio/mpeg")
            .unwrap();
        assert_ne!(old, token);
        assert_eq!(ask(&player, "main", &old, None).status(), 404);
        assert_eq!(ask(&player, "tiltup", &token, None).status(), 404);
        let answer = ask(&player, "main", &token, Some("bytes=2-4"));
        assert_eq!(answer.status(), 206);
        assert_eq!(answer.headers()[header::CONTENT_TYPE], "audio/mpeg");
        assert_eq!(answer.headers()[header::CONTENT_RANGE], "bytes 2-4/10");
        assert_eq!(answer.body(), b"234");
        assert_eq!(
            ask(&player, "main", &token, Some("bytes=50-")).status(),
            416
        );
        player.stop();
        assert_eq!(ask(&player, "main", &token, None).status(), 404);
        std::fs::remove_file(path).unwrap();
    }
}

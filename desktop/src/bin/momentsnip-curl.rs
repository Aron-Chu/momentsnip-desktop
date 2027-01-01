//! Fetches one file over a few connections at once. yt-dlp runs it where it
//! would run curl, and tool setup runs it directly, so it takes curl's options.
//! Windows' own curl.exe makes every request. This only shares out the pieces.
//! When a site refuses more than one connection, it carries on with one.
use std::{
    collections::VecDeque,
    env, fs,
    io::{Read, Write},
    os::windows::{fs::FileExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio, exit},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
    thread,
    time::{Duration, Instant},
};

/// One small request first. It says how long the file is and whether it can be split.
const FIRST: u64 = 1024 * 1024;
const PART: u64 = 8 * 1024 * 1024;
const LANES: usize = 4;
/// Tries in a row that bring nothing, once only one connection is left.
const TRIES: u32 = 5;

#[derive(Debug, PartialEq)]
enum Trouble {
    /// The site's last answer, such as 403.
    Refused(u16),
    Failed,
}

fn curl() -> Option<PathBuf> {
    let path = PathBuf::from(env::var_os("SystemRoot")?).join(r"System32\curl.exe");
    path.is_file().then_some(path)
}

/// Reading a header in curl's report needs 7.84 or later.
fn new_enough(text: &str) -> bool {
    let mut parts = text
        .strip_prefix("curl ")
        .and_then(|rest| rest.split(' ').next())
        .unwrap_or("")
        .split('.')
        .map(|n| n.parse::<u32>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0)) >= (7, 84)
}

/// One line of a curl config file. A control character could start another line.
fn setting(name: &str, value: &str) -> Option<String> {
    (!value.chars().any(char::is_control)).then(|| {
        let value = value.replace('\\', r"\\").replace('"', "\\\"");
        format!("{name} = \"{value}\"\n")
    })
}

/// The cookies yt-dlp holds for this address, from its own anonymous visit.
/// They never come from a browser. Only matching ones are sent, as curl would.
fn cookies(jar: &str, url: &reqwest::Url) -> String {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let mut found = Vec::new();
    for line in jar.lines() {
        let line = line.strip_prefix("#HttpOnly_").unwrap_or(line);
        let cells: Vec<_> = line.split('\t').collect();
        let [domain, wide, path, secure, _, name, value] = cells[..] else {
            continue;
        };
        let domain = domain.trim_start_matches('.').to_ascii_lowercase();
        let ours = host == domain
            || wide.eq_ignore_ascii_case("true")
                && host
                    .strip_suffix(&domain)
                    .is_some_and(|rest| rest.ends_with('.'));
        let below = url
            .path()
            .strip_prefix(path)
            .is_some_and(|rest| path.ends_with('/') || rest.is_empty() || rest.starts_with('/'));
        if !line.starts_with('#')
            && !domain.is_empty()
            && ours
            && below
            && (url.scheme() == "https" || !secure.eq_ignore_ascii_case("true"))
        {
            found.push(format!("{name}={value}"));
        }
    }
    found.join("; ")
}

fn config(link: &str, headers: &[String], jar: &str) -> Option<String> {
    let url = reqwest::Url::parse(link).ok()?;
    // Plain HTTP is for the tests, which never leave this computer.
    let scheme = match url.scheme() {
        "https" => "https",
        "http" if url.host_str() == Some("127.0.0.1") => "http",
        _ => return None,
    };
    let mut text = format!(
        "silent\nlocation\nfail\ngloboff\nmax-redirs = 8\nconnect-timeout = 15\nspeed-limit = 1\nspeed-time = 30\nproto = \"={scheme}\"\nproto-redir = \"={scheme}\"\nheader = \"Accept-Encoding: identity\"\nwrite-out = \"%{{stderr}}%{{http_code}}|%header{{content-range}}|%header{{retry-after}}\"\n"
    );
    text += &setting("url", link)?;
    for header in headers {
        let name = header.split(':').next().unwrap_or("").trim();
        if !["accept-encoding", "range", "cookie"].contains(&name.to_ascii_lowercase().as_str()) {
            text += &setting("header", header)?;
        }
    }
    let jar = cookies(jar, &url);
    if !jar.is_empty() {
        text += &setting("header", &format!("Cookie: {jar}"))?;
    }
    Some(text)
}

/// `bytes 0-99/1000` as its start and the length of the whole file.
fn span(text: &str) -> Option<(u64, u64)> {
    let (range, total) = text.trim().strip_prefix("bytes ")?.split_once('/')?;
    Some((range.split_once('-')?.0.parse().ok()?, total.parse().ok()?))
}

struct Got {
    /// Everything before this is on disk, and the site confirmed where it belongs.
    upto: u64,
    code: u16,
    total: Option<u64>,
    wait: Option<u64>,
}

struct Job {
    curl: PathBuf,
    config: String,
    out: fs::File,
    done: AtomicU64,
    total: AtomicU64,
    told: Mutex<(Instant, u64)>,
    show: bool,
}

impl Job {
    fn tell(&self, now: bool) {
        let mut told = self.told.lock().unwrap_or_else(|e| e.into_inner());
        let done = self.done.load(Relaxed);
        if self.show && (now || told.0.elapsed() > Duration::from_millis(200)) && done >= told.1 {
            *told = (Instant::now(), done);
            match self.total.load(Relaxed) {
                0 => println!("ms {done} NA"),
                total => println!("ms {done} {total}"),
            }
        }
    }

    /// One request for `at..end`. The first request may bring the whole file,
    /// because some sites never split one.
    fn get(&self, at: u64, end: u64) -> Got {
        let mut got = Got {
            upto: at,
            code: 0,
            total: None,
            wait: None,
        };
        let child = Command::new(&self.curl)
            .args(["-q", "--config", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .spawn();
        let Ok(mut child) = child else {
            return got;
        };
        let (mut stdin, mut stdout, mut stderr) = (
            child.stdin.take().expect("piped"),
            child.stdout.take().expect("piped"),
            child.stderr.take().expect("piped"),
        );
        let _ = writeln!(stdin, "{}range = \"{at}-{}\"", self.config, end - 1);
        drop(stdin);
        let mut buffer = vec![0; 64 * 1024];
        let mut pos = at;
        let whole = loop {
            match stdout.read(&mut buffer) {
                Ok(0) => break true,
                Ok(n) => {
                    if at > 0 && pos + n as u64 > end
                        || self.out.seek_write(&buffer[..n], pos).ok() != Some(n)
                    {
                        break false;
                    }
                    pos += n as u64;
                    self.done.fetch_add(n as u64, Relaxed);
                    self.tell(false);
                }
                Err(_) => break false,
            }
        };
        if !whole {
            let _ = child.kill();
        }
        let mut report = String::new();
        let _ = stderr.read_to_string(&mut report);
        let ok = child.wait().is_ok_and(|status| status.success()) && whole;
        let mut words = report.trim().split('|');
        got.code = words.next().and_then(|w| w.parse().ok()).unwrap_or(0);
        let place = words.next().and_then(span);
        got.wait = words.next().and_then(|w| w.trim().parse().ok());
        match (got.code, place) {
            (206, Some((from, total))) if from == at => (got.upto, got.total) = (pos, Some(total)),
            (200, _) if at == 0 && ok => (got.upto, got.total) = (pos, Some(pos)),
            // Those bytes could belong anywhere, so they don't count.
            _ => {
                self.done.fetch_sub(pos - at, Relaxed);
            }
        }
        got
    }

    /// One connection, patient. The site may need a moment after a refusal.
    fn alone(&self, mut at: u64, end: u64, known: Option<u64>) -> Result<(u64, u64), Trouble> {
        let mut tries = 0;
        loop {
            let got = self.get(at, end);
            if let Some(total) = got.total {
                if known.is_some_and(|known| known != total) || got.upto > total {
                    return Err(Trouble::Failed);
                }
                if got.upto >= end.min(total) {
                    return Ok((got.upto, total));
                }
            }
            if got.upto > at {
                (at, tries) = (got.upto, 0);
            } else {
                tries += 1;
            }
            let gone = matches!(got.code, 401 | 404 | 410 | 416);
            if tries >= TRIES || gone || got.wait.is_some_and(|s| s > 60) {
                return Err(match got.code {
                    code @ 400.. => Trouble::Refused(code),
                    _ => Trouble::Failed,
                });
            }
            thread::sleep(Duration::from_secs(got.wait.unwrap_or(1 << tries.min(3))));
        }
    }

    fn run(&self) -> Result<(), Trouble> {
        self.tell(true);
        let (at, total) = self.alone(0, FIRST, None)?;
        self.total.store(total, Relaxed);
        self.tell(true);
        self.out.set_len(total).map_err(|_| Trouble::Failed)?;
        // Every connection gets a share of a smaller file too.
        let part = total
            .saturating_sub(at)
            .div_ceil(LANES as u64)
            .clamp(FIRST, PART);
        let mut parts = VecDeque::new();
        let mut from = at;
        while from < total {
            parts.push_back((from, total.min(from + part)));
            from += part;
        }
        let lanes = LANES.min(parts.len());
        let (parts, single) = (Mutex::new(parts), AtomicBool::new(lanes < 2));
        let lane = || {
            while !single.load(Relaxed) {
                let next = parts.lock().unwrap_or_else(|e| e.into_inner()).pop_front();
                let Some((mut at, end)) = next else { return };
                let mut tries = 0;
                while at < end {
                    let got = self.get(at, end);
                    let same = got.total.is_none_or(|t| t == total);
                    tries = if got.upto > at { 0 } else { tries + 1 };
                    if same {
                        at = got.upto;
                    }
                    if at < end && (!same || got.code >= 400 || got.code == 200 || tries > 2) {
                        // Leave the rest for one connection to finish.
                        single.store(true, Relaxed);
                        let mut parts = parts.lock().unwrap_or_else(|e| e.into_inner());
                        parts.push_front((at, end));
                        return;
                    }
                }
            }
        };
        thread::scope(|scope| {
            for _ in 0..lanes {
                scope.spawn(lane);
            }
        });
        for (at, end) in parts.into_inner().unwrap_or_else(|e| e.into_inner()) {
            self.alone(at, end, Some(total))?;
        }
        self.tell(true);
        Ok(())
    }
}

fn fetch(config: String, out: &Path, show: bool) -> Result<(), Trouble> {
    let out = fs::File::create(out).map_err(|_| Trouble::Failed)?;
    Job {
        curl: curl().ok_or(Trouble::Failed)?,
        config,
        out,
        done: AtomicU64::new(0),
        total: AtomicU64::new(0),
        told: Mutex::new((Instant::now(), 0)),
        show,
    }
    .run()
}

fn ask() -> Option<(String, PathBuf)> {
    let (mut out, mut link, mut headers, mut jar) = (None, None, Vec::new(), String::new());
    let mut words = env::args().skip(1);
    while let Some(word) = words.next() {
        match word.as_str() {
            "-o" => out = Some(PathBuf::from(words.next()?)),
            "--header" => headers.push(words.next()?),
            "--cookie" if words.next()? == "-" => {
                let _ = std::io::stdin().take(1 << 20).read_to_string(&mut jar);
            }
            // yt-dlp always passes these. The job folder is new, so there is
            // nothing to continue, and the tries are counted here.
            "--location" | "--compressed" | "--silent" => {}
            "--continue-at" | "--retry" => drop(words.next()?),
            "--" => link = words.next(),
            // Never ignore an option that was meant to change the request.
            _ => return None,
        }
    }
    Some((config(&link?, &headers, &jar)?, out?))
}

fn main() {
    if env::args().nth(1).as_deref() == Some("-V") {
        let text = curl().and_then(|curl| {
            let run = Command::new(curl)
                .args(["-q", "-V"])
                .creation_flags(0x08000000)
                .output();
            String::from_utf8(run.ok()?.stdout).ok()
        });
        if !text.is_some_and(|text| new_enough(&text)) {
            exit(1);
        }
        println!("curl 8.0.0 (Momentsnip)");
        return;
    }
    let Some((config, out)) = ask() else {
        eprintln!("This is part of Momentsnip Desktop. It doesn’t do anything on its own.");
        exit(2);
    };
    match fetch(config, &out, true) {
        Ok(()) => {}
        // yt-dlp and Desktop both know this wording.
        Err(Trouble::Refused(code)) => {
            eprintln!("HTTP Error {code}");
            exit(22);
        }
        Err(Trouble::Failed) => exit(18),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        net::TcpListener,
        sync::{Arc, atomic::AtomicUsize},
    };

    #[derive(Clone, Copy, PartialEq)]
    enum Site {
        Good,
        /// Never splits a file.
        Whole,
        /// Refuses a second connection.
        Strict(u16),
        /// Hangs up in the middle of the first few answers.
        Drops,
        /// Says one place and means another.
        Lies,
        Changes,
        Closed,
    }

    fn body() -> Vec<u8> {
        (0..30_000_000u32)
            .map(|n| (n.wrapping_mul(2_654_435_761) >> 24) as u8)
            .collect()
    }

    /// The file it fetched, the most connections at once, and the requests made.
    fn visit(site: Site, name: &str) -> (Result<(), Trouble>, bool, usize, usize) {
        let body = Arc::new(body());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let link = format!("http://{}/a[1].mp4?x={{2}}", listener.local_addr().unwrap());
        let (now, peak, all) = (
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicUsize::new(0)),
        );
        let counts = (now.clone(), peak.clone(), all.clone());
        let served = body.clone();
        thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let (now, peak, all) = counts.clone();
                let body = served.clone();
                thread::spawn(move || {
                    let open = now.fetch_add(1, Relaxed) + 1;
                    peak.fetch_max(open, Relaxed);
                    let turn = all.fetch_add(1, Relaxed);
                    let mut range = (0, body.len() - 1);
                    for line in BufReader::new(stream.try_clone().unwrap())
                        .lines()
                        .map_while(Result::ok)
                        .take_while(|l| !l.is_empty())
                    {
                        if let Some(text) = line.strip_prefix("Range: bytes=") {
                            let (a, b) = text.split_once('-').unwrap();
                            range = (
                                a.parse().unwrap(),
                                b.parse::<usize>().unwrap().min(body.len() - 1),
                            );
                        }
                    }
                    let refuse = match site {
                        Site::Closed => Some(403),
                        Site::Strict(code) if open > 1 => Some(code),
                        _ => None,
                    };
                    let part = &body[range.0..=range.1];
                    let head = match (refuse, site) {
                        (Some(code), _) => format!("HTTP/1.1 {code} No\r\nContent-Length: 0"),
                        (_, Site::Whole) => {
                            format!("HTTP/1.1 200 OK\r\nContent-Length: {}", body.len())
                        }
                        _ => {
                            let from = range.0 + usize::from(site == Site::Lies && turn > 0);
                            let total = body.len() + usize::from(site == Site::Changes && turn > 0);
                            format!(
                                "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {from}-{}/{total}",
                                part.len(),
                                range.1
                            )
                        }
                    };
                    let _ = write!(stream, "{head}\r\nConnection: close\r\n\r\n");
                    let part = match (refuse, site) {
                        (Some(_), _) => &[],
                        (_, Site::Whole) => &body[..],
                        (_, Site::Drops) if turn < 4 => &part[..part.len() / 2],
                        _ => part,
                    };
                    for piece in part.chunks(1 << 20) {
                        if stream.write_all(piece).is_err() {
                            break;
                        }
                        thread::sleep(Duration::from_millis(20));
                    }
                    now.fetch_sub(1, Relaxed);
                });
            }
        });
        let out = env::temp_dir().join(format!("moment-parts-{name}-{}", std::process::id()));
        let result = fetch(config(&link, &[], "").unwrap(), &out, false);
        let same = fs::read(&out).unwrap() == *body;
        let _ = fs::remove_file(&out);
        (result, same, peak.load(Relaxed), all.load(Relaxed))
    }

    #[test]
    fn splits_a_file_and_puts_it_back_together() {
        let (result, same, peak, all) = visit(Site::Good, "good");
        assert_eq!((result, same, all), (Ok(()), true, 5));
        assert!((2..=LANES).contains(&peak), "{peak}");
    }

    #[test]
    fn takes_the_whole_file_from_a_site_that_never_splits_one() {
        let (result, same, peak, all) = visit(Site::Whole, "whole");
        assert_eq!((result, same, peak, all), (Ok(()), true, 1, 1));
    }

    #[test]
    fn carries_on_with_one_connection_after_a_refusal() {
        for code in [403, 429, 503] {
            let (result, same, _, _) = visit(Site::Strict(code), &format!("strict{code}"));
            assert_eq!((result, same), (Ok(()), true), "{code}");
        }
    }

    #[test]
    fn picks_up_where_a_dropped_connection_stopped() {
        let (result, same, _, _) = visit(Site::Drops, "drops");
        assert_eq!((result, same), (Ok(()), true));
    }

    #[test]
    fn never_keeps_bytes_from_the_wrong_place_or_another_file() {
        for (site, name) in [(Site::Lies, "lies"), (Site::Changes, "changes")] {
            assert_eq!(visit(site, name).0, Err(Trouble::Failed), "{name}");
        }
    }

    #[test]
    fn reports_a_site_that_says_no() {
        assert_eq!(visit(Site::Closed, "closed").0, Err(Trouble::Refused(403)));
    }

    #[test]
    fn asks_only_for_https_and_never_starts_a_second_setting() {
        for link in [
            "http://example.com/a",
            "file:///c:/a",
            "ftp://example.com/a",
            "http://127.0.0.1.example.com/",
            "https://example.com/\nurl = x",
        ] {
            assert_eq!(config(link, &[], ""), None, "{link}");
        }
        assert_eq!(
            config("https://example.com/", &["A: b\nurl = x".into()], ""),
            None
        );
        let text = config(
            "https://example.com/a",
            &[r#"User-Agent: a"b\c"#.into(), "Range: bytes=0-1".into()],
            "",
        )
        .unwrap();
        assert!(text.contains(r#"header = "User-Agent: a\"b\\c""#), "{text}");
        assert!(!text.contains("bytes=0-1") && text.contains("proto = \"=https\""));
    }

    #[test]
    fn sends_a_cookie_only_where_it_belongs() {
        let jar = "# Netscape HTTP Cookie File\n\
            .example.com\tTRUE\t/\tTRUE\t0\ta\t1\n\
            #HttpOnly_cdn.example.com\tFALSE\t/v\tFALSE\t0\tb\t2\n\
            other.com\tTRUE\t/\tFALSE\t0\tc\t3\n";
        let read = |link: &str| cookies(jar, &reqwest::Url::parse(link).unwrap());
        assert_eq!(read("https://cdn.example.com/v/1"), "a=1; b=2");
        assert_eq!(read("https://cdn.example.com/video"), "a=1");
        assert_eq!(read("http://cdn.example.com/v"), "b=2");
        assert_eq!(read("https://badexample.com/"), "");
    }

    #[test]
    fn needs_a_curl_that_can_report_a_header() {
        assert!(new_enough("curl 8.16.0 (Windows) libcurl/8.16.0"));
        assert!(new_enough("curl 7.84.0 x"));
        assert!(!new_enough("curl 7.79.1 x"));
        assert!(!new_enough(""));
        assert_eq!(span("bytes 5-9/20"), Some((5, 20)));
        assert_eq!(span("bytes */20"), None);
    }
}

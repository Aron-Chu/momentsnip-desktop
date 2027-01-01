//! Pictures and videos sent from a phone on the same Wi-Fi. While the "From phone" card is open,
//! this computer answers one address with one page, for one phone, and only takes files in. The
//! address holds a random name that is new each time. Nothing here can list, read or send a file.
//!
//! It is plain HTTP, because no certificate can cover a home address. Someone already watching
//! that network could see what is sent. The app never opens the Windows firewall itself.
use crate::{connector, engine, library, main_only, shelf, worker};
use engine::{disk, photo};
use serde::Serialize;
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    net::{
        IpAddr, Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket,
    },
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State, WebviewWindow, ipc::Channel};

mod code;

const PAGE: &str = include_str!("phone/page.html");
const GONE: &str = include_str!("phone/gone.html");
const MOST_AT_ONCE: usize = 8;
/// How many of those one device can hold before it has shown the right address.
const MOST_UNPROVEN: usize = 4;
const LONGEST_HEAD: usize = 8 * 1024;
const LONGEST_VIDEO: u64 = 2 * 1024 * 1024 * 1024;
const SPARE: u64 = 256 * 1024 * 1024;
/// Closed on its own after this long with nothing sent.
const PATIENCE: Duration = Duration::from_secs(10 * 60);
const NO_NETWORK: &str = "This computer isn’t on Wi-Fi or a home network. Connect it to the same one as your phone, then try again.";
const FULL: &str = "This computer is low on space. Free some up, then send it again.";
const LEFT: &str = "The picture stopped partway. Send it again.";
const KINDS: &str = "Momentsnip takes PNG, JPG, WebP and GIF pictures, and MP4 or MOV videos.";

/// What the card shows as it happens.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "what", rename_all = "lowercase")]
pub enum News {
    Visited,
    Receiving { name: String, percent: u8 },
    Added { id: String, name: String },
    Failed { name: String, reason: String },
    Ended,
}

#[derive(Serialize)]
pub struct Invitation {
    /// The code as an SVG path, in a box this many squares wide.
    path: String,
    size: usize,
    /// This computer is on more than one network, so another address may be the right one.
    more: bool,
}

/// Dropping it stops the listener.
struct Visit(Arc<AtomicBool>);
impl Drop for Visit {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

/// The open visit, and how many times one was opened or closed. Getting ready takes a moment, and
/// the card may be closed or opened again by then: a visit that is late must not start listening.
#[derive(Default)]
pub struct Phone(Mutex<(u64, Option<Visit>)>);
impl Phone {
    pub fn stop(&self) -> u64 {
        let mut now = held(&self.0);
        now.0 += 1;
        now.1 = None;
        now.0
    }

    fn start(&self, turn: u64, visit: Visit) -> bool {
        let mut now = held(&self.0);
        let wanted = now.0 == turn;
        if wanted {
            now.1 = Some(visit);
        }
        wanted
    }
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

#[tauri::command]
pub async fn phone_open(
    window: WebviewWindow,
    turn: usize,
    news: Channel<News>,
) -> Result<Invitation, String> {
    main_only(&window)?;
    let app = window.app_handle().clone();
    let mine = app.state::<Phone>().stop();
    worker(move || {
        let addresses = addresses();
        let ip = *addresses
            .get(turn % addresses.len().max(1))
            .ok_or(NO_NETWORK)?;
        let folder = folder(&app)?;
        sweep(&folder);
        let keeper = app.clone();
        let (desk, listener) = Desk::new(
            ip,
            folder,
            Box::new(move |path| {
                let catalog = keeper.state::<shelf::Shelf>().index()?;
                shelf::add_file(&catalog, path).map(|entry| entry.id)
            }),
            Box::new(move |said| {
                let _ = news.send(said);
            }),
        )?;
        let invitation = Invitation {
            path: code::path(&desk.address()).ok_or(NO_NETWORK)?,
            size: code::SIZE,
            more: addresses.len() > 1,
        };
        if app.state::<Phone>().start(mine, Visit(desk.stop.clone())) {
            std::thread::spawn(move || desk.listen(listener));
        }
        Ok(invitation)
    })
    .await
}

#[tauri::command]
pub fn phone_close(window: WebviewWindow, phone: State<'_, Phone>) -> Result<(), String> {
    main_only(&window)?;
    phone.stop();
    Ok(())
}

/// Downloads, not Pictures: Windows often copies Pictures to OneDrive, and these stay here.
fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    const NOWHERE: &str = "Couldn’t use the Downloads folder on this computer.";
    let folder = place_for(app).ok_or(NOWHERE)?;
    fs::create_dir_all(&folder).map_err(|_| NOWHERE)?;
    Ok(folder)
}

/// At the start of the app, in case it was closed or crashed while a file was on its way.
pub fn clear_leftovers(app: &AppHandle) {
    if let Some(folder) = place_for(app) {
        sweep(&folder);
    }
}

fn place_for(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(feature = "qa")]
    let downloads = std::env::var_os("MS_QA_DOWNLOADS").map(PathBuf::from);
    #[cfg(not(feature = "qa"))]
    let downloads = None;
    downloads
        .or_else(|| app.path().download_dir().ok())
        .filter(|dir| disk::local(dir))
        .map(|dir| dir.join("Momentsnip"))
}

/// This computer's addresses on home networks, the one it uses for the internet first.
fn addresses() -> Vec<Ipv4Addr> {
    // The hidden proof stays on this computer, so Windows has nothing to ask about.
    #[cfg(feature = "qa")]
    if std::env::var_os("MS_QA_DOWNLOADS").is_some() {
        return vec![Ipv4Addr::LOCALHOST];
    }
    let mut found = Vec::new();
    let mut add = |ip: IpAddr| {
        if let IpAddr::V4(ip) = ip
            && ip.is_private()
            && !found.contains(&ip)
        {
            found.push(ip);
        }
    };
    // Choosing where a packet would leave from sends nothing. The address is one kept for examples.
    if let Ok(ip) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).and_then(|socket| {
        socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9))?;
        socket.local_addr()
    }) {
        add(ip.ip());
    }
    if let Some(all) = std::env::var("COMPUTERNAME")
        .ok()
        .and_then(|name| (name.as_str(), 0).to_socket_addrs().ok())
    {
        all.for_each(|one| add(one.ip()));
    }
    found
}

const PART: (&str, &str) = ("momentsnip-phone-", ".part");

/// Half a file, from a time the app was closed in the middle. Only names this file makes, and only
/// if nothing is writing to it.
fn sweep(folder: &Path) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let ours = name
            .to_str()
            .and_then(|n| n.strip_prefix(PART.0)?.strip_suffix(PART.1))
            .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
        if ours && unused(&entry.path()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn unused(path: &Path) -> bool {
    let mut open = fs::OpenOptions::new();
    open.write(true);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::share_mode(&mut open, 0);
    open.open(path).is_ok()
}

/// A file being written. It goes away unless it is given its real name.
struct Part(PathBuf);
impl Drop for Part {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

type Keep = Box<dyn Fn(&Path) -> Result<String, String> + Send + Sync>;
type Tell = Box<dyn Fn(News) + Send + Sync>;

struct Desk {
    here: SocketAddr,
    token: String,
    folder: PathBuf,
    stop: Arc<AtomicBool>,
    phone: Mutex<Option<IpAddr>>,
    busy: AtomicUsize,
    /// Who is connected without having shown the right address yet.
    unproven: Mutex<Vec<IpAddr>>,
    last: Mutex<Instant>,
    /// Checking a file can use a lot of memory, so files are checked one at a time.
    checking: Mutex<()>,
    keep: Keep,
    tell: Tell,
}

/// One connection that hasn't shown the right address yet. Dropping it lets another in.
struct Knock<'a>(&'a Desk, IpAddr);
impl Drop for Knock<'_> {
    fn drop(&mut self) {
        let mut all = held(&self.0.unproven);
        if let Some(at) = all.iter().position(|ip| *ip == self.1) {
            all.swap_remove(at);
        }
    }
}

struct Request {
    post: bool,
    path: String,
    headers: Vec<(String, String)>,
    /// What came along with the headers.
    early: Vec<u8>,
}
impl Request {
    /// A header sent twice counts as wrong, not as either of the two.
    fn header(&self, name: &str) -> Option<&str> {
        let mut all = self.headers.iter().filter(|(n, _)| n == name);
        all.next()
            .filter(|_| all.next().is_none())
            .map(|(_, value)| value.as_str())
    }
    fn has(&self, name: &str) -> bool {
        self.headers.iter().any(|(n, _)| n == name)
    }
}

impl Desk {
    fn new(
        ip: Ipv4Addr,
        folder: PathBuf,
        keep: Keep,
        tell: Tell,
    ) -> Result<(Arc<Self>, TcpListener), String> {
        let ready = || -> io::Result<_> {
            // This one address only, so no other network this computer is on can reach it.
            let listener = TcpListener::bind((ip, 0))?;
            listener.set_nonblocking(true)?;
            Ok((listener.local_addr()?, listener, connector::nonce()?))
        };
        let (here, listener, token) = ready().map_err(|_| NO_NETWORK)?;
        Ok((
            Arc::new(Self {
                here,
                token,
                folder,
                stop: Arc::default(),
                phone: Mutex::default(),
                busy: AtomicUsize::new(0),
                unproven: Mutex::default(),
                last: Mutex::new(Instant::now()),
                checking: Mutex::default(),
                keep,
                tell,
            }),
            listener,
        ))
    }

    fn address(&self) -> String {
        format!("http://{}/{}", self.here, self.token)
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }

    fn listen(self: Arc<Self>, listener: TcpListener) {
        while !self.stopped() {
            // Someone who only knocks can't keep the address open.
            let proven = self.busy.load(Ordering::Acquire) > held(&self.unproven).len();
            if held(&self.last).elapsed() > PATIENCE && !proven {
                self.stop.store(true, Ordering::Release);
                (self.tell)(News::Ended);
                return;
            }
            let Ok((stream, from)) = listener.accept() else {
                std::thread::sleep(Duration::from_millis(40));
                continue;
            };
            // Only a home address, and once one phone has the page, only that phone.
            let welcome = match from.ip() {
                IpAddr::V4(ip) => {
                    ip.is_private() || (ip.is_loopback() && self.here.ip().is_loopback())
                }
                IpAddr::V6(_) => false,
            };
            let knocks = held(&self.unproven)
                .iter()
                .filter(|ip| **ip == from.ip())
                .count();
            if !welcome
                || knocks >= MOST_UNPROVEN
                || self.busy.load(Ordering::Acquire) >= MOST_AT_ONCE
            {
                continue;
            }
            held(&self.unproven).push(from.ip());
            self.busy.fetch_add(1, Ordering::AcqRel);
            let desk = self.clone();
            std::thread::spawn(move || {
                let _ = desk.answer(stream, from.ip());
                desk.busy.fetch_sub(1, Ordering::AcqRel);
            });
        }
    }

    fn answer(&self, mut stream: TcpStream, from: IpAddr) -> io::Result<()> {
        let knock = Knock(self, from);
        stream.set_nonblocking(false)?;
        // Short waits, so closing the card ends a slow one quickly.
        stream.set_read_timeout(Some(Duration::from_millis(500)))?;
        stream.set_write_timeout(Some(Duration::from_secs(10)))?;
        let Some(request) = self.head(&mut stream)? else {
            return reply(
                &mut stream,
                "400 Bad Request",
                "text/plain",
                "",
                "Bad request",
            );
        };
        // The address itself must be the one in the code. That also stops a web page elsewhere
        // from reaching this one through a name it controls.
        let asked = request.path.strip_prefix('/').unwrap_or_default();
        if request.header("host") != Some(&self.here.to_string()) || !same(asked, &self.token) {
            return gone(&mut stream);
        }
        if !self.is_the_phone(from) {
            return gone(&mut stream);
        }
        drop(knock);
        *held(&self.last) = Instant::now();
        if !request.post {
            (self.tell)(News::Visited);
            let once = connector::nonce()?;
            return reply(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                &once,
                &PAGE.replace("{{once}}", &once),
            );
        }
        let home = format!("http://{}", self.here);
        let ours = request.header("x-momentsnip") == Some("1")
            && (!request.has("origin") || request.header("origin") == Some(&home));
        if !ours {
            return reply(
                &mut stream,
                "403 Forbidden",
                "text/plain",
                "",
                "Not allowed",
            );
        }
        let name = tidy(request.header("x-name").unwrap_or_default());
        let outcome = self.receive(&mut stream, &request, &name);
        *held(&self.last) = Instant::now();
        // A file that made it in is always reported, even if the card has just closed.
        if self.stopped() && outcome.is_err() {
            return Ok(());
        }
        let refused = outcome.is_err();
        let (status, said, body) = match outcome {
            Ok((id, name)) => {
                let body = serde_json::json!({ "name": name });
                ("200 OK", News::Added { id, name }, body)
            }
            Err(reason) => {
                let body = serde_json::json!({ "reason": reason });
                (
                    "422 Unprocessable Content",
                    News::Failed { name, reason },
                    body,
                )
            }
        };
        (self.tell)(said);
        reply(
            &mut stream,
            status,
            "application/json",
            "",
            &body.to_string(),
        )?;
        // Most phones read the reason only once the whole file has left.
        let mut last = Instant::now();
        let mut rest = [0u8; 64 * 1024];
        while refused && !self.stopped() && last.elapsed() < Duration::from_secs(5) {
            match stream.read(&mut rest) {
                Ok(0) => break,
                Ok(_) => last = Instant::now(),
                Err(e) if waiting(&e) => {}
                Err(_) => break,
            }
        }
        Ok(())
    }

    /// The first to open the page with the right address is the phone. Nobody else is.
    fn is_the_phone(&self, from: IpAddr) -> bool {
        *held(&self.phone).get_or_insert(from) == from
    }

    /// Reads up to the blank line. Nothing back means it wasn't a request this app answers.
    fn head(&self, stream: &mut TcpStream) -> io::Result<Option<Request>> {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut read = Vec::new();
        let mut buffer = [0u8; 2048];
        let end = loop {
            if let Some(at) = read.windows(4).position(|w| w == b"\r\n\r\n") {
                break at;
            }
            if read.len() > LONGEST_HEAD || Instant::now() > deadline || self.stopped() {
                return Ok(None);
            }
            match stream.read(&mut buffer) {
                Ok(0) => return Ok(None),
                Ok(n) => read.extend_from_slice(&buffer[..n]),
                Err(e) if waiting(&e) => {}
                Err(e) => return Err(e),
            }
        };
        let early = read.split_off(end + 4);
        Ok(std::str::from_utf8(&read[..end]).ok().and_then(|text| {
            let mut lines = text.split("\r\n");
            let mut first = lines.next()?.split(' ');
            let post = match first.next()? {
                "GET" => false,
                "POST" => true,
                _ => return None,
            };
            let path = first.next()?.to_owned();
            if !first.next()?.starts_with("HTTP/1.") || first.next().is_some() {
                return None;
            }
            let headers = lines
                .map(|line| {
                    let (name, value) = line.split_once(':')?;
                    let plain = !name.is_empty() && name.bytes().all(|b| b.is_ascii_graphic());
                    plain.then(|| (name.to_ascii_lowercase(), value.trim().to_owned()))
                })
                .collect::<Option<_>>()?;
            Some(Request {
                post,
                path,
                headers,
                early,
            })
        }))
    }

    /// Saves one file and adds it to the library. What the phone says about it is only a label:
    /// the kind comes from the first bytes, and the size is counted.
    fn receive(
        &self,
        stream: &mut TcpStream,
        request: &Request,
        name: &str,
    ) -> Result<(String, String), String> {
        let length: u64 = request
            .header("content-length")
            .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|n| n.parse().ok())
            .filter(|n| *n > 0 && !request.has("transfer-encoding"))
            .ok_or("This file came through empty. Choose it again.")?;
        let mut head = request.early.clone();
        head.truncate(length.min(LONGEST_HEAD as u64 * 2) as usize);
        let mut last = Instant::now();
        while head.len() < length.min(16) as usize {
            let mut some = [0u8; 16];
            let want = length.min(16) as usize - head.len();
            let n = self.read(stream, &mut some[..want], &mut last)?;
            head.extend_from_slice(&some[..n]);
        }
        let (ending, most) = kind(&head)?;
        if length > most {
            return Err(if most == LONGEST_VIDEO {
                "This video is over 2 GB. Trim it on your phone, or copy it with a cable.".into()
            } else {
                format!(
                    "This picture is over {} MB. Choose a smaller one.",
                    most / (1024 * 1024)
                )
            });
        }
        if disk::free(&self.folder)? < length.saturating_add(SPARE) {
            return Err(FULL.into());
        }
        const UNSAVED: &str = "Couldn’t save this to the Downloads folder on your computer.";
        let id = connector::nonce().map_err(|_| UNSAVED)?;
        let part = Part(self.folder.join(format!("{}{id}{}", PART.0, PART.1)));
        let mut file = File::create_new(&part.0).map_err(|_| UNSAVED)?;
        file.write_all(&head).map_err(|_| UNSAVED)?;
        let mut done = head.len() as u64;
        let mut shown = None;
        let mut buffer = vec![0u8; 256 * 1024];
        let mut weighed = done;
        while done < length {
            // Several files can arrive at once, and other apps use the disk too.
            if done - weighed >= 32 * 1024 * 1024 {
                weighed = done;
                if disk::free(&self.folder)? < SPARE {
                    return Err(FULL.into());
                }
            }
            let percent = (done * 100 / length) as u8;
            if shown.is_none_or(|p| percent >= p + 4) {
                shown = Some(percent);
                (self.tell)(News::Receiving {
                    name: name.to_owned(),
                    percent,
                });
            }
            let want = (length - done).min(buffer.len() as u64) as usize;
            let n = self.read(stream, &mut buffer[..want], &mut last)?;
            file.write_all(&buffer[..n]).map_err(|_| UNSAVED)?;
            done += n as u64;
        }
        file.flush().map_err(|_| UNSAVED)?;
        drop(file);
        let _one = held(&self.checking);
        if self.stopped() {
            return Err(LEFT.into());
        }
        let path = place(&part.0, &self.folder, name, ending)?;
        let id = (self.keep)(&path).inspect_err(|_| {
            // It was made a moment ago from what the phone sent, and the phone still has it.
            let _ = fs::remove_file(&path);
        })?;
        Ok((
            id,
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        ))
    }

    fn read(
        &self,
        stream: &mut TcpStream,
        into: &mut [u8],
        last: &mut Instant,
    ) -> Result<usize, String> {
        loop {
            if self.stopped() || last.elapsed() > Duration::from_secs(20) {
                return Err(LEFT.into());
            }
            match stream.read(into) {
                Ok(0) => return Err(LEFT.into()),
                Ok(n) => {
                    *last = Instant::now();
                    return Ok(n);
                }
                Err(e) if waiting(&e) => {}
                Err(_) => return Err(LEFT.into()),
            }
        }
    }
}

fn waiting(e: &io::Error) -> bool {
    use io::ErrorKind::{Interrupted, TimedOut, WouldBlock};
    matches!(e.kind(), Interrupted | TimedOut | WouldBlock)
}

/// Takes as long for a near miss as for a wild guess.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0
}

fn kind(head: &[u8]) -> Result<(&'static str, u64), String> {
    if let Some(ending) = photo::ending(head) {
        return Ok((ending, photo::MAX_BYTES));
    }
    if head.starts_with(b"GIF89a") {
        return Ok(("gif", photo::MAX_BYTES));
    }
    if head.starts_with(b"GIF87a") {
        return Err("This is an old kind of GIF that Momentsnip can’t read. Save it as a PNG, then send that.".into());
    }
    if photo::is_heic(head) {
        return Err("This one is HEIC, which Windows apps mostly can’t open. On your phone, share it as a JPG or take a screenshot of it, then send that.".into());
    }
    if head.get(4..8) == Some(b"ftyp") {
        let film = head.get(8..12) == Some(b"qt  ");
        return Ok((if film { "mov" } else { "mp4" }, LONGEST_VIDEO));
    }
    Err(KINDS.into())
}

/// A name Windows accepts, without its ending, from whatever the phone called the file.
fn tidy(sent: &str) -> String {
    let mut bytes = Vec::with_capacity(sent.len());
    let mut rest = sent.as_bytes();
    while let [first, after @ ..] = rest {
        let pair = after.get(..2).filter(|_| *first == b'%');
        let one = pair
            .and_then(|p| std::str::from_utf8(p).ok())
            .and_then(|p| u8::from_str_radix(p, 16).ok());
        bytes.push(one.unwrap_or(*first));
        rest = if one.is_some() { &after[2..] } else { after };
    }
    let name = String::from_utf8_lossy(&bytes);
    let name = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    let stem: String = stem
        .chars()
        .map(|c| {
            if library::file_name(&format!("a{c}a")).is_ok() {
                c
            } else {
                ' '
            }
        })
        .take(80)
        .collect();
    let stem = stem.trim_matches(['.', ' ']);
    // An iPhone calls every photo it has just taken "image".
    if stem.is_empty() || stem == "image" || library::file_name(stem).is_err() {
        "From phone".into()
    } else {
        stem.into()
    }
}

/// Gives the finished file its name. Never over a file that is already there.
fn place(part: &Path, folder: &Path, name: &str, ending: &str) -> Result<PathBuf, String> {
    for copy in 1..1000 {
        let path = folder.join(if copy == 1 {
            format!("{name}.{ending}")
        } else {
            format!("{name} ({copy}).{ending}")
        });
        if path.symlink_metadata().is_ok() {
            continue;
        }
        match disk::publish(part, &path) {
            Ok(()) => return Ok(path),
            // Another file took the name in between.
            Err(_) if path.symlink_metadata().is_ok() => continue,
            Err(why) => return Err(why),
        }
    }
    Err("There are too many files with this name in Downloads\\Momentsnip.".into())
}

fn gone(stream: &mut TcpStream) -> io::Result<()> {
    let once = connector::nonce()?;
    reply(
        stream,
        "404 Not Found",
        "text/html; charset=utf-8",
        &once,
        &GONE.replace("{{once}}", &once),
    )
}

fn reply(
    stream: &mut TcpStream,
    status: &str,
    kind: &str,
    once: &str,
    body: &str,
) -> io::Result<()> {
    let inline = if once.is_empty() {
        String::new()
    } else {
        format!(
            "; script-src 'nonce-{once}'; style-src 'nonce-{once}'; img-src blob:; connect-src 'self'"
        )
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: same-origin\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'{inline}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.shutdown(Shutdown::Write)?;
    // A file turned down early is still on its way. Let some of it land, or the phone sees a
    // broken connection instead of the reason.
    let until = Instant::now() + Duration::from_secs(3);
    let mut rest = [0u8; 16 * 1024];
    while Instant::now() < until && matches!(stream.read(&mut rest), Ok(n) if n > 0) {}
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{Receiver, channel};

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nand the rest of a small picture";

    struct Room {
        desk: Arc<Desk>,
        news: Receiver<News>,
        folder: PathBuf,
    }
    impl Drop for Room {
        fn drop(&mut self) {
            self.desk.stop.store(true, Ordering::Release);
            std::thread::sleep(Duration::from_millis(80));
            let _ = fs::remove_dir_all(&self.folder);
        }
    }

    /// A listener on this computer only, whose library takes everything but a file called "bad".
    fn room() -> Room {
        let folder = std::env::temp_dir().join(format!("ms-phone-{}", connector::nonce().unwrap()));
        fs::create_dir_all(&folder).unwrap();
        let (say, news) = channel();
        let say = Mutex::new(say);
        let (desk, listener) = Desk::new(
            Ipv4Addr::LOCALHOST,
            folder.clone(),
            Box::new(|path| {
                if path.file_stem().is_some_and(|n| n == "bad") {
                    Err("Couldn’t read this picture.".into())
                } else {
                    Ok("7".into())
                }
            }),
            Box::new(move |said| {
                let _ = held(&say).send(said);
            }),
        )
        .unwrap();
        let running = desk.clone();
        std::thread::spawn(move || running.listen(listener));
        Room { desk, news, folder }
    }

    impl Room {
        fn raw(&self, bytes: &[u8]) -> String {
            let mut stream = TcpStream::connect(self.desk.here).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            stream.write_all(bytes).unwrap();
            let mut answer = Vec::new();
            let _ = stream.read_to_end(&mut answer);
            String::from_utf8_lossy(&answer).into_owned()
        }
        fn send(&self, name: &str, extra: &str, body: &[u8]) -> String {
            let here = self.desk.here;
            let mut bytes = format!(
                "POST /{} HTTP/1.1\r\nHost: {here}\r\nOrigin: http://{here}\r\nX-Momentsnip: 1\r\nX-Name: {name}\r\n{extra}Content-Length: {}\r\n\r\n",
                self.desk.token, body.len()
            )
            .into_bytes();
            bytes.extend_from_slice(body);
            self.raw(&bytes)
        }
        fn files(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(&self.folder)
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }
    }

    #[test]
    fn a_picture_arrives_under_its_own_name_and_never_replaces_one() {
        let room = room();
        let page = room.raw(
            format!(
                "GET /{} HTTP/1.1\r\nHost: {}\r\n\r\n",
                room.desk.token, room.desk.here
            )
            .as_bytes(),
        );
        assert!(page.starts_with("HTTP/1.1 200 OK"), "{page}");
        assert!(page.contains("script-src 'nonce-") && !page.contains("{{once}}"));
        assert_eq!(room.news.recv().unwrap(), News::Visited);
        for _ in 0..2 {
            assert!(
                room.send("caf%C3%A9.jpeg", "", PNG)
                    .starts_with("HTTP/1.1 200 OK")
            );
        }
        // The ending is the file's own kind, not what the phone called it.
        assert_eq!(room.files(), ["café (2).png", "café.png"]);
        assert_eq!(fs::read(room.folder.join("café.png")).unwrap(), PNG);
        assert!(room.news.try_iter().any(|n| n
            == News::Added {
                id: "7".into(),
                name: "café.png".into()
            }));
    }

    #[test]
    fn a_stranger_gets_nothing_and_leaves_nothing() {
        let room = room();
        let (here, token) = (room.desk.here, room.desk.token.clone());
        let wrong = "0".repeat(32);
        for (path, host) in [
            (wrong.as_str(), here.to_string()),
            (&token[..31], here.to_string()),
            ("", here.to_string()),
            (&token, "evil.example".into()),
            (&token, format!("127.0.0.1:{}", here.port() ^ 1)),
        ] {
            let answer =
                room.raw(format!("GET /{path} HTTP/1.1\r\nHost: {host}\r\n\r\n").as_bytes());
            assert!(answer.starts_with("HTTP/1.1 404"), "{path} {host}");
            assert!(!answer.contains(&token));
        }
        // None of those counted as the phone.
        assert!(held(&room.desk.phone).is_none());
        let post = |headers: &str| {
            room.raw(format!("POST /{token} HTTP/1.1\r\nHost: {here}\r\nContent-Length: 4\r\n{headers}\r\nabcd").as_bytes())
        };
        for headers in [
            "",
            "Origin: http://evil.example\r\nX-Momentsnip: 1\r\n",
            "Origin: null\r\nX-Momentsnip: 1\r\n",
            "X-Momentsnip: 1\r\nX-Momentsnip: 1\r\n",
        ] {
            assert!(post(headers).starts_with("HTTP/1.1 403"), "{headers}");
        }
        for nonsense in [
            "PUT / HTTP/1.1\r\n\r\n",
            "GET /\r\n\r\n",
            "\r\n\r\n",
            "GET / HTTP/1.1\r\nno colon\r\n\r\n",
        ] {
            assert!(
                room.raw(nonsense.as_bytes()).starts_with("HTTP/1.1 400"),
                "{nonsense}"
            );
        }
        assert!(room.raw("a".repeat(LONGEST_HEAD * 2).as_bytes()).len() < 1000);
        assert!(room.files().is_empty());
        assert_eq!(room.news.try_iter().count(), 0);
    }

    #[test]
    fn a_card_closed_early_never_starts_listening() {
        let phone = Phone::default();
        let visit = || Visit(Arc::default());
        let late = phone.stop();
        phone.stop(); // Closed before the code was ready.
        assert!(!phone.start(late, visit()));
        let (first, second) = (phone.stop(), phone.stop());
        let open = visit();
        let stopped = open.0.clone();
        assert!(phone.start(second, open));
        assert!(!phone.start(first, visit())); // The slower of two doesn't end the newer one.
        assert!(!stopped.load(Ordering::Acquire));
        phone.stop();
        assert!(stopped.load(Ordering::Acquire));
    }

    #[test]
    fn the_first_phone_is_the_only_one() {
        let room = room();
        let (first, second) = (
            "192.168.1.8".parse().unwrap(),
            "192.168.1.9".parse().unwrap(),
        );
        assert!(room.desk.is_the_phone(first));
        assert!(!room.desk.is_the_phone(second));
        assert!(room.desk.is_the_phone(first));
        // This computer isn't that phone either, even with the right address.
        let answer = room.send("a.png", "", PNG);
        assert!(answer.starts_with("HTTP/1.1 404"));
        assert!(room.files().is_empty());
    }

    #[test]
    fn files_that_do_not_belong_say_why_and_are_not_kept() {
        let room = room();
        for (name, body, why) in [
            ("a.png", &b"MZ this is a program"[..], "PNG, JPG"),
            ("a.svg", b"<svg onload=alert(1)>", "PNG, JPG"),
            ("a.jpg", b"\0\0\0\x18ftypheic\0\0\0\0", "HEIC"),
            ("a.gif", b"GIF87a\0\0\0\0\0\0\0\0\0\0", "old kind"),
            ("a.jpg", b"", "empty"),
            ("a.jpg", b"\xff\xd8", "PNG, JPG"),
            ("bad.png", PNG, "read this picture"),
        ] {
            let answer = room.send(name, "", body);
            assert!(
                answer.starts_with("HTTP/1.1 422") && answer.contains(why),
                "{name}: {answer}"
            );
        }
        assert!(
            room.send("a.png", "Transfer-Encoding: chunked\r\n", PNG)
                .starts_with("HTTP/1.1 422")
        );
        assert!(
            room.send("a.png", "Content-Length: 5\r\n", PNG)
                .starts_with("HTTP/1.1 422")
        );
        // Too big is turned down from the headers, before it is sent.
        let (here, token) = (room.desk.here, &room.desk.token);
        let huge = |head: &[u8], length: u64| {
            let mut bytes = format!("POST /{token} HTTP/1.1\r\nHost: {here}\r\nX-Momentsnip: 1\r\nContent-Length: {length}\r\n\r\n").into_bytes();
            bytes.extend_from_slice(head);
            let mut stream = TcpStream::connect(here).unwrap();
            stream.write_all(&bytes).unwrap();
            let mut answer = [0u8; 2048];
            let n = stream.read(&mut answer).unwrap();
            let mut answer = answer[..n].to_vec();
            drop(stream.read_to_end(&mut answer));
            String::from_utf8_lossy(&answer).into_owned()
        };
        assert!(huge(PNG, photo::MAX_BYTES + 1).contains("over 64 MB"));
        assert!(huge(b"\0\0\0\x18ftypisom\0\0\0\0", LONGEST_VIDEO + 1).contains("over 2 GB"));
        assert!(room.files().is_empty(), "{:?}", room.files());
    }

    #[test]
    fn a_refused_file_can_finish_leaving_before_the_reason_is_read() {
        let room = room();
        let mut stream = TcpStream::connect(room.desk.here).unwrap();
        let length = 12 * 1024 * 1024;
        stream
            .write_all(format!("POST /{} HTTP/1.1\r\nHost: {}\r\nX-Momentsnip: 1\r\nContent-Length: {length}\r\n\r\n", room.desk.token, room.desk.here).as_bytes())
            .unwrap();
        // Slow, with a pause longer than one read waits.
        for part in 0..12 {
            stream.write_all(&vec![b'x'; length / 12]).unwrap();
            std::thread::sleep(Duration::from_millis(if part == 5 { 1500 } else { 200 }));
        }
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        assert!(answer.contains("PNG, JPG"), "{answer}");
    }

    #[test]
    fn knocking_without_the_address_leaves_room_for_the_phone() {
        let room = room();
        let idle: Vec<_> = (0..12)
            .map(|_| TcpStream::connect(room.desk.here).unwrap())
            .collect();
        std::thread::sleep(Duration::from_millis(1200));
        assert_eq!(held(&room.desk.unproven).len(), MOST_UNPROVEN);
        assert_eq!(room.desk.busy.load(Ordering::Acquire), MOST_UNPROVEN);
        drop(idle);
        let start = Instant::now();
        while !held(&room.desk.unproven).is_empty() && start.elapsed() < Duration::from_secs(6) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(room.send("a.png", "", PNG).starts_with("HTTP/1.1 200"));
    }

    #[test]
    fn half_a_file_is_cleared_when_the_card_closes() {
        let room = room();
        let mut stream = TcpStream::connect(room.desk.here).unwrap();
        stream
            .write_all(format!("POST /{} HTTP/1.1\r\nHost: {}\r\nX-Momentsnip: 1\r\nContent-Length: 9000\r\n\r\n", room.desk.token, room.desk.here).as_bytes())
            .unwrap();
        stream.write_all(PNG).unwrap();
        let start = Instant::now();
        while room.files().is_empty() && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(room.files()[0].ends_with(".part"));
        room.desk.stop.store(true, Ordering::Release);
        let start = Instant::now();
        while !room.files().is_empty() && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(room.files().is_empty());
        std::thread::sleep(Duration::from_millis(100));
        assert!(TcpStream::connect_timeout(&room.desk.here, Duration::from_millis(500)).is_err());
    }

    #[test]
    fn names_from_a_phone_are_made_safe() {
        for (sent, name) in [
            ("IMG_0042.HEIC", "IMG_0042"),
            ("image.jpg", "From phone"),
            ("", "From phone"),
            ("..%2F..%2FWindows%2Fevil.png", "evil"),
            ("C%3A%5Ctemp%5Cx.png", "x"),
            ("con.png", "From phone"),
            ("a%00b%3Ac.png", "a b c"),
            ("%E2%80%AEgnp.exe.png", "gnp.exe"),
            ("100%.png", "100%"),
            ("...", "From phone"),
        ] {
            assert_eq!(tidy(sent), name, "{sent}");
        }
        assert_eq!(tidy(&"x".repeat(500)).len(), 80);
    }

    #[test]
    fn only_our_own_leftovers_are_swept() {
        let room = room();
        let ours = format!("{}{}{}", PART.0, "a".repeat(32), PART.1);
        for name in [ours.as_str(), "momentsnip-phone-holiday.part", "mine.png"] {
            fs::write(room.folder.join(name), "x").unwrap();
        }
        let busy = room.folder.join(&ours);
        let writing = File::options().write(true).open(&busy).unwrap();
        sweep(&room.folder);
        assert!(busy.exists(), "A file still being written stays");
        drop(writing);
        sweep(&room.folder);
        assert_eq!(room.files(), ["mine.png", "momentsnip-phone-holiday.part"]);
    }
}

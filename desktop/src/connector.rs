//! Windows-only mailbox. The Desktop owns the offer handle and the ID mapping.
//! Neither the private token nor a library ID crosses the process boundary.
use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const TTL: u64 = 600_000;
const ERROR: &str = "Assistant offer unavailable.";
const INVALID: io::ErrorKind = io::ErrorKind::InvalidData;

#[cfg(windows)]
pub(crate) fn nonce() -> io::Result<String> {
    #[link(name = "bcrypt")]
    unsafe extern "system" {
        fn BCryptGenRandom(provider: usize, buf: *mut u8, len: u32, flags: u32) -> i32;
    }
    let mut bytes = [0u8; 16];
    // System-preferred CNG provider. The buffer is writable for exactly 16 bytes.
    if unsafe { BCryptGenRandom(0, bytes.as_mut_ptr(), 16, 2) } != 0 {
        return Err(INVALID.into());
    }
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}
#[cfg(not(windows))]
pub(crate) fn nonce() -> io::Result<String> {
    Err(INVALID.into())
}

fn now() -> io::Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| INVALID)?
        .as_millis() as u64)
}

struct Mailbox {
    dir: PathBuf,
    _lock: File,
    _dirs: Vec<File>,
}

#[cfg(windows)]
pub(crate) fn open_options() -> OpenOptions {
    use std::os::windows::fs::OpenOptionsExt;
    let mut o = OpenOptions::new();
    o.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    o
}
#[cfg(not(windows))]
pub(crate) fn open_options() -> OpenOptions {
    OpenOptions::new()
}

pub(crate) fn check(file: &File, directory: bool) -> io::Result<()> {
    let meta = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(INVALID.into());
        }
    }
    if (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
        return Err(INVALID.into());
    }
    Ok(())
}

#[cfg(windows)]
fn mailbox() -> io::Result<Mailbox> {
    use std::{
        os::windows::fs::OpenOptionsExt,
        path::{Component, Prefix},
    };
    let root = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(INVALID)?);
    let mut parts = root.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return Err(INVALID.into());
    };
    if !matches!(prefix.kind(), Prefix::Disk(_)) || parts.next() != Some(Component::RootDir) {
        return Err(INVALID.into());
    }
    let mut dir = PathBuf::from(prefix.as_os_str());
    dir.push(r"\");
    let mut dirs = vec![];
    // Pin each ancestor against rename, including junctions above the app directory.
    for (part, create) in parts.map(|c| (c, false)).chain(
        Path::new("com.momentsnip.trim/assistant-v1")
            .components()
            .map(|c| (c, true)),
    ) {
        let Component::Normal(name) = part else {
            return Err(INVALID.into());
        };
        dir.push(name);
        if create
            && let Err(e) = fs::create_dir(&dir)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e);
        }
        let f = open_options()
            .access_mode(0x80)
            .share_mode(3)
            .custom_flags(0x02200000)
            .open(&dir)?;
        check(&f, true)?;
        dirs.push(f);
    }
    let lock = open_options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(3)
        .open(dir.join("mailbox.lock"))?;
    check(&lock, false)?;
    lock.try_lock().map_err(io::Error::from)?;
    Ok(Mailbox {
        dir,
        _lock: lock,
        _dirs: dirs,
    })
}
#[cfg(not(windows))]
fn mailbox() -> io::Result<Mailbox> {
    Err(INVALID.into())
}

fn read(path: &Path) -> io::Result<Value> {
    let file = open_options().read(true).open(path)?;
    check(&file, false)?;
    let mut data = vec![];
    file.take(513).read_to_end(&mut data)?;
    if data.len() > 512 {
        return Err(INVALID.into());
    }
    Ok(serde_json::from_slice(&data)?)
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(_) => {
            check(&open_options().read(true).open(path)?, false)?;
            fs::remove_file(path)
        }
    }
}

fn valid(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit())
}

struct Active {
    token: String,
    id: String,
    metadata: Value,
    start: Instant,
    _handle: File,
}
static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

fn publish(id: &str, duration_ms: u64, width: u32, height: u32) -> io::Result<String> {
    let mut active = ACTIVE.lock().map_err(|_| INVALID)?;
    let m = mailbox()?;
    let token = nonce()?;
    let metadata = json!({"offerId":nonce()?,"durationMs":duration_ms,"width":width,"height":height,"expiresAtMs":now()?+TTL});
    active.take();

    let mut options = open_options();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_DELETE_ON_CLOSE ties publication to Desktop lifetime.
        options.custom_flags(0x04200000).share_mode(5);
    }
    let mut file = options
        .write(true)
        .create_new(true)
        .open(m.dir.join("offer.json"))?;
    // Only the process that acquired the single offer slot can retire orphaned requests.
    remove(&m.dir.join("request.json"))?;
    file.write_all(metadata.to_string().as_bytes())?;
    *active = Some(Active {
        token: token.clone(),
        id: id.into(),
        metadata,
        start: Instant::now(),
        _handle: file,
    });
    Ok(token)
}

pub fn offer(id: &str, duration_ms: u64, width: u32, height: u32) -> Result<String, String> {
    publish(id, duration_ms, width, height).map_err(|_| ERROR.into())
}

fn live(m: &Mailbox) -> io::Result<Value> {
    let v = read(&m.dir.join("offer.json"))?;
    let remaining = v["expiresAtMs"]
        .as_u64()
        .ok_or(INVALID)?
        .saturating_sub(now()?);
    if !(1..=TTL).contains(&remaining)
        || !v["offerId"].as_str().is_some_and(valid)
        || !["durationMs", "width", "height"]
            .iter()
            .all(|key| v[*key].is_u64())
        || v.as_object().is_none_or(|obj| obj.len() != 5)
    {
        return Err(INVALID.into());
    }
    Ok(v)
}

#[allow(dead_code)] // Used by the stdio binary only.
pub fn inspect() -> io::Result<Value> {
    live(&mailbox()?)
}

#[allow(dead_code)] // Used by the stdio binary only.
pub fn request(offer_id: &str) -> io::Result<()> {
    let m = mailbox()?;
    if live(&m)?["offerId"] != offer_id {
        return Err(INVALID.into());
    }
    let data = json!({"offerId":offer_id,"requestId":nonce()?});
    let mut f = open_options()
        .write(true)
        .create_new(true)
        .open(m.dir.join("request.json"))?;
    f.write_all(data.to_string().as_bytes())
}

fn finish(token: &str, cancel: bool) -> io::Result<Option<String>> {
    let mut state = ACTIVE.lock().map_err(|_| INVALID)?;
    let Some(a) = state.as_ref().filter(|a| a.token == token) else {
        return Ok(None);
    };
    if cancel
        || a.start.elapsed() >= Duration::from_millis(TTL)
        || a.metadata["expiresAtMs"].as_u64().unwrap_or(0) <= now()?
    {
        // Revoke the in-memory capability even if the mailbox is busy.
        let mailbox = mailbox();
        state.take();
        remove(&mailbox?.dir.join("request.json"))?;
        return Ok(None);
    }
    let m = mailbox()?;
    let path = m.dir.join("request.json");
    if live(&m)? != a.metadata {
        return Err(INVALID.into());
    }
    let req = match read(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        v => v?,
    };
    if req["offerId"] != a.metadata["offerId"]
        || !req["requestId"].as_str().is_some_and(valid)
        || req.as_object().is_none_or(|obj| obj.len() != 2)
    {
        return Err(INVALID.into());
    }
    remove(&path)?;
    Ok(state.take().map(|a| a.id))
}

pub fn take_request(token: &str) -> Result<Option<String>, String> {
    finish(token, false).map_err(|_| ERROR.into())
}
pub fn revoke(token: &str) -> Result<(), String> {
    finish(token, true).map(|_| ()).map_err(|_| ERROR.into())
}

//! Work in progress: playing copies, prepared recordings and half-written saves.
//!
//! Each job gets one folder of its own. A lock file inside stays open for as long
//! as the job lives, and Windows lets go of it when the app ends for any reason.
//! So a folder whose lock can be taken was left by a crash, and one whose lock
//! can't be taken belongs to a running copy. Playing copies live in one folder
//! under the app's own data. A save works beside its destination, and leaves a
//! note in the app's folder until it is done, so the next start can find it.
use super::*;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};

const LOCK: &str = "owner.lock";
const NOTE: &str = "place";
/// Where yt-dlp unpacks itself. The only folder a job may have inside its own.
const UNPACKED: &str = "clip.unpacked";
/// Folders from versions without a lock file. Only age can tell those apart.
const UNLOCKED_AGE: Duration = Duration::from_secs(3600);
const UNLOCKED_AGE_AT_START: Duration = Duration::from_secs(24 * 3600);
const NO_ROOM: &str = "Couldn’t start saving. Check that the folder has free space and that you can save files there.";

pub struct Staging {
    folder: PathBuf,
    /// The folder itself, open so nothing can take its place. See `hold`.
    held: Option<fs::File>,
    lock: Option<fs::File>,
    note: Option<PathBuf>,
    _open: Open,
}

/// How many jobs still have a folder.
static OPEN: AtomicUsize = AtomicUsize::new(0);

struct Open;

impl Open {
    fn new() -> Self {
        OPEN.fetch_add(1, Ordering::AcqRel);
        Self
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        OPEN.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Lets stopped jobs clear their folders before the app ends, but not for long.
/// What is still there after `limit` goes at the next start.
pub fn settle(limit: Duration) {
    let clock = Instant::now();
    while OPEN.load(Ordering::Acquire) > 0 && clock.elapsed() < limit {
        thread::sleep(Duration::from_millis(20));
    }
}

/// yt-dlp unpacks about 30 MB each time it starts, and leaves it behind when it
/// is stopped. So it does that in a job folder, which is cleared like the rest.
/// Keep the answer until the program has ended.
pub(super) fn unpack_here(cmd: &mut Command) -> Result<Staging> {
    let job = Staging::new(&root()?)?;
    let dir = job.folder.join(UNPACKED);
    fs::create_dir(&dir).map_err(|_| NO_ROOM)?;
    cmd.env("TEMP", &dir).env("TMP", &dir);
    Ok(job)
}

/// The one folder that holds playing copies. Made on first use.
pub fn root() -> Result<PathBuf> {
    const ERROR: &str =
        "Couldn’t use Momentsnip’s temporary folder. Check the free space, then try again.";
    #[cfg(not(test))]
    let dir = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or(ERROR)?)
        .join("Momentsnip")
        .join("Temp");
    #[cfg(test)]
    let dir = env::temp_dir().join("momentsnip-test-scratch");
    if !disk::local(&dir) {
        return Err(ERROR.into());
    }
    fs::create_dir_all(&dir).map_err(|_| ERROR)?;
    if !real_folder(&dir) {
        return Err(ERROR.into());
    }
    Ok(dir)
}

/// Not a link or a junction to somewhere else.
fn real_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_dir())
}

fn ours(name: &str) -> bool {
    name.strip_prefix(".momentsnip-")
        .is_some_and(|id| id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit()))
}

const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const REPARSE_POINT: u32 = 0x400;

/// Opens a folder, never through a link, so that until this is closed nobody can
/// move it away or put a link in its place. A folder people save to may be one
/// that other accounts on the computer can change.
fn hold(folder: &Path) -> std::io::Result<fs::File> {
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const SHARE_READ_WRITE: u32 = 3;
    let open = fs::OpenOptions::new()
        .read(true)
        .share_mode(SHARE_READ_WRITE)
        .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT)
        .open(folder)?;
    let meta = open.metadata()?;
    if !meta.is_dir() || meta.file_attributes() & REPARSE_POINT != 0 {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    Ok(open)
}

/// Opens a file only if nobody else has it open, and never through a link.
fn alone(path: &Path) -> std::io::Result<fs::File> {
    let file = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.file_attributes() & REPARSE_POINT != 0 {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

/// Locks a held folder. Windows only turns an empty folder into a link, so with a
/// lock inside it stays the folder it was, and nobody else can take the lock out.
fn lock_in(held: &fs::File, folder: &Path) -> std::io::Result<fs::File> {
    let path = folder.join(LOCK);
    let new = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(0)
        .open(&path);
    let made = new.is_ok();
    let lock = new.or_else(|_| alone(&path))?;
    if held.metadata()?.file_attributes() & REPARSE_POINT != 0 {
        // It became one just before. What it leads to is somebody else's.
        drop(lock);
        if made {
            let _ = fs::remove_file(&path);
        }
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    Ok(lock)
}

impl Staging {
    pub(super) fn new(dir: &Path) -> Result<Self> {
        clear_abandoned(dir, UNLOCKED_AGE);
        let name = format!(".momentsnip-{:016x}", RandomState::new().hash_one("export"));
        // The app's own folder is always looked through, so only a job that
        // works somewhere else needs a note.
        let note = root()
            .ok()
            .filter(|root| dir != root.as_path())
            .map(|root| root.join(format!("{name}.{NOTE}")));
        let folder = dir.join(name);
        // The note comes first. Without it a crash right here would be missed.
        if let (Some(note), Some(path)) = (&note, folder.to_str()) {
            let _ = fs::write(note, path);
        }
        if fs::create_dir(&folder).is_err() {
            if let Some(note) = &note {
                let _ = fs::remove_file(note);
            }
            return Err(NO_ROOM.into());
        }
        let mut stage = Self {
            folder,
            held: None,
            lock: None,
            note,
            _open: Open::new(),
        };
        let held = hold(&stage.folder).map_err(|_| NO_ROOM)?;
        stage.lock = Some(lock_in(&held, &stage.folder).map_err(|_| NO_ROOM)?);
        stage.held = Some(held);
        Ok(stage)
    }

    pub(super) fn folder(&self) -> &Path {
        &self.folder
    }

    pub(super) fn file(&self) -> PathBuf {
        self.folder.join("clip.mp4")
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        for wait in [0, 100, 400] {
            // A process that was just ended can hold its file for a moment.
            thread::sleep(Duration::from_millis(wait));
            if self.held.is_none() {
                self.held = hold(&self.folder).ok();
            }
            if let (Some(held), None) = (&self.held, &self.lock) {
                self.lock = lock_in(held, &self.folder).ok();
            }
            if self.held.is_some() && self.lock.is_some() {
                empty(&self.folder);
                // The lock goes last, so a folder that can't be emptied yet still
                // has one, and the next start can finish the job.
                if only_the_lock(&self.folder) {
                    self.lock = None;
                    let _ = fs::remove_file(self.folder.join(LOCK));
                    // Windows won't remove a folder that is held. This one is
                    // empty now, and removing a link leaves what it leads to.
                    self.held = None;
                    let _ = fs::remove_dir(&self.folder);
                }
            }
            if fs::symlink_metadata(&self.folder)
                .is_err_and(|why| why.kind() == std::io::ErrorKind::NotFound)
            {
                if let Some(note) = &self.note {
                    let _ = fs::remove_file(note);
                }
                break;
            }
        }
    }
}

/// Everything a job writes in its own folder starts with `clip.`, including the
/// separate picture, sound and pieces a stopped download leaves behind.
/// Anything else isn't ours, so it and the folder stay.
fn empty(folder: &Path) {
    let unpacked = folder.join(UNPACKED);
    if real_folder(&unpacked) {
        // This removes a link inside it, never what the link points at.
        let _ = fs::remove_dir_all(&unpacked);
    }
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with("clip.")
            && entry.file_type().is_ok_and(|kind| kind.is_file())
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn only_the_lock(folder: &Path) -> bool {
    fs::read_dir(folder).is_ok_and(|mut files| {
        files.all(|file| file.is_ok_and(|file| file.file_name().to_str() == Some(LOCK)))
    })
}

/// Clears one job folder if its app is gone. `unlocked` is how old a folder
/// without a lock must be. Does nothing to anything the app can't prove it made.
fn clear(folder: &Path, unlocked: Duration) {
    if !folder
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(ours)
    {
        return;
    }
    let Ok(held) = hold(folder) else { return };
    match alone(&folder.join(LOCK)) {
        // Taken again below, with a look at the folder itself.
        Ok(_) => {}
        Err(why) if why.kind() == std::io::ErrorKind::NotFound => {
            let old = |meta: fs::Metadata| {
                meta.modified()
                    .ok()
                    .and_then(|time| time.elapsed().ok())
                    .is_some_and(|since| since >= unlocked)
            };
            let idle = fs::symlink_metadata(folder).is_ok_and(old)
                && fs::read_dir(folder).is_ok_and(|mut files| {
                    files.all(|file| {
                        file.is_ok_and(|file| {
                            file.metadata().is_ok_and(old) && alone(&file.path()).is_ok()
                        })
                    })
                });
            if !idle {
                return;
            }
        }
        // A running copy has it.
        Err(_) => return,
    }
    let Ok(lock) = lock_in(&held, folder) else {
        return;
    };
    drop(Staging {
        folder: folder.to_owned(),
        held: Some(held),
        lock: Some(lock),
        note: None,
        _open: Open::new(),
    });
}

/// A crash or a power cut leaves an unfinished save behind. Remove it the next
/// time something is saved in the same folder.
fn clear_abandoned(dir: &Path, unlocked: Duration) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        clear(&entry.path(), unlocked);
    }
}

/// Runs once at start, in the background.
pub fn sweep() {
    if let Ok(root) = root() {
        sweep_in(&root);
    }
    // Versions before this one kept playing copies in the shared temporary folder.
    let shared = env::temp_dir();
    if disk::local(&shared) {
        clear_abandoned(&shared, UNLOCKED_AGE_AT_START);
    }
}

fn sweep_in(root: &Path) {
    clear_abandoned(root, UNLOCKED_AGE);
    for entry in fs::read_dir(root).into_iter().flatten().flatten() {
        let note = entry.path();
        let name = entry.file_name();
        let Some(job) = name
            .to_str()
            .and_then(|name| name.strip_suffix(NOTE)?.strip_suffix('.'))
            .filter(|job| ours(job))
        else {
            continue;
        };
        if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let mut place = String::new();
        let read = fs::File::open(&note)
            .and_then(|file| file.take(64 * 1024).read_to_string(&mut place))
            .is_ok();
        let place = PathBuf::from(place);
        // Its last part must be the same random name, so a changed note can't
        // point at anything but a job folder.
        let known = read && place.file_name().and_then(|n| n.to_str()) == Some(job);
        if known {
            if !disk::local(&place) || !place.parent().is_some_and(Path::is_dir) {
                // An unplugged drive. Keep the note for a later start.
                continue;
            }
            clear(&place, UNLOCKED_AGE);
        }
        if !known || !place.exists() {
            let _ = fs::remove_file(&note);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let dir = env::temp_dir().join(format!(
                "ms-scratch-{name}-{:x}",
                RandomState::new().hash_one("s")
            ));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
        fn job(&self, name: &str, files: &[&str]) -> PathBuf {
            let dir = self.0.join(name);
            fs::create_dir(&dir).unwrap();
            for file in files {
                fs::write(dir.join(file), b"part").unwrap();
            }
            dir
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_folder_from_before_locks_goes_only_when_it_is_old() {
        let tmp = Dir::new("old");
        let left = tmp.job(".momentsnip-0123456789abcdef", &["clip.mp4"]);
        let other = tmp.job(".momentsnip-0123456789abcdee", &["notes.txt"]);
        let named = tmp.job(".momentsnip-mine", &["clip.mp4"]);
        clear_abandoned(&tmp.0, UNLOCKED_AGE);
        assert!(left.exists());
        let open = fs::File::open(left.join("clip.mp4")).unwrap();
        clear_abandoned(&tmp.0, Duration::ZERO);
        assert!(left.join("clip.mp4").exists(), "another app has it open");
        drop(open);
        clear_abandoned(&tmp.0, Duration::ZERO);
        assert!(!left.exists() && other.join("notes.txt").exists() && named.exists());
    }

    #[test]
    fn a_live_job_is_left_alone_and_a_dead_one_is_not() {
        let tmp = Dir::new("lock");
        let live = Staging::new(&tmp.0).unwrap();
        fs::write(live.file(), b"mine").unwrap();
        let dead = tmp.job(
            ".momentsnip-0123456789abcdef",
            &[LOCK, "clip.mp4", "clip.f137.mp4.part"],
        );
        clear_abandoned(&tmp.0, UNLOCKED_AGE);
        assert!(live.file().exists() && !dead.exists());
        let folder = live.folder().to_owned();
        let note = root().unwrap().join(format!(
            "{}.{NOTE}",
            folder.file_name().unwrap().to_str().unwrap()
        ));
        assert!(note.exists());
        drop(live);
        assert!(!folder.exists() && !note.exists());
    }

    #[test]
    fn links_and_other_peoples_files_are_never_followed() {
        let tmp = Dir::new("links");
        let precious = tmp.job("Videos", &["clip.mp4", LOCK]);
        let link = |at: &Path| {
            let made = Command::new("cmd.exe")
                .args(["/c", "mklink", "/J"])
                .arg(at)
                .arg(&precious)
                .stdout(Stdio::null())
                .status()
                .unwrap();
            assert!(made.success());
        };
        link(&tmp.0.join(".momentsnip-0123456789abcdef"));
        let holds = tmp.job(
            ".momentsnip-0123456789abcdee",
            &[LOCK, "clip.mp4", "mine.txt"],
        );
        link(&holds.join("clip.d"));
        // One link inside the folder yt-dlp unpacks to, and one in its place.
        let ran = tmp.job(".momentsnip-0123456789abcded", &[LOCK]);
        fs::create_dir_all(ran.join(UNPACKED).join("_MEI1/lib")).unwrap();
        fs::write(ran.join(UNPACKED).join("_MEI1/lib/part.dll"), b"part").unwrap();
        link(&ran.join(UNPACKED).join("_MEI1").join("link"));
        let swapped = tmp.job(".momentsnip-0123456789abcdec", &[LOCK]);
        link(&swapped.join(UNPACKED));
        sweep_in(&tmp.0);
        assert!(!ran.exists() && swapped.join(UNPACKED).exists());
        assert!(precious.join("clip.mp4").exists() && precious.join(LOCK).exists());
        assert!(holds.join("mine.txt").exists() && holds.join("clip.d").exists());
        assert!(!holds.join("clip.mp4").exists());
        fs::remove_dir(holds.join("clip.d")).unwrap();
        fs::remove_dir(swapped.join(UNPACKED)).unwrap();
        fs::remove_dir(tmp.0.join(".momentsnip-0123456789abcdef")).unwrap();
    }

    /// Whoever can change the folder somebody saves to could otherwise wait for
    /// the first pass, then put a link to that person's own files in its place.
    #[test]
    fn a_job_folder_can_not_be_swapped_while_it_is_cleared() {
        let tmp = Dir::new("swap");
        // The second file isn't ours, so clearing tries three times, over 500 ms.
        let left = tmp.job(".momentsnip-0123456789abcdef", &["clip.mp4", "keep.txt"]);
        let (folder, clock) = (left.clone(), Instant::now());
        let clearing = thread::spawn(move || clear(&folder, Duration::ZERO));
        while left.join("clip.mp4").exists() {
            assert!(clock.elapsed() < Duration::from_secs(10));
        }
        let moved = tmp.0.join("moved");
        while fs::rename(&left, &moved).is_err() {
            assert!(clock.elapsed() < Duration::from_secs(10));
            thread::sleep(Duration::from_millis(5));
        }
        assert!(clock.elapsed() >= Duration::from_millis(500));
        clearing.join().unwrap();
        assert!(moved.join("keep.txt").exists());

        let live = Staging::new(&tmp.0).unwrap();
        assert!(fs::rename(live.folder(), tmp.0.join("live")).is_err());
    }

    /// Turns an existing folder into a junction, as another account could.
    fn turn_into_a_link(folder: &Path, target: &Path) -> bool {
        use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn DeviceIoControl(
                file: *mut std::ffi::c_void,
                code: u32,
                input: *const u8,
                input_len: u32,
                output: *mut u8,
                output_len: u32,
                written: *mut u32,
                overlapped: *mut u8,
            ) -> i32;
        }
        const SET_REPARSE_POINT: u32 = 0x0009_00A4;
        const MOUNT_POINT: u32 = 0xA000_0003;
        const WRITE_ATTRIBUTES: u32 = 0x100;
        let name: Vec<u8> = std::ffi::OsString::from(format!("\\??\\{}", target.display()))
            .encode_wide()
            .flat_map(u16::to_le_bytes)
            .collect();
        let len = name.len() as u16;
        let mut data = MOUNT_POINT.to_le_bytes().to_vec();
        for n in [len + 12, 0, 0, len, len + 2, 0] {
            data.extend(n.to_le_bytes());
        }
        data.extend(name);
        data.extend([0; 4]);
        let open = fs::OpenOptions::new()
            .access_mode(WRITE_ATTRIBUTES)
            .custom_flags(0x0200_0000 | OPEN_REPARSE_POINT)
            .open(folder)
            .unwrap();
        let mut written = 0;
        unsafe {
            DeviceIoControl(
                open.as_raw_handle().cast(),
                SET_REPARSE_POINT,
                data.as_ptr(),
                data.len() as u32,
                std::ptr::null_mut(),
                0,
                &mut written,
                std::ptr::null_mut(),
            ) != 0
        }
    }

    #[test]
    fn a_held_folder_can_not_be_turned_into_a_link_once_it_is_locked() {
        let tmp = Dir::new("turned");
        let precious = tmp.job("Videos", &["clip.mp4"]);
        let empty = tmp.job(".momentsnip-0123456789abcdef", &[]);
        let held = hold(&empty).unwrap();
        // Holding alone doesn't stop it, which is why the lock comes first.
        assert!(turn_into_a_link(&empty, &precious));
        assert!(empty.join("clip.mp4").exists());
        assert!(lock_in(&held, &empty).is_err());
        assert!(!precious.join(LOCK).exists());
        drop(Staging {
            folder: empty.clone(),
            held: Some(held),
            lock: None,
            note: None,
            _open: Open::new(),
        });
        assert!(precious.join("clip.mp4").exists());

        let live = Staging::new(&tmp.0).unwrap();
        assert!(!turn_into_a_link(live.folder(), &precious));
        let _ = fs::remove_dir(&empty);
    }

    #[test]
    fn a_folder_that_became_a_link_is_not_cleared() {
        let tmp = Dir::new("became");
        let precious = tmp.job("Videos", &["clip.mp4", LOCK]);
        let folder = tmp.0.join(".momentsnip-0123456789abcdef");
        let made = Command::new("cmd.exe")
            .args(["/c", "mklink", "/J"])
            .arg(&folder)
            .arg(&precious)
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(made.success());
        drop(Staging {
            folder: folder.clone(),
            held: None,
            lock: None,
            note: None,
            _open: Open::new(),
        });
        assert!(precious.join("clip.mp4").exists() && precious.join(LOCK).exists());
        fs::remove_dir(&folder).unwrap();
    }

    #[test]
    fn a_changed_note_can_not_point_anywhere_else() {
        let tmp = Dir::new("notes");
        let videos = tmp.job("Videos", &["clip.mp4"]);
        let theirs = tmp.job(".momentsnip-00000000000000aa", &["clip.mp4"]);
        let note = tmp.0.join(".momentsnip-0123456789abcdef.place");
        for wrong in [&videos, &theirs] {
            fs::write(&note, wrong.to_str().unwrap()).unwrap();
            sweep_in(&tmp.0);
            assert!(wrong.join("clip.mp4").exists() && !note.exists());
        }
    }

    /// Started again by the test below, as a separate app that never gets to
    /// clean up after itself.
    #[test]
    fn helper_that_is_killed() {
        let Some(dir) = env::var_os("MS_TEST_SCRATCH") else {
            return;
        };
        let root = PathBuf::from(&dir).join("app");
        let play = Staging::new(&root).unwrap();
        let save = Staging::new(&PathBuf::from(&dir).join("Videos")).unwrap();
        for job in [&play, &save] {
            fs::write(job.file(), b"private footage").unwrap();
        }
        // The note lands in the test root, so copy it where the parent looks.
        let note = save.note.clone().unwrap();
        fs::copy(&note, root.join(note.file_name().unwrap())).unwrap();
        let _ = fs::remove_file(&note);
        println!("ready");
        std::io::stdout().flush().unwrap();
        thread::sleep(Duration::from_secs(60));
    }

    #[test]
    fn a_killed_app_leaves_nothing_after_the_next_start() {
        let tmp = Dir::new("kill");
        let (root, videos) = (tmp.0.join("app"), tmp.0.join("Videos"));
        fs::create_dir(&root).unwrap();
        fs::create_dir(&videos).unwrap();
        fs::write(videos.join("holiday.mp4"), b"theirs").unwrap();
        let mut app = Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "engine::scratch::tests::helper_that_is_killed",
                "--nocapture",
            ])
            .env("MS_TEST_SCRATCH", &tmp.0)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(app.stdout.take().unwrap()).lines();
        assert!(lines.any(|line| line.unwrap().contains("ready")));
        let jobs = |dir: &Path| {
            fs::read_dir(dir)
                .unwrap()
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with(".momentsnip-"))
                .count()
        };
        // While it runs, a second copy starting up touches nothing.
        sweep_in(&root);
        assert_eq!((jobs(&root), jobs(&videos)), (2, 1));
        app.kill().unwrap();
        app.wait().unwrap();
        assert_eq!((jobs(&root), jobs(&videos)), (2, 1), "nothing tidied up");
        sweep_in(&root);
        assert_eq!((jobs(&root), jobs(&videos)), (0, 0));
        assert!(videos.join("holiday.mp4").exists());
    }
}

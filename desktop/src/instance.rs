//! One local trimmer per Windows logon, desktop and installation. A second launch
//! forwards a single message. Never use a URL, a port or an on-disk inbox.
use crate::{Shared, bridge, lock};
use std::{
    collections::hash_map::DefaultHasher,
    ffi::c_void,
    fs::{File, OpenOptions},
    hash::{Hash, Hasher},
    io::{self, Read, Write},
    os::windows::{
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

type Handle = RawHandle;
const ERROR_PIPE_CONNECTED: i32 = 535;
const ERROR_NO_DATA: i32 = 232;
const ERROR_PIPE_BUSY: i32 = 231;
const MAX: usize = 4096;
const FOCUS: &[u8] = &[0];
const EDITOR: &[u8] = &[1];
const LIBRARY: &[u8] = &[2];

pub fn editor_requested(mut args: impl Iterator<Item = std::ffi::OsString>) -> bool {
    args.next().as_deref() == Some(std::ffi::OsStr::new("--tiltup")) && args.next().is_none()
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateNamedPipeW(
        name: *const u16,
        mode: u32,
        pipe: u32,
        instances: u32,
        out_size: u32,
        in_size: u32,
        timeout: u32,
        attrs: *const c_void,
    ) -> Handle;
    fn ConnectNamedPipe(pipe: Handle, overlapped: *mut c_void) -> i32;
    fn DisconnectNamedPipe(pipe: Handle) -> i32;
    fn PeekNamedPipe(
        pipe: Handle,
        buffer: *mut c_void,
        size: u32,
        read: *mut u32,
        available: *mut u32,
        left: *mut u32,
    ) -> i32;
    fn GetNamedPipeServerProcessId(pipe: Handle, pid: *mut u32) -> i32;
    fn GetNamedPipeClientProcessId(pipe: Handle, pid: *mut u32) -> i32;
    fn GetCurrentThreadId() -> u32;
    fn GetCurrentProcessId() -> u32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn QueryFullProcessImageNameW(
        process: Handle,
        flags: u32,
        path: *mut u16,
        len: *mut u32,
    ) -> i32;
}
#[link(name = "advapi32")]
unsafe extern "system" {
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
    fn GetTokenInformation(
        token: Handle,
        class: u32,
        data: *mut c_void,
        size: u32,
        used: *mut u32,
    ) -> i32;
}
#[link(name = "user32")]
unsafe extern "system" {
    fn GetThreadDesktop(id: u32) -> Handle;
    fn GetUserObjectInformationW(
        obj: Handle,
        index: i32,
        buf: *mut c_void,
        size: u32,
        used: *mut u32,
    ) -> i32;
}

#[derive(Hash, PartialEq)]
struct Identity {
    logon: u64,
    image: Vec<u16>,
}

fn identity(pid: u32) -> Option<Identity> {
    // SAFETY: query-only handles are owned immediately, and the buffers are
    // aligned and sized in the units required by each Windows API.
    unsafe {
        let raw = OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if raw.is_null() {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(raw);
        let mut image = vec![0u16; 32768];
        let mut length = image.len() as u32;
        if QueryFullProcessImageNameW(process.as_raw_handle(), 0, image.as_mut_ptr(), &mut length)
            == 0
        {
            return None;
        }
        image.truncate(length as usize);
        let mut raw_token = std::ptr::null_mut();
        if OpenProcessToken(process.as_raw_handle(), 8, &mut raw_token) == 0 {
            return None;
        } // TOKEN_QUERY
        let token = OwnedHandle::from_raw_handle(raw_token);
        // TOKEN_STATISTICS starts with TokenId and AuthenticationId (two LUIDs).
        let mut stats = [0u64; 16];
        let mut used = 0;
        if GetTokenInformation(
            token.as_raw_handle(),
            10,
            stats.as_mut_ptr().cast(),
            size_of_val(&stats) as u32,
            &mut used,
        ) == 0
            || used < 16
        {
            return None;
        }
        Some(Identity {
            logon: stats[1],
            image,
        })
    }
}

fn pipe_name(me: &Identity) -> Option<String> {
    let mut label = [0u16; 512];
    let mut used = 0;
    // SAFETY: the calling thread's desktop is borrowed. Name size is in bytes.
    if unsafe {
        GetUserObjectInformationW(
            GetThreadDesktop(GetCurrentThreadId()),
            2,
            label.as_mut_ptr().cast(),
            size_of_val(&label) as u32,
            &mut used,
        )
    } == 0
    {
        return None;
    }
    let mut key = DefaultHasher::new();
    me.hash(&mut key);
    label.hash(&mut key);
    Some(format!(
        r"\\.\pipe\Momentsnip-review-v1-{:016x}",
        key.finish()
    ))
}

// Both sides check the other end before sending or accepting a selection.
// The pipe name is for discovery only. It is not a secret.
fn peer(pipe: &File, server: bool, me: &Identity) -> bool {
    let mut pid = 0;
    let handle = pipe.as_raw_handle();
    let ok = unsafe {
        if server {
            GetNamedPipeClientProcessId(handle, &mut pid)
        } else {
            GetNamedPipeServerProcessId(handle, &mut pid)
        }
    };
    ok != 0 && identity(pid).as_ref() == Some(me)
}

fn read_message(pipe: &mut File, timeout: Duration) -> Option<Vec<u8>> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let mut available = 0;
        let null = std::ptr::null_mut();
        // Synchronous single-message mode. Read only when data has arrived.
        if unsafe {
            PeekNamedPipe(
                pipe.as_raw_handle(),
                null,
                0,
                null.cast(),
                &mut available,
                null.cast(),
            )
        } == 0
        {
            return None;
        }
        if available != 0 {
            if available as usize > MAX {
                return None;
            }
            let mut bytes = vec![0; available as usize];
            return (pipe.read(&mut bytes).ok()? == bytes.len()).then_some(bytes);
        }
        thread::sleep(Duration::from_millis(15));
    }
    None
}

fn forward(
    name: &str,
    me: &Identity,
    selection: Option<&bridge::Request>,
    editor: bool,
) -> Option<bridge::Answer> {
    let wait = if matches!(selection, Some(bridge::Request::Saved(_))) {
        26
    } else {
        9
    };
    let bytes = match selection {
        Some(data) => serde_json::to_vec(data).ok()?,
        None if editor => EDITOR.to_vec(),
        None => FOCUS.to_vec(),
    };
    send(name, me, &bytes, wait).ok()
}

/// `Err(true)` when no Desktop is running, `Err(false)` when it didn't answer in time.
fn send(name: &str, me: &Identity, bytes: &[u8], wait: u64) -> Result<bridge::Answer, bool> {
    const FILE_NOT_FOUND: i32 = 2;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        // Anonymous quality-of-service prevents server impersonation.
        match OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags(0)
            .open(name)
        {
            Ok(mut pipe) if peer(&pipe, false, me) => {
                if pipe.write(bytes).map_err(|_| false)? != bytes.len() {
                    return Err(false);
                }
                let reply = read_message(&mut pipe, Duration::from_secs(wait)).ok_or(false)?;
                return (reply.len() == 1).then(|| reply[0].into()).ok_or(false);
            }
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(30))
            }
            Err(e) => return Err(e.raw_os_error() == Some(FILE_NOT_FOUND)),
            _ => return Err(false),
        }
    }
}

/// What came of an earlier clip. This never starts Desktop, and it waits here while the
/// person is still choosing, so Chrome doesn't have to start a process a second.
pub fn ask(message: &[u8]) -> bridge::Answer {
    identity(unsafe { GetCurrentProcessId() })
        .and_then(|me| Some((pipe_name(&me)?, me)))
        .map_or(bridge::Answer::No, |(name, me)| {
            follow(&name, &me, message, Duration::from_secs(20))
        })
}

/// The library got something while no window had a part in it. One that is open shows it. This starts nothing.
pub fn library_changed() {
    if let Some(me) = identity(unsafe { GetCurrentProcessId() })
        && let Some(name) = pipe_name(&me)
    {
        let _ = send(&name, &me, LIBRARY, 3);
    }
}

fn follow(name: &str, me: &Identity, message: &[u8], patience: Duration) -> bridge::Answer {
    let start = Instant::now();
    let mut missing: Option<Instant> = None;
    let mut last = bridge::Answer::Busy;
    loop {
        match send(name, me, message, 3) {
            Ok(answer @ (bridge::Answer::Waiting | bridge::Answer::Busy)) => {
                last = answer;
                missing = None;
            }
            Ok(answer) => return answer,
            // Desktop closed, or is only just starting.
            Err(true) => {
                if missing.get_or_insert_with(Instant::now).elapsed() >= Duration::from_secs(2) {
                    return bridge::Answer::No;
                }
            }
            // It is handling something else.
            Err(false) => missing = None,
        }
        if start.elapsed() >= patience {
            return last;
        }
        thread::sleep(Duration::from_millis(400));
    }
}

pub struct Listener(File, Identity);

fn create(name: &str) -> Handle {
    let wide: Vec<_> = name.encode_utf16().chain([0]).collect();
    // Exclusive first instance, duplex, message mode, reject remote clients.
    unsafe {
        CreateNamedPipeW(
            wide.as_ptr(),
            0x80003,
            0x0e,
            1,
            4096,
            4096,
            0,
            std::ptr::null(),
        )
    }
}

pub fn claim(selection: Option<&bridge::Request>, editor: bool) -> Listener {
    let me =
        identity(unsafe { GetCurrentProcessId() }).expect("Could not identify the desktop process");
    let name = pipe_name(&me).expect("Could not identify the Windows desktop");
    let handle = create(&name);
    if handle as isize == -1 {
        let answer = forward(&name, &me, selection, editor).unwrap_or(bridge::Answer::No);
        if selection.is_some() {
            bridge::acknowledge(answer);
        }
        std::process::exit(i32::from(answer != bridge::Answer::Opened));
    }
    Listener(unsafe { File::from_raw_handle(handle) }, me)
}

/// The same handoff arriving twice opens once. A clip the person kept out, or one that
/// couldn't open, starts over.
fn again(session: &crate::Session, request: &bridge::Request) -> Option<bridge::Answer> {
    let bridge::Request::Saved(clip) = request else {
        return None;
    };
    match session.fate(clip.ticket()?) {
        bridge::Answer::Opened => Some(bridge::Answer::Opened),
        bridge::Answer::Waiting | bridge::Answer::Busy => Some(bridge::Answer::Waiting),
        _ => None,
    }
}

fn route(app: &AppHandle, id: u64, request: &[u8]) -> Option<bridge::Answer> {
    if request == EDITOR {
        return crate::handoff::open_direct(app)
            .ok()
            .map(|_| bridge::Answer::Opened);
    }
    if request == LIBRARY {
        if let Some(changed) = &lock(&app.state::<Shared>()).library_changed {
            let _ = changed.send(());
        }
        return Some(bridge::Answer::Opened);
    }
    // Chrome asks from a page the person is looking at. The window stays where it is.
    if let Some(ticket) = bridge::asked(request) {
        return Some(lock(&app.state::<Shared>()).fate(&ticket));
    }
    let data = if request == FOCUS {
        None
    } else {
        Some(bridge::validate(request)?)
    };
    let window = match app.get_webview_window("main") {
        Some(main) => main,
        None => {
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")?;
            let main = tauri::WebviewWindowBuilder::from_config(app, config)
                .ok()?
                .build()
                .ok()?;
            crate::blend_caption(&main);
            crate::fit(&main);
            crate::dropped::listen(&main);
            main
        }
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    let Some(data) = data else {
        return Some(bridge::Answer::Opened);
    };
    // An idle trimmer can review the next URL alongside a previous edit.
    // show_editor still protects the active editor against replacement.
    let state = app.state::<Shared>();
    if let Some(answer) = again(&lock(&state), &data) {
        return Some(answer);
    }
    let deadline = Instant::now() + Duration::from_secs(4);
    let (tx, rx) = std::sync::mpsc::channel();
    let (channel, review) = loop {
        let mut session = lock(&state);
        // A retained input also exists on Home for Resume trim. The UI checks
        // the active screen before acknowledging a link and keeps that input.
        if session.cancel.is_some() || session.picking || session.transfer.is_some() {
            return Some(bridge::Answer::Busy);
        }
        if let Some(channel) = session.receiver.clone() {
            session.response = Some((id, tx));
            break (channel, session.review(id, data));
        }
        drop(session);
        if Instant::now() >= deadline {
            return None;
        }
        thread::sleep(Duration::from_millis(50));
    };
    let wait = if matches!(review, bridge::Review::Saved { .. }) {
        20
    } else {
        3
    };
    let answer = channel
        .send((id, review))
        .ok()
        .and_then(|()| rx.recv_timeout(Duration::from_secs(wait)).ok())
        .unwrap_or(bridge::Answer::No);
    let mut session = lock(&state);
    session.response = None;
    // Chrome has its answer. A clip the person is still deciding about stays, and nothing else does.
    if answer != bridge::Answer::Waiting {
        session.waiting_clip.take_if(|(ticket, _)| *ticket == id);
        session.settle(
            id,
            if answer == bridge::Answer::Opened {
                answer
            } else {
                bridge::Answer::No
            },
        );
    }
    Some(answer)
}

pub fn serve(listener: Listener, app: AppHandle) {
    listen(listener, move |id, message| route(&app, id, message));
}

fn listen(
    listener: Listener,
    mut answer_to: impl FnMut(u64, &[u8]) -> Option<bridge::Answer> + Send + 'static,
) {
    thread::spawn(move || {
        let Listener(mut pipe, me) = listener;
        let handle = pipe.as_raw_handle();
        for id in 1.. {
            // The listener owns this synchronous handle for the app lifetime.
            if unsafe { ConnectNamedPipe(handle, std::ptr::null_mut()) } == 0 {
                match io::Error::last_os_error().raw_os_error() {
                    Some(ERROR_PIPE_CONNECTED) => {}
                    // A launcher exited between opening the pipe and this wait.
                    // Reset this connection without dropping the exclusive server.
                    Some(ERROR_NO_DATA) => {
                        unsafe {
                            DisconnectNamedPipe(handle);
                        }
                        continue;
                    }
                    _ => break,
                }
            }
            let answer = peer(&pipe, true, &me)
                .then(|| read_message(&mut pipe, Duration::from_secs(1)))
                .flatten()
                .and_then(|msg| answer_to(id, &msg))
                .unwrap_or(bridge::Answer::No);
            if pipe.write_all(&[answer as u8]).is_ok() {
                // Disconnect discards unread output. The bounded client closes
                // its endpoint once it consumes our one-byte reply.
                let _ = read_message(&mut pipe, Duration::from_millis(500));
            }
            unsafe {
                DisconnectNamedPipe(handle);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn direct_launch_is_an_exact_flag_without_a_file_or_link() {
        let check = |args: &[&str]| editor_requested(args.iter().map(std::ffi::OsString::from));
        assert!(check(&["--tiltup"]));
        assert!(!check(&[]));
        assert!(!check(&["--tiltup", "video.mp4"]));
        assert!(!check(&["--review-selection", "--tiltup"]));
        assert!(!check(&["chrome-extension://invalid/", "--tiltup"]));
    }

    /// The real pipe with a stand-in for the window: the first clip opens, later ones wait.
    #[test]
    fn a_clip_opens_once_and_chrome_can_follow_it() {
        use bridge::Answer;
        use std::sync::{Arc, Mutex};
        let me = || identity(unsafe { GetCurrentProcessId() }).unwrap();
        let name = format!(r"\\.\pipe\Momentsnip-test-{}", std::process::id());
        let clip = |ticket: &str| {
            serde_json::to_vec(
                &serde_json::json!({"version":2,"path":r"C:\Downloads\a.mp4",
                "size":42,"sha256":"ca".repeat(32),"ticket":ticket.repeat(32)}),
            )
            .unwrap()
        };
        let question = |ticket: &str| {
            serde_json::to_vec(&serde_json::json!({"version":2,"ticket":ticket.repeat(32)}))
                .unwrap()
        };
        let soon = Duration::from_millis(1);
        // Nothing is running, and asking starts nothing.
        assert_eq!(
            follow(&name, &me(), &question("a"), Duration::from_secs(5)),
            Answer::No
        );
        let session = Arc::new(Mutex::new(crate::Session::default()));
        let opened = Arc::new(Mutex::new(0));
        let handle = create(&name);
        assert!(handle as isize != -1);
        let (state, count) = (session.clone(), opened.clone());
        listen(
            Listener(unsafe { File::from_raw_handle(handle) }, me()),
            move |id, message| {
                let mut app = state.lock().unwrap();
                if let Some(ticket) = bridge::asked(message) {
                    return Some(app.fate(&ticket));
                }
                let request = bridge::validate(message)?;
                if let Some(answer) = again(&app, &request) {
                    return Some(answer);
                }
                app.review(id, request);
                let mut count = count.lock().unwrap();
                *count += 1;
                if *count == 1 {
                    app.settle(id, Answer::Opened);
                    return Some(Answer::Opened);
                }
                app.settle(id, Answer::Waiting);
                app.held = Some(id);
                Some(Answer::Waiting)
            },
        );
        let post = |ticket| send(&name, &me(), &clip(ticket), 3).unwrap();
        // Chrome lost the first answer and sends the same handoff again.
        assert_eq!([post("a"), post("a")], [Answer::Opened; 2]);
        assert_eq!(*opened.lock().unwrap(), 1);
        assert_eq!([post("b"), post("b")], [Answer::Waiting; 2]);
        assert_eq!(*opened.lock().unwrap(), 2);
        assert_eq!(follow(&name, &me(), &question("b"), soon), Answer::Waiting);
        // The question waits with the person, and hears the answer.
        let (asked_name, asked_me, bytes) = (name.clone(), me(), question("b"));
        let waiting =
            thread::spawn(move || follow(&asked_name, &asked_me, &bytes, Duration::from_secs(20)));
        thread::sleep(Duration::from_millis(300));
        let held = session.lock().unwrap().held.unwrap();
        session.lock().unwrap().settle(held, Answer::Opened);
        assert_eq!(waiting.join().unwrap(), Answer::Opened);
        assert_eq!(post("b"), Answer::Opened);
        assert_eq!(*opened.lock().unwrap(), 2);
        // Kept out: asking says so, and sending again asks the person again.
        assert_eq!(post("c"), Answer::Waiting);
        let held = session.lock().unwrap().held.unwrap();
        session.lock().unwrap().answered(held, false, None);
        assert_eq!(follow(&name, &me(), &question("c"), soon), Answer::Kept);
        assert_eq!(post("c"), Answer::Waiting);
        assert_eq!(*opened.lock().unwrap(), 4);
        assert_eq!(follow(&name, &me(), &question("d"), soon), Answer::No);
    }

    #[test]
    fn scope_is_stable_and_logon_specific() {
        let mut me = identity(unsafe { GetCurrentProcessId() }).unwrap();
        let name = pipe_name(&me).unwrap();
        assert_eq!(pipe_name(&me).unwrap(), name);
        me.logon ^= 1;
        assert_ne!(pipe_name(&me).unwrap(), name);
    }
}

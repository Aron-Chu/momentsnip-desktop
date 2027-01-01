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
    selection: Option<&bridge::Selection>,
    editor: bool,
) -> Option<()> {
    let bytes = match selection {
        Some(data) => serde_json::to_vec(data).ok()?,
        None if editor => EDITOR.to_vec(),
        None => FOCUS.to_vec(),
    };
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
                if pipe.write(&bytes).ok()? != bytes.len() {
                    return None;
                }
                return (read_message(&mut pipe, Duration::from_secs(9))? == [1]).then_some(());
            }
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(30))
            }
            _ => return None,
        }
    }
}

pub struct Listener(File, Identity);

pub fn claim(selection: Option<&bridge::Selection>, editor: bool) -> Listener {
    let me =
        identity(unsafe { GetCurrentProcessId() }).expect("Could not identify the desktop process");
    let name = pipe_name(&me).expect("Could not identify the Windows desktop");
    let wide: Vec<_> = name.encode_utf16().chain([0]).collect();
    // Exclusive first instance, duplex, message mode, reject remote clients.
    let handle = unsafe {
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
    };
    if handle as isize == -1 {
        let accepted = forward(&name, &me, selection, editor).is_some();
        if selection.is_some() {
            bridge::acknowledge(accepted);
        }
        std::process::exit(if accepted { 0 } else { 1 });
    }
    Listener(unsafe { File::from_raw_handle(handle) }, me)
}

fn route(app: &AppHandle, id: u64, request: &[u8]) -> Option<()> {
    if request == EDITOR {
        return crate::handoff::open_direct(app).ok();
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
            crate::dropped::listen(&main);
            main
        }
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    let Some(data) = data else {
        return Some(());
    };
    // An idle trimmer can review the next URL alongside a previous edit.
    // show_editor still protects the active editor against replacement.
    let state = app.state::<Shared>();
    let deadline = Instant::now() + Duration::from_secs(4);
    let (tx, rx) = std::sync::mpsc::channel();
    let channel = loop {
        let mut session = lock(&state);
        // A retained input also exists on Home for Resume trim. The UI checks
        // the active screen before acknowledging a link and keeps that input.
        if session.cancel.is_some() || session.picking || session.transfer.is_some() {
            return None;
        }
        if let Some(channel) = session.receiver.clone() {
            session.response = Some((id, tx));
            break channel;
        }
        drop(session);
        if Instant::now() >= deadline {
            return None;
        }
        thread::sleep(Duration::from_millis(50));
    };
    let accepted = channel.send((id, data)).is_ok()
        && rx.recv_timeout(Duration::from_secs(3)).unwrap_or(false);
    lock(&state).response = None;
    accepted.then_some(())
}

pub fn serve(listener: Listener, app: AppHandle) {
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
            let accepted = peer(&pipe, true, &me)
                && read_message(&mut pipe, Duration::from_secs(1))
                    .and_then(|msg| route(&app, id, &msg))
                    .is_some();
            if pipe.write_all(&[u8::from(accepted)]).is_ok() {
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

    #[test]
    fn scope_is_stable_and_logon_specific() {
        let mut me = identity(unsafe { GetCurrentProcessId() }).unwrap();
        let name = pipe_name(&me).unwrap();
        assert_eq!(pipe_name(&me).unwrap(), name);
        me.logon ^= 1;
        assert_ne!(pipe_name(&me).unwrap(), name);
    }
}

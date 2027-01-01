//! Publish one native, already-authorized saved clip on explicit user intent.
#[cfg(not(windows))]
pub fn copy_files(_: &[&std::path::Path]) -> Result<(), String> {
    Err("Copying files requires Windows.".into())
}

#[cfg(windows)]
pub use win::copy_files;

// Both the clipboard and Chrome require a regular local file with no
// junctions, alternate streams or other names for the same bytes.
#[cfg(windows)]
pub(crate) fn pin_local(path: &std::path::Path) -> Result<Vec<std::fs::File>, String> {
    win::pin(win::shell_path(path)?)
}

pub fn copy_file(path: &std::path::Path) -> Result<(), String> {
    copy_files(&[path])
}

/// The first web address in copied text. The rest of the clipboard never
/// reaches the page.
pub fn link_in(text: &str) -> Option<String> {
    let words = || text.split_whitespace().filter(|w| w.len() <= 2048);
    let full = |w: &&str| {
        let w = w.to_ascii_lowercase();
        w.contains("https://") || w.contains("http://")
    };
    // Browsers can copy an address without its scheme.
    let bare = |w: &&str| {
        w.split_once('/')
            .is_some_and(|(host, _)| host.contains('.'))
    };
    words()
        .find(full)
        .or_else(|| words().find(bare))
        .map(str::to_owned)
}

#[cfg(not(windows))]
pub fn copied_link() -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(windows)]
pub use win::copied_link;

#[cfg(windows)]
mod win {
    use crate::engine::disk;
    use std::{
        ffi::c_void,
        fs::{File, OpenOptions},
        os::windows::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
        path::Path,
        ptr::{null, null_mut},
    };

    type Handle = *mut c_void;
    const INVALID: &str = "Choose a saved clip, sound or GIF on this computer.";
    const FAILED: &str = "Windows couldn’t copy the file. Try again.";
    const CF_HDROP: u32 = 15;
    const GMEM_MOVEABLE: u32 = 2;
    const HWND_MESSAGE: Handle = -3isize as Handle;

    #[repr(C)]
    #[derive(Default)]
    struct FileStandardInfo {
        allocation: i64,
        size: i64,
        links: u32,
        deleting: u8,
        directory: u8,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandleEx(
            file: Handle,
            class: i32,
            data: *mut FileStandardInfo,
            len: u32,
        ) -> i32;
        fn GlobalAlloc(flags: u32, bytes: usize) -> Handle;
        fn GlobalLock(mem: Handle) -> Handle;
        fn GlobalUnlock(mem: Handle) -> i32;
        fn GlobalFree(mem: Handle) -> Handle;
        fn GlobalSize(mem: Handle) -> usize;
        fn GetLastError() -> u32;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn CreateWindowExW(
            ex: u32,
            class: *const u16,
            name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            w: i32,
            h: i32,
            parent: Handle,
            menu: Handle,
            instance: Handle,
            param: Handle,
        ) -> Handle;
        fn DestroyWindow(window: Handle) -> i32;
        fn OpenClipboard(window: Handle) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, data: Handle) -> Handle;
        fn GetClipboardData(format: u32) -> Handle;
        fn CloseClipboard() -> i32;
    }

    /// Clipboard managers hold it for a moment after each copy, so ask a few times.
    fn open_clipboard(owner: Handle) -> bool {
        (0..10).any(|turn| {
            if turn > 0 {
                std::thread::sleep(std::time::Duration::from_millis(30));
            }
            // SAFETY: a null or live owner window. Every caller closes it again.
            unsafe { OpenClipboard(owner) != 0 }
        })
    }

    /// Read copied text once, after the person chose Paste.
    pub fn copied_link() -> Result<Option<String>, String> {
        const CF_UNICODETEXT: u32 = 13;
        const LONGEST: usize = 16 * 1024;
        // SAFETY: the clipboard stays open while its own block is locked and
        // copied. The length is the smaller of the block and a fixed limit.
        let text = unsafe {
            if !open_clipboard(null_mut()) {
                return Err("Another app is using the clipboard. Choose Paste again.".into());
            }
            let mut text = Vec::new();
            let mem = GetClipboardData(CF_UNICODETEXT);
            if !mem.is_null() {
                let from = GlobalLock(mem).cast::<u16>();
                if !from.is_null() {
                    let len = (GlobalSize(mem) / 2).min(LONGEST);
                    text.extend_from_slice(std::slice::from_raw_parts(from, len));
                    GlobalUnlock(mem);
                }
            }
            CloseClipboard();
            text
        };
        let end = text.iter().position(|c| *c == 0).unwrap_or(text.len());
        Ok(super::link_in(&String::from_utf16_lossy(&text[..end])))
    }

    pub(super) fn shell_path(path: &Path) -> Result<&Path, String> {
        // Native exports can have a verbatim disk prefix. Only drop it for
        // names that Win32 can represent without trimming or normalizing.
        let name = path.to_str().ok_or(INVALID)?;
        let name = name.strip_prefix(r"\\?\").unwrap_or(name);
        let path = Path::new(name);
        if name.as_bytes().get(1..3) != Some(b":\\")
            || !name.as_bytes()[0].is_ascii_alphabetic()
            || name[3..].split('\\').any(|part| {
                part.is_empty() || part.ends_with([' ', '.']) || part.contains(['/', ':', '\0'])
            })
            || !path.extension().is_some_and(|ext| {
                [
                    "mp4", "mov", "m4v", "webm", "gif", "m4a", "mp3", "wav", "flac", "png", "jpg",
                    "jpeg", "webp", "zip",
                ]
                .iter()
                .any(|s| ext.eq_ignore_ascii_case(s))
            })
            || !disk::local(path)
        {
            return Err(INVALID.into());
        }
        Ok(path)
    }

    pub(super) fn pin(path: &Path) -> Result<Vec<File>, String> {
        const OPEN_REPARSE_POINT: u32 = 0x00200000;
        const BACKUP_SEMANTICS: u32 = 0x02000000;
        const REPARSE_POINT: u32 = 0x400;
        // Open from the root down without following junctions. Deny delete
        // sharing through the handoff. CF_HDROP itself only carries a path.
        let mut handles = Vec::new();
        let mut current = path.ancestors().last().ok_or(INVALID)?.to_owned();
        for part in path.components().skip(2) {
            current.push(part);
            let leaf = current == path;
            let file = OpenOptions::new()
                .access_mode(if leaf { 0x80000000 } else { 0x80 }) // GENERIC_READ / FILE_READ_ATTRIBUTES
                .share_mode(if leaf { 1 } else { 3 }) // FILE_SHARE_READ, plus WRITE on directories
                .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS)
                .open(&current)
                .map_err(|_| INVALID)?;
            let meta = file.metadata().map_err(|_| INVALID)?;
            if meta.file_attributes() & REPARSE_POINT != 0 || (!leaf && !meta.is_dir()) {
                return Err(INVALID.into());
            }
            if leaf {
                let mut info = FileStandardInfo::default();
                // SAFETY: live file handle and a writable FILE_STANDARD_INFO (class 1).
                let ok = unsafe {
                    GetFileInformationByHandleEx(
                        file.as_raw_handle(),
                        1,
                        &mut info,
                        size_of::<FileStandardInfo>() as u32,
                    )
                };
                if ok == 0
                    || !meta.is_file()
                    || info.size == 0
                    || info.links != 1
                    || info.deleting != 0
                {
                    return Err(INVALID.into());
                }
            }
            handles.push(file);
        }
        Ok(handles)
    }

    pub(super) fn drop_files(paths: &[&Path]) -> Vec<u16> {
        // DROPFILES in little-endian words: 20-byte offset, POINT, fNC, fWide.
        let mut data = vec![20, 0, 0, 0, 0, 0, 0, 0, 1, 0];
        for path in paths {
            data.extend(path.as_os_str().encode_wide());
            data.push(0);
        }
        data.push(0);
        data
    }

    #[test]
    fn shell_recognizes_files_without_changing_the_clipboard() {
        #[link(name = "shell32")]
        unsafe extern "system" {
            fn DragQueryFileW(drop: Handle, index: u32, text: *mut u16, size: u32) -> u32;
        }
        let both = [r"C:\My Clips\流星 🎥.gif", r"C:\Cuts\tide.mp4"];
        for names in [&both[..1], &both[1..], &both[..]] {
            let paths: Vec<_> = names.iter().map(Path::new).collect();
            let data = drop_files(&paths);
            // SAFETY: the OS reads a private movable block. We close the
            // lock before inspecting it and release the block exactly once.
            unsafe {
                let mem = GlobalAlloc(GMEM_MOVEABLE, size_of_val(data.as_slice()));
                assert!(!mem.is_null());
                let dest = GlobalLock(mem).cast::<u16>();
                assert!(!dest.is_null());
                dest.copy_from_nonoverlapping(data.as_ptr(), data.len());
                assert_eq!(GlobalUnlock(mem), 0);
                assert_eq!(GetLastError(), 0);
                let count = DragQueryFileW(mem, u32::MAX, null_mut(), 0);
                let read: Vec<_> = (0..count)
                    .map(|i| {
                        let mut text = [0u16; 512];
                        let size =
                            DragQueryFileW(mem, i, text.as_mut_ptr(), text.len() as u32) as usize;
                        String::from_utf16(&text[..size]).unwrap()
                    })
                    .collect();
                assert!(GlobalFree(mem).is_null());
                assert_eq!(read, names);
            }
        }
    }

    pub fn copy_files(paths: &[&Path]) -> Result<(), String> {
        let paths = paths
            .iter()
            .map(|path| shell_path(path))
            .collect::<Result<Vec<_>, _>>()?;
        if paths.is_empty() {
            return Err(INVALID.into());
        }
        let _pins = paths
            .iter()
            .map(|path| pin(path))
            .collect::<Result<Vec<_>, _>>()?;
        let data = drop_files(&paths);
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        // SAFETY: private movable storage, one lock and no borrowing after
        // unlock. Only a successful SetClipboardData transfers ownership.
        unsafe {
            let mem = GlobalAlloc(GMEM_MOVEABLE, size_of_val(data.as_slice()));
            if mem.is_null() {
                return Err(FAILED.into());
            }
            let dst = GlobalLock(mem);
            if dst.is_null() {
                GlobalFree(mem);
                return Err(FAILED.into());
            }
            dst.cast::<u16>()
                .copy_from_nonoverlapping(data.as_ptr(), data.len());
            if GlobalUnlock(mem) != 0 || GetLastError() != 0 {
                GlobalFree(mem);
                return Err(FAILED.into());
            }
            // A null owner invalidates SetClipboardData after EmptyClipboard.
            // A message-only built-in window works on a worker thread too.
            let owner = CreateWindowExW(
                0,
                class.as_ptr(),
                null(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                null_mut(),
                null_mut(),
                null_mut(),
            );
            if owner.is_null() {
                GlobalFree(mem);
                return Err(FAILED.into());
            }
            if !open_clipboard(owner) {
                DestroyWindow(owner);
                GlobalFree(mem);
                return Err("The clipboard is busy. Try copying again.".into());
            }
            let sent = EmptyClipboard() != 0 && !SetClipboardData(CF_HDROP, mem).is_null();
            let closed = CloseClipboard() != 0;
            DestroyWindow(owner);
            if !sent {
                GlobalFree(mem);
            }
            if !sent || !closed {
                return Err(FAILED.into());
            }
        }
        Ok(())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::win::{drop_files, shell_path};
    use std::path::Path;

    #[test]
    fn only_a_link_leaves_the_clipboard() {
        let link = |text| super::link_in(text);
        let want = Some("https://youtu.be/abc".to_owned());
        assert_eq!(link("https://youtu.be/abc"), want);
        assert_eq!(link("and/or.\r\nwatch https://youtu.be/abc tonight"), want);
        assert_eq!(
            link("see x.com/a/status/1"),
            Some("x.com/a/status/1".into())
        );
        assert_eq!(link("a private note"), None);
        assert_eq!(link(""), None);
        assert_eq!(link(&format!("https://{}", "a".repeat(3000))), None);
    }

    #[test]
    fn single_unicode_filename() {
        let path = shell_path(Path::new(r"\\?\C:\My Clips\🎥北.GIF")).unwrap();
        let data = drop_files(&[path]);
        assert_eq!(&data[..10], &[20, 0, 0, 0, 0, 0, 0, 0, 1, 0]);
        assert_eq!(
            String::from_utf16(&data[10..]).unwrap(),
            "C:\\My Clips\\🎥北.GIF\0\0"
        );
    }

    #[test]
    fn reject_ambiguous_or_nonlocal_names() {
        for name in [
            "C:\\a\0b.gif",
            r"C:\a.gif:x.mp4",
            r"\\server\share\a.mov",
            r"\\?\UNC\server\share\a.mov",
            r"\\.\C:\a.mov",
            r"C:a.webm",
            r"C:\..\a.mp4",
            r"C:\x. \a.mp4",
            r"C:\a.mp4.exe",
            r"C:\a.mp4\",
            r"C:\a.mp4.lnk",
            "",
        ] {
            assert!(shell_path(Path::new(name)).is_err(), "{name:?}");
        }
    }

    #[test]
    fn local_extensions() {
        for name in [
            r"C:\a.MoV",
            r"C:\a.mp4",
            r"C:\a.m4v",
            r"C:\a.gif",
            r"C:\a.WebM",
            r"C:\a.M4A",
            r"C:\a.mp3",
            r"C:\a.PNG",
            r"C:\a.jpg",
            r"C:\a.jpeg",
        ] {
            assert!(shell_path(Path::new(name)).is_ok());
        }
    }
}

//! Files dropped on the window from File Explorer. The page never sees or names a path. It hands
//! over the dropped file objects themselves, and WebView2 says where each one is on this computer.
use crate::main_only;
use std::{path::PathBuf, sync::Mutex};
use tauri::{Manager, State, WebviewWindow, ipc::Channel};

/// As many as the library holds.
const MOST: usize = 500;

#[derive(Default)]
pub struct Dropped {
    files: Mutex<Vec<PathBuf>>,
    landed: Mutex<Option<Channel<usize>>>,
}

impl Dropped {
    fn land(&self, files: Vec<PathBuf>) {
        let count = files.len();
        *self.files.lock().unwrap_or_else(|e| e.into_inner()) = files;
        if let Some(page) = &*self.landed.lock().unwrap_or_else(|e| e.into_inner()) {
            let _ = page.send(count);
        }
    }
    /// One drop is used once.
    pub fn take(&self) -> Vec<PathBuf> {
        std::mem::take(&mut *self.files.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// Tells the page how many dropped files arrived, once Windows has named them.
#[tauri::command]
pub fn watch_drops(
    window: WebviewWindow,
    dropped: State<'_, Dropped>,
    landed: Channel<usize>,
) -> Result<(), String> {
    main_only(&window)?;
    *dropped.landed.lock().unwrap_or_else(|e| e.into_inner()) = Some(landed);
    Ok(())
}

#[cfg(windows)]
pub fn listen(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let _ = window.with_webview(move |view| {
        let _ = attach(&view, app);
    });
}
#[cfg(not(windows))]
pub fn listen(_: &WebviewWindow) {}

#[cfg(windows)]
fn attach(
    view: &tauri::webview::PlatformWebview,
    app: tauri::AppHandle,
) -> windows_core::Result<()> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
        },
        WebMessageReceivedEventHandler, take_pwstr,
    };
    use windows_core::{Interface, PWSTR};
    let mut token = 0;
    // SAFETY: runs on the window's own thread. WebView2 keeps the handler for as long as the page
    // lives, every pointer is a live local, and each returned string is freed by take_pwstr.
    unsafe {
        view.controller().CoreWebView2()?.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                // Every other message carries no objects and belongs to Tauri.
                let Some(objects) = args
                    .and_then(|a| a.cast::<ICoreWebView2WebMessageReceivedEventArgs2>().ok())
                    .and_then(|a| a.AdditionalObjects().ok())
                else {
                    return Ok(());
                };
                let mut count = 0;
                objects.Count(&mut count)?;
                let mut files = Vec::new();
                for i in 0..count.min(MOST as u32) {
                    let Ok(file) = objects
                        .GetValueAtIndex(i)
                        .and_then(|o| o.cast::<ICoreWebView2File>())
                    else {
                        continue;
                    };
                    let mut path = PWSTR::null();
                    if file.Path(&mut path).is_ok() {
                        files.push(PathBuf::from(take_pwstr(path)));
                    }
                }
                app.state::<Dropped>().land(files);
                Ok(())
            })),
            &mut token,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_drop_is_used_once() {
        let dropped = Dropped::default();
        dropped.land(vec![PathBuf::from(r"C:\a.mp4"), PathBuf::from(r"C:\b.mp4")]);
        assert_eq!(dropped.take().len(), 2);
        assert!(dropped.take().is_empty());
        dropped.land(vec![PathBuf::from(r"C:\a.mp4")]);
        dropped.land(vec![PathBuf::from(r"C:\c.mp4")]);
        assert_eq!(dropped.take(), [PathBuf::from(r"C:\c.mp4")]);
    }
}

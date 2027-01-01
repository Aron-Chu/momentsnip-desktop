//! The only ways out of the app: a page on the fixed list below opens in the
//! person's own browser, and a file the app made or knows opens in File
//! Explorer. A window may ask for a page, but the address that is opened is
//! always the one written here, never the one it sent.
use std::path::Path;
use tauri::WebviewWindow;

/// Every address Tiltup links to. A test reads its source and fails when one is
/// missing here, so a new link can't silently do nothing.
const PAGES: [&str; 11] = [
    "https://www.youtube.com/upload",
    "https://www.tiktok.com/tiktokstudio/upload",
    "https://www.instagram.com/",
    "https://www.facebook.com/reels/create",
    "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en",
    "https://www.usgs.gov/media/videos/sea-otter-b-roll",
    "https://www.usgs.gov/media/videos/march-26-2025-kilauea-episode-15-lava-fountains-video",
    "https://www.usgs.gov/media/videos/california-coastal-surveys-b-roll-aerial-footage",
    "https://www.eso.org/public/videos/uhd-cm-vlt2014-2/",
    "https://www.usgs.gov/media/videos/drano-lake-sockeye-salmon",
    "https://tiltup.app/help/",
];
const NOT_OPENED: &str = "Couldn’t open the page in your browser.";

fn listed(address: &str) -> Option<&'static str> {
    PAGES.into_iter().find(|page| *page == address)
}

/// Hands one argument to File Explorer, which opens it with whatever the person
/// uses for it. Explorer splits arguments at commas, so the caller quotes paths.
pub(crate) fn explorer(argument: &str) -> std::io::Result<()> {
    // The hidden proof must never open anything on the person's screen.
    #[cfg(feature = "qa")]
    if let Some(log) = std::env::var_os("MS_QA_OPENED") {
        use std::io::Write;
        let mut log = std::fs::File::options()
            .append(true)
            .create(true)
            .open(log)?;
        // One write, so two at the same moment stay on lines of their own.
        return log.write_all(format!("{argument}\n").as_bytes());
    }
    let windows = std::env::var_os("WINDIR").ok_or(std::io::ErrorKind::NotFound)?;
    let mut command = std::process::Command::new(Path::new(&windows).join("explorer.exe"));
    #[cfg(windows)]
    std::os::windows::process::CommandExt::raw_arg(&mut command, argument);
    #[cfg(not(windows))]
    command.arg(argument);
    command.spawn().map(drop)
}

/// A path as Explorer reads it. Windows names never hold a quote, so this is
/// exact, and Explorer can't read verbatim paths.
pub(crate) fn quoted(path: &Path) -> Option<String> {
    let name = path.to_str()?;
    let name = name.strip_prefix(r"\\?\").unwrap_or(name);
    (!name.contains('"')).then(|| format!("\"{name}\""))
}

pub(crate) fn page(address: &str) -> Result<(), String> {
    let page = listed(address).ok_or(NOT_OPENED)?;
    explorer(page).map_err(|_| NOT_OPENED.into())
}

/// Opens one listed page and says whether that worked, so Tiltup only ticks a
/// step that happened.
#[tauri::command]
pub fn open_page(window: WebviewWindow, address: String) -> Result<(), String> {
    if window.label() != "tiltup" {
        return Err(NOT_OPENED.into());
    }
    page(&address)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_pages_open() {
        for page in PAGES {
            assert_eq!(listed(page), Some(page));
            let url = tauri::Url::parse(page).unwrap();
            assert_eq!(url.scheme(), "https");
            // A link that opens a new window arrives in this form.
            assert_eq!(url.as_str(), page);
            // Explorer gets it as one plain word.
            assert!(!page.contains([' ', '"', ',', '?', '&']));
        }
        for other in [
            "",
            "https://www.youtube.com/upload?next=https://example.invalid/",
            "https://www.youtube.com/upload#x",
            "https://www.youtube.com/",
            "HTTPS://www.youtube.com/upload",
            "http://www.youtube.com/upload",
            "https://www.youtube.com.example.invalid/upload",
            "https://www.youtube.com@example.invalid/upload",
            " https://www.youtube.com/upload",
            "https://www.youtube.com/upload C:\\Windows\\System32\\calc.exe",
            "file:///C:/Windows/System32/calc.exe",
            "ms-settings:",
            "C:\\Windows\\System32\\calc.exe",
            "\\\\example.invalid\\share",
        ] {
            assert!(page(other).is_err(), "{other}");
        }
    }

    #[test]
    fn every_link_in_tiltup_is_on_the_list() {
        fn read(dir: &Path, found: &mut Vec<(String, String)>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                let name = path.file_name().unwrap().to_string_lossy().into_owned();
                if path.is_dir() {
                    read(&path, found);
                } else if (name.ends_with(".ts") || name.ends_with(".tsx"))
                    && !name.contains(".test.")
                {
                    let text = std::fs::read_to_string(&path).unwrap();
                    for (at, _) in text.match_indices("https://") {
                        let quote = text[..at].chars().next_back().unwrap();
                        if matches!(quote, '\'' | '"' | '`') {
                            let rest = &text[at..];
                            let end = rest.find(quote).unwrap();
                            found.push((name.clone(), rest[..end].to_owned()));
                        }
                    }
                }
            }
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../frontend/src");
        let mut found = Vec::new();
        for part in ["studio", "beta", "features/quickEditor"] {
            read(&root.join(part), &mut found);
        }
        assert!(found.len() >= 5, "{found:?}");
        for (file, address) in found {
            assert!(listed(&address).is_some(), "{file} links to {address}");
        }
    }

    #[test]
    fn paths_are_quoted_whole() {
        let path = Path::new(r"\\?\C:\My videos\one, two.mp4");
        assert_eq!(quoted(path).unwrap(), r#""C:\My videos\one, two.mp4""#);
    }
}

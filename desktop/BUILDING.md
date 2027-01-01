# Build and check Momentsnip Desktop

You need Windows 11 x64, the Windows GNU Rust toolchain at 1.95.0, Node.js, the installed packages in `../frontend`, Python 3.11 or newer and FFmpeg 9.0 or later on PATH. Everything below works offline once those are in place.

## Build

| Command, from this folder | What it makes |
| --- | --- |
| `./build-ui.ps1` | The Desktop screens and Tiltup, in `bundle`. Run it before any cargo command and after changing either. |
| `./package.ps1` | A release build, then `Momentsnip-Desktop-Tiltup-preview.zip` and its SHA-256 in a new folder in `dist`. |
| `./package.ps1 -NoticeKit FOLDER` | The same, with the reviewed `MPL-source.zip` from `FOLDER` beside it. |
| `python -I installer/build.py ZIP OUTPUT_FOLDER` | An unsigned per-user installer from a finished ZIP. It uses NSIS 3 and needs `makensis` on PATH, in `NSIS_HOME`, or where the Tauri tools keep it. |

Set `CARGO_TARGET_DIR` to build somewhere else. The scripts follow it. The program holds its pages, scripts and font inside, so `bundle` isn't shipped.

The licence notices are checked before the long build. Packaging also stops if a file named in a guide isn't in the ZIP, if a built package has no notice, or if the program contains your user folder's name.

This preview is unsigned. See the repository README for the code signing policy.

## Check

Rust:

```
$env:MS_REQUIRE_TOOLS = '1'
cargo build --locked --bins
cargo test --locked --bins
```

The build comes first because the download tests start the small helper program it makes.

Some tests need FFmpeg. Without `MS_REQUIRE_TOOLS` they skip when it is missing. With it they fail.

## Notices

`../frontend/THIRD-PARTY-NOTICES.txt` and `Notices/Rust-notices.txt` are made from the lock files. After a dependency changes, run these from the top of the repository:

```
python scripts/third-party-notices.py web
python scripts/third-party-notices.py rust
```

The other files in `Notices` belong to one version of Rust and of WebView2. Replace them when either changes. `Notices/SOURCE.txt` lists where the source of the MPL packages is.

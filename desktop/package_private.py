"""Package the current Windows x64 build with the licences of everything in it.

    python -I package_private.py             make the ZIP
    python -I package_private.py KIT_FOLDER  also put MPL-source.zip from that folder beside it
    python -I package_private.py --check     only check the notices, before a long build

The notices are checked in. If one is missing, or a package changed since they were
made, this stops before it writes anything.
"""
import hashlib
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent
KIT = Path(sys.argv[1]).resolve() if sys.argv[1:] and sys.argv[1] != "--check" else None
BUILT = Path(os.environ.get("CARGO_TARGET_DIR") or ROOT / "target") / "release"


def verified(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise SystemExit(f"Review dependency notices again before packaging. Changed file {path.name}")
    return data


for part in ("rust", "web"):
    if subprocess.run([sys.executable, "-I", ROOT.parent / "scripts/third-party-notices.py", part, "--check"]).returncode:
        raise SystemExit("Bring the notices up to date before packaging")
files = {}
for name in ("Microsoft.Web.WebView2-1.0.3800.47-LICENSE.txt", "Microsoft.Web.WebView2-1.0.3800.47-NOTICE.txt",
             "Rust-1.95.0-Apache-2.0.txt", "Rust-1.95.0-MIT.txt", "Rust-1.95.0-library.html", "Rust-notices.txt", "SOURCE.txt"):
    path = ROOT / "Notices" / name
    if not path.is_file() or not path.stat().st_size:
        raise SystemExit(f"Notices/{name} is missing. Restore it before packaging")
    files[f"Notices/{name}"] = path.read_bytes()
files["Notices/THIRD-PARTY-NOTICES.txt"] = (ROOT.parent / "frontend/THIRD-PARTY-NOTICES.txt").read_bytes()
files["LICENSE.txt"] = (ROOT.parent / "LICENSE").read_bytes()
files["NOTICE.txt"] = (ROOT.parent / "NOTICE").read_bytes()
if sys.argv[1:] == ["--check"]:
    raise SystemExit(0)
sys.path.insert(0, str(ROOT))
import guides

# The Rust and WebView2 files above are for these exact versions.
if subprocess.check_output(["rustc", "--version"], text=True).split()[1] != "1.95.0":
    raise SystemExit("Review Rust notices for the installed compiler")
verified(BUILT / "WebView2Loader.dll", "86545b66cdb0603bc26b626fb9ad610cb6e71f28d468f5ea66df23b03dda96d5")
source = KIT and verified(KIT / "MPL-source.zip", "d716b41dcfdfec4aade9364a9a198e99383c9706be9c203261aff112766694ff")
# The lockfile covers every system. This asks what the Windows build really used.
covered = set(re.findall(r"^=== (\S+)", files["Notices/Rust-notices.txt"].decode("utf-8"), re.M))
tree = subprocess.check_output(
    ["cargo", "tree", "--locked", "--target", "x86_64-pc-windows-msvc", "-e", "normal,build", "--prefix", "none", "-f", "{p}"],
    text=True, encoding="utf-8", cwd=ROOT)
built = {f"{name}-{version}" for name, version in re.findall(r"^(\S+) v(\S+)", tree, re.M) if not name.startswith("momentsnip")}
if not built or built - covered:
    raise SystemExit(f"Add notices before packaging for {sorted(built - covered) or 'the Rust packages'}")
for name in ("momentsnip-desktop.exe", "momentsnip-mcp.exe", "momentsnip-curl.exe", "WebView2Loader.dll"):
    files[name] = (BUILT / name).read_bytes()
    # A build with the maker's folder names inside must not leave this computer.
    if str(Path.home()).lower().encode() in files[name].lower():
        raise SystemExit(f"{name} names your user folder. Build it with package.ps1")
    if b"MS_QA_" in files[name]:
        raise SystemExit(f"{name} is a test build. Build it with package.ps1")
# A Windows ICO can carry the exact embedded Tiltup PNG as a single image.
icon = (ROOT / "icons/tiltup.png").read_bytes()
width, height = struct.unpack(">II", icon[16:24])
files["tiltup.ico"] = struct.pack("<HHHBBBBHHII", 0, 1, 1, width, height, 0, 0, 1, 32, len(icon), 22) + icon
for name in ("LICENSE-MARK.txt", "OFL-Nunito.txt", "LOCAL-MCP.md", "tiltup-shortcut.ps1", "START-HERE.md", "PRIVACY.md"):
    files[name] = (ROOT / name).read_bytes()
files["MEDIA-NOTICE.txt"] = (ROOT.parent / "frontend/src/beta/MEDIA-NOTICE.txt").read_bytes()
files["README.md"] = (ROOT / "README.md").read_bytes() + b"\n\nSee Notices/SOURCE.txt for source files.\n"
guides.check(files)

dist = ROOT / "dist"
dist.mkdir(exist_ok=True)
folder = Path(tempfile.mkdtemp(dir=dist, prefix="preview-"))
target = folder / "Momentsnip-Desktop-Tiltup-preview.zip"
with zipfile.ZipFile(target, "x", zipfile.ZIP_DEFLATED) as archive:
    for name, data in sorted(files.items()):
        # Repack identical binaries without embedding the local packaging time.
        archive.writestr(zipfile.ZipInfo(name), data, compress_type=zipfile.ZIP_DEFLATED)
made = [target]
if source:
    made.append(folder / "MPL-source.zip")
    made[1].write_bytes(source)
with (folder / "SHA256SUMS.txt").open("x", encoding="ascii", newline="\n") as sums:
    for item in made:
        print(hashlib.sha256(item.read_bytes()).hexdigest(), item.name, sep="  ", file=sums)
print(folder)

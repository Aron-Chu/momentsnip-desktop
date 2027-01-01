"""Build the per-user installer from a finished Momentsnip Desktop ZIP. Works offline.

python -I installer/build.py ZIP OUTPUT_FOLDER [--qa] [--sign "COMMAND %1"]
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import struct
import subprocess
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
PROGRAMS = ("momentsnip-desktop.exe", "momentsnip-mcp.exe", "momentsnip-curl.exe")
SAFE = re.compile(r"[A-Za-z0-9@._-]+(/[A-Za-z0-9@._-]+)?")


def makensis():
    for place in (os.environ.get("NSIS_HOME"), Path(os.environ["LOCALAPPDATA"]) / "tauri/NSIS"):
        if place and (Path(place) / "makensis.exe").is_file():
            return str(Path(place) / "makensis.exe")
    found = shutil.which("makensis")
    if not found:
        raise SystemExit("NSIS 3 is needed. Put makensis on PATH or set NSIS_HOME.")
    return found


def art(path):
    """The picture beside the first and last page: a torn ticket on the app's own ink."""
    wide, tall, ink, band = 328, 628, (0x24, 0x1C, 0x21), (0xFF, 0x89, 0x5E)
    left, right, top, bottom, tear, notch = 64, 264, 150, 478, 352, 15

    def inside(x, y):
        if not (left <= x <= right and top <= y <= bottom):
            return False
        # Round corners, a bite out of each side at the tear line, and a scalloped edge.
        cx, cy = min(max(x, left + 26), right - 26), min(max(y, top + 26), bottom)
        if math.hypot(x - cx, y - cy) > 26:
            return False
        if any(math.hypot(x - side, y - tear) < notch for side in (left, right)):
            return False
        if math.hypot((x - left - 12.5) % 25 - 12.5, y - bottom) < 8.5:
            return False
        dash = (x - left) % 14 < 7 and left + notch + 6 < x < right - notch - 6
        return not (dash and abs(y - tear) < 1.6)

    rows, near = [], range(3)
    for y in reversed(range(tall)):
        row = bytearray()
        for x in range(wide):
            part = sum(inside(x + (i + .5) / 3, y + (j + .5) / 3) for i in near for j in near) / 9
            row += bytes(round(a + (b - a) * part) for a, b in zip(ink[::-1], band[::-1]))
        rows.append(bytes(row))
    data = b"".join(rows)
    path.write_bytes(struct.pack("<2sIHHI", b"BM", 54 + len(data), 0, 0, 54)
                     + struct.pack("<IiiHHIIiiII", 40, wide, tall, 1, 24, 0, len(data), 3780, 3780, 0, 0) + data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("zip", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--qa", action="store_true", help="keep registry entries and shortcuts in a folder")
    parser.add_argument("--sign", help='signing command, with "%%1" where the file name goes')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--export-uninstaller", type=Path, help="save the NSIS uninstaller for remote signing")
    mode.add_argument("--embed-uninstaller", type=Path, help="embed the verified uninstaller before remote signing")
    args = parser.parse_args()
    if (args.export_uninstaller or args.embed_uninstaller) and (args.qa or args.sign):
        parser.error("Remote signing requires an ordinary release build without a local signer.")
    if args.sign and "%1" not in args.sign:
        raise SystemExit("The signing command needs %1 where the file name goes.")
    version = json.loads((HERE.parent / "tauri.conf.json").read_text(encoding="utf-8"))["version"]
    numbers = ".".join((re.findall(r"\d+", version) + ["0"] * 4)[:4])
    args.out.mkdir(parents=True, exist_ok=True)
    name = f"Momentsnip-Setup-{version}{'-check' if args.qa else '' if args.sign else '-unsigned'}.exe"
    target = (args.out / name).resolve()
    if target.exists():
        raise SystemExit(f"{name} is already there. Choose a new folder.")

    with tempfile.TemporaryDirectory(prefix="momentsnip-setup-") as work:
        work = Path(work)
        stage = work / "files"
        with zipfile.ZipFile(args.zip) as archive:
            names = sorted(info.filename for info in archive.infolist() if not info.is_dir())
            for item in names:
                if not SAFE.fullmatch(item) or ".." in item:
                    raise SystemExit(f"Unexpected name in the ZIP: {item}")
                place = stage / item
                place.parent.mkdir(parents=True, exist_ok=True)
                place.write_bytes(archive.read(item))
        if not set(PROGRAMS) <= set(names):
            raise SystemExit("This ZIP isn't a finished Desktop package.")
        if not args.qa and b"MS_QA_" in (stage / PROGRAMS[0]).read_bytes():
            raise SystemExit("This ZIP holds a test build.")
        if args.sign:
            for program in PROGRAMS:
                subprocess.run(args.sign.replace("%1", str(stage / program)), shell=True, check=True)
        folders = sorted({str(PurePosixPath(n).parent) for n in names} - {"."})
        put, drop = ["!macro PutFiles"], ["!macro DropFiles"]
        for folder in [".", *folders]:
            inside = "$INSTDIR" if folder == "." else f"$INSTDIR\\{folder}"
            put.append(f'  SetOutPath "{inside}"')
            for item in names:
                if str(PurePosixPath(item).parent) == folder:
                    put.append(f'  File "{stage / item}"')
                    drop.append(f'  Delete "{inside}\\{PurePosixPath(item).name}"')
            if folder != ".":
                drop.append(f'  RMDir "{inside}"')
        (work / "files.nsh").write_text("\n".join([*put, "!macroend", *drop, "!macroend", ""]), encoding="utf-8")
        art(work / "side.bmp")
        size = sum((stage / n).stat().st_size for n in names)
        defines = {"OUT": work / name, "HERE": HERE, "ART": work / "side.bmp", "VERSION": version, "NUMBERS": numbers,
                   "SIZE": max(1, round(size / 1e6)), "KBYTES": size // 1024}
        if args.qa:
            defines["QA"] = 1
        if args.sign:
            defines["SIGN"] = args.sign
        if args.export_uninstaller:
            defines["EXPORT_UNINSTALLER"] = args.export_uninstaller.resolve()
        if args.embed_uninstaller:
            defines["EMBED_UNINSTALLER"] = args.embed_uninstaller.resolve(strict=True)
        command = [makensis(), "-V2", "-WX", "-NOCD", "-INPUTCHARSET", "UTF8"]
        command += [f"-D{key}={value}" for key, value in defines.items()]
        # The include comes first, so the script can use the two lists in it.
        subprocess.run([*command, f'-X!include "{work / "files.nsh"}"', str(HERE / "momentsnip.nsi")], check=True)
        # Only a finished one, signed if that was asked for, reaches the output folder.
        shutil.move(work / name, target)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    target.with_name(name + ".sha256").write_text(f"{digest}  {name}\n", encoding="ascii")
    print(target, digest, sep="\n")


if __name__ == "__main__":
    main()

"""Assemble SignPath requests from this run's build. Never execute returned programs."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PROGRAMS = ("momentsnip-desktop.exe", "momentsnip-mcp.exe", "momentsnip-curl.exe")
PARTS = (*PROGRAMS, "uninstall.exe")
PORTABLE = Path("preview/Momentsnip-Desktop-Tiltup-preview.zip")
VERSION = json.loads((ROOT / "desktop/tauri.conf.json").read_text(encoding="utf-8"))["version"]


def require(ok, message):
    if not ok:
        raise ValueError(message)


def prepare():
    dest = Path("parts")
    dest.mkdir()
    with zipfile.ZipFile(PORTABLE) as src:
        names = src.namelist()
        require(len(names) == len(set(n.lower() for n in names)), "Duplicate ZIP entries")
        require({n for n in names if n.lower().endswith(".exe")} == set(PROGRAMS), "Unexpected programs")
        for name in PROGRAMS:
            (dest / name).write_bytes(src.read(name))
    shutil.copyfile("preview/uninstall.exe", dest / "uninstall.exe")


def pe_fields(data):
    # Authenticode changes the checksum and security directory, then appends
    # an aligned certificate table. Compare everything else to the input.
    pe = struct.unpack_from("<I", data, 60)[0]
    require(data[:2] == b"MZ" and data[pe:pe + 4] == b"PE\0\0", "Invalid PE")
    opt = pe + 24
    magic = struct.unpack_from("<H", data, opt)[0]
    require(magic in (0x10B, 0x20B), "Unsupported PE")
    return opt + 64, opt + (128 if magic == 0x10B else 144)


def check_payload(original, signed):
    checksum, directory = pe_fields(original)
    require(pe_fields(signed) == (checksum, directory), "Changed PE header")
    require(original[directory:directory+8] == bytes(8), "Expected unsigned input")
    offset, size = struct.unpack_from("<II", signed, directory)
    require(offset == (len(original) + 7) // 8 * 8 and size > 0 and offset + size == len(signed),
            "Unexpected certificate table")
    expected = bytearray(original.ljust(offset, b"\0"))
    for start, length in ((checksum, 4), (directory, 8)):
        expected[start:start+length] = signed[start:start+length]
    require(expected == signed[:offset], "Signing changed the program")


def verify(folder, names):
    received = Path("signed-" + folder)
    require({p.name for p in received.iterdir()} == set(names), "Unexpected signing response")
    for name in names:
        check_payload((Path(folder) / name).read_bytes(), (received / name).read_bytes())
    subprocess.run(["pwsh", "-NoProfile", "-File", str(ROOT / "signing/verify.ps1"),
                    str(received.resolve())], check=True)


def repack():
    with zipfile.ZipFile(PORTABLE) as src, zipfile.ZipFile("portable.zip", "x", zipfile.ZIP_DEFLATED) as dst:
        for name in src.namelist():
            data = (Path("signed-parts") / name).read_bytes() if name in PROGRAMS else src.read(name)
            if name == "README.md":
                data = data.replace(b"This is an unsigned public preview.", b"This is a Windows preview.")
            if name == "START-HERE.md":
                data = data.replace(b"an unsigned preview", b"a preview").replace(
                    b"Windows may say it doesn't know the publisher.", b"Check the digital signature before opening it.")
            dst.writestr(name, data)


def assemble():
    verify("parts", PARTS)
    repack()
    subprocess.run([sys.executable, "-I", str(ROOT / "desktop/installer/build.py"),
                    "portable.zip", "scratch", "--embed-uninstaller", "signed-parts/uninstall.exe"], check=True)
    Path("installer").mkdir()
    shutil.move(f"scratch/Momentsnip-Setup-{VERSION}-unsigned.exe", "installer/setup.exe")


def finish():
    verify("installer", ("setup.exe",))
    verify("parts", PARTS)
    with zipfile.ZipFile("portable.zip") as z:
        for name in PROGRAMS:
            require(z.read(name) == (Path("signed-parts") / name).read_bytes(), "Changed ZIP program")
    dest = Path("verified")
    dest.mkdir()
    shutil.copyfile("signed-installer/setup.exe", dest / f"Momentsnip-Setup-{VERSION}.exe")
    shutil.copyfile("portable.zip", dest / f"Momentsnip-Desktop-Tiltup-{VERSION}.zip")
    sums = [f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in sorted(dest.iterdir())]
    (dest / "SHA256SUMS.txt").write_text("".join(sums), encoding="ascii", newline="\n")


if __name__ == "__main__":
    commands = {"prepare": prepare, "assemble": assemble, "finish": finish}
    parser = argparse.ArgumentParser()
    parser.add_argument("step", choices=commands)
    commands[parser.parse_args().step]()

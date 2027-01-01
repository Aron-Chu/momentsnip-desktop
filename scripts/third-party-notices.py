#!/usr/bin/env python3
"""Write, or check, the lists of other people's software that Tiltup ships.

    python scripts/third-party-notices.py web            write frontend/THIRD-PARTY-NOTICES.txt
    python scripts/third-party-notices.py rust           write desktop/Notices/Rust-notices.txt
    python scripts/third-party-notices.py web --check    fail if the checked-in file is out of date
    python scripts/third-party-notices.py rust --check

Writing needs the packages on this computer: `npm ci` in frontend/ for web, and a
build of desktop/ for rust. Checking needs only the lockfiles, so CI can always do
it. When the packages are here too, the web check also compares the full text.
Nothing is downloaded.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB_FILE = "frontend/THIRD-PARTY-NOTICES.txt"
RUST_FILE = "desktop/Notices/Rust-notices.txt"
LICENCE_NAME = re.compile(r"(licen[cs]e|copying|copyright|notice|unlicense|patents)", re.I)
NOT_TEXT = {".rs", ".js", ".ts", ".json", ".html", ".toml", ".map", ".py", ".cjs", ".mjs"}

# Reached from the lockfile's runtime dependencies, but only for Node on a server.
# No browser build can contain them; the web build fails if one ever does.
WEB_SKIP = ("onnxruntime-node", "sharp")
# In the built page, though the runtime dependencies don't lead to them: Tailwind's
# base styles, and a package that transformers borrows from onnxruntime-node.
WEB_EXTRA = ("tailwindcss", "onnxruntime-common")
# Packages that name a licence but ship no copy of it. The texts are checked in.
WEB_TEXTS = {
    "guid-typescript": ("guid-typescript-ISC.txt",),
    "onnxruntime-common": ("onnxruntime-MIT.txt",),
    "onnxruntime-web": ("onnxruntime-MIT.txt", "onnxruntime-ThirdPartyNotices.txt"),
}


class NoticeError(Exception):
    pass


def tidy(data: bytes) -> str:
    text = data.decode("utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    return "\n".join(line.rstrip() for line in text.split("\n")).strip("\n")


def licence_files(folder: Path) -> list[Path]:
    found = [p for p in folder.iterdir()
             if p.is_file() and LICENCE_NAME.search(p.name) and p.suffix.lower() not in NOT_TEXT]
    for extra in ("LICENSES", "licenses", "license"):
        if (folder / extra).is_dir():
            found += [p for p in (folder / extra).iterdir() if p.is_file() and p.suffix.lower() not in NOT_TEXT]
    # Windows sees LICENSES and licenses as one folder.
    return sorted({str(p.resolve()).lower(): p for p in found}.values(), key=lambda p: p.name.lower())


# ---------- web ----------

def web_packages(lock: dict) -> dict[str, dict]:
    """Every package a browser build can contain, by its path in the lockfile."""
    packages = lock["packages"]

    def locate(parent: str, name: str) -> str | None:
        at = parent
        while True:
            path = f"{at}/node_modules/{name}" if at else f"node_modules/{name}"
            if path in packages:
                return path
            if not at:
                return None
            at = at.rpartition("/node_modules/")[0] if "/node_modules/" in at else ""

    seen: dict[str, dict] = {}
    queue = [("", name) for name in (*packages[""].get("dependencies", {}), *WEB_EXTRA)]
    while queue:
        parent, name = queue.pop()
        if name in WEB_SKIP or name.startswith("@types/"):
            continue
        path = locate(parent, name)
        if path is None:
            raise NoticeError(f"{name} is not in frontend/package-lock.json")
        if path in seen:
            continue
        entry = packages[path]
        seen[path] = {"name": name, "version": entry["version"], "licence": entry.get("license", ""),
                      "sum": entry.get("integrity", "")}
        if name not in WEB_EXTRA:  # a development tool's own packages never reach the page
            queue += [(path, child) for child in entry.get("dependencies", {})]
    return seen


def web_rows(root: Path) -> list[tuple[str, ...]]:
    lock = json.loads((root / "frontend/package-lock.json").read_text(encoding="utf-8"))
    return sorted({(p["name"], p["version"], p["licence"], p["sum"]) for p in web_packages(lock).values()})


def web_text(root: Path) -> str:
    lock = json.loads((root / "frontend/package-lock.json").read_text(encoding="utf-8"))
    items = {}
    for path, package in sorted(web_packages(lock).items()):
        folder = root / "frontend" / path
        manifest = folder / "package.json"
        if not manifest.is_file():
            raise NoticeError(f"{package['name']} is not installed; run npm ci in frontend/")
        installed = json.loads(manifest.read_text(encoding="utf-8"))["version"]
        if installed != package["version"]:
            raise NoticeError(f"{package['name']} {installed} is installed, but the lockfile has {package['version']}; run npm ci in frontend/")
        texts = [(p.name, tidy(p.read_bytes())) for p in licence_files(folder)]
        if not texts:
            names = WEB_TEXTS.get(package["name"])
            if not names:
                raise NoticeError(f"{package['name']} ships no licence text; add one to frontend/notices/")
            texts = [(name, tidy((root / "frontend/notices" / name).read_bytes())) for name in names]
        items[(package["name"], package["version"])] = texts
    return render(
        "Tiltup in the browser: software by other people\n\n"
        "The web build contains code from the packages below, each under its own licence.\n"
        "Mediabunny is under the Mozilla Public License 2.0. Its source code is at\n"
        "https://www.npmjs.com/package/mediabunny, in the src folder of the version listed.\n"
        "The speech model is not part of this build. Tiltup asks before it downloads it.\n"
        "Photos and videos have their own credits in MEDIA-NOTICE.txt.\n\n"
        "This file is made by scripts/third-party-notices.py. Do not edit it by hand.\n",
        web_rows(root), items)


# ---------- rust ----------

def cargo_lock(root: Path) -> dict[tuple[str, str], str]:
    lock = tomllib.loads((root / "desktop/Cargo.lock").read_text(encoding="utf-8"))
    return {(p["name"], p["version"]): p["checksum"] for p in lock["package"] if "checksum" in p}


def lock_print(sums: dict[tuple[str, str], str]) -> str:
    """One value for every outside package in the lockfile. Our own version doesn't change it."""
    return hashlib.sha256("\n".join(f"{n} {v} {s}" for (n, v), s in sorted(sums.items())).encode()).hexdigest()


def cargo_tree(root: Path) -> dict[tuple[str, str], str]:
    out = subprocess.run(
        ["cargo", "tree", "--locked", "--offline", "--target", "x86_64-pc-windows-msvc",
         "-e", "normal,build", "--prefix", "none", "-f", "{p}|{l}"],
        cwd=root / "desktop", check=True, capture_output=True, text=True, encoding="utf-8").stdout
    found = {}
    for line in out.splitlines():
        package, _, licence = line.partition("|")
        name, version = package.split()[:2]
        if name != "momentsnip-desktop":
            found[(name, version.lstrip("v"))] = licence.replace(" (*)", "").strip()
    return found


def rust_text(root: Path) -> str:
    sums, tree = cargo_lock(root), cargo_tree(root)
    home = Path(os.environ.get("CARGO_HOME") or Path.home() / ".cargo")
    kept = sections((root / RUST_FILE).read_text(encoding="utf-8")) if (root / RUST_FILE).is_file() else {}
    items, missing = {}, []
    for name, version in sorted(tree):
        folder = next(iter(sorted(home.glob(f"registry/src/*/{name}-{version}"))), None)
        if folder is None:
            raise NoticeError(f"{name} {version} is not on this computer; build desktop/ first")
        texts = [(p.name, tidy(p.read_bytes())) for p in licence_files(folder)]
        if not texts:
            # The crate leaves its licence out. Keep the text a person added for it earlier.
            texts = kept.get(f"{name}-{version}", [])
        if not texts:
            missing.append(f"{name}-{version} ({tree[(name, version)]})")
        items[(name, version)] = texts
    if missing:
        raise NoticeError("no licence text for " + ", ".join(missing)
                          + f"; add each to {RUST_FILE} under a '=== name-version / file ===' heading, then run this again")
    rows = [(n, v, tree[(n, v)], sums[(n, v)]) for n, v in sorted(tree)]
    return render(
        "Momentsnip Desktop with Tiltup: Rust packages by other people\n\n"
        "The Windows app is built from the packages below, each under its own licence.\n"
        "Tools that only run during the build are listed too.\n"
        "Where to get the source of the MPL packages is in SOURCE.txt.\n\n"
        "This file is made by scripts/third-party-notices.py. Do not edit it by hand.\n"
        f"Lockfile packages: {lock_print(sums)}\n", rows, items)


# ---------- both ----------

def render(intro: str, rows: list[tuple[str, ...]], items: dict) -> str:
    """The table, then each text once under the headings of every package that uses it."""
    table = "\n".join("- " + " | ".join(part or "not stated" for part in row) for row in rows)
    texts: dict[str, list[str]] = {}
    for (name, version), found in sorted(items.items()):
        for file, text in found:
            heads = texts.setdefault(text, [])
            head = f"=== {name}-{version} / {file} ==="
            if head not in heads:
                heads.append(head)
    body = "\n\n\n".join("\n".join(heads) + "\n\n" + text for text, heads in texts.items())
    return f"{intro}\nPackages (name, version, licence, lockfile checksum)\n\n{table}\n\n\n{body}\n"


def table_rows(text: str) -> list[tuple[str, ...]]:
    head = text.split("\n=== ", 1)[0]
    return [tuple("" if part == "not stated" else part for part in line[2:].split(" | "))
            for line in head.splitlines() if line.startswith("- ")]


def sections(text: str) -> dict[str, list[tuple[str, str]]]:
    """name-version to its (file, text) pairs."""
    found: dict[str, list[tuple[str, str]]] = {}
    for block in re.finditer(r"((?:^=== [^\n]+ ===\n)+)(.*?)(?=^=== |\Z)", text, re.M | re.S):
        for head in re.findall(r"^=== (\S+) / (.+) ===$", block[1], re.M):
            found.setdefault(head[0], []).append((head[1], block[2].strip("\n")))
    return found


def problems(text: str, rows: list[tuple[str, ...]]) -> list[str]:
    """What a checked-in file gets wrong about the packages it should cover."""
    have, texts = table_rows(text), sections(text)
    said, want = set(have), set(rows)
    out = [f"{r[0]} {r[1]} is missing from the list" for r in sorted(want - said)]
    out += [f"{r[0]} {r[1]} is listed but no longer used" for r in sorted(said - want)]
    out += [f"{r[0]} {r[1]} has no licence text" for r in sorted(want)
            if not any(body for _, body in texts.get(f"{r[0]}-{r[1]}", []))]
    return out


def check_web(root: Path) -> list[str]:
    path = root / WEB_FILE
    if not path.is_file():
        return [f"{WEB_FILE} is missing"]
    text = path.read_text(encoding="utf-8")
    found = problems(text, web_rows(root))
    if not found and (root / "frontend/node_modules/react/package.json").is_file() and web_text(root) != text:
        found = ["the licence texts differ from the installed packages"]
    return found


def check_rust(root: Path) -> list[str]:
    path = root / RUST_FILE
    if not path.is_file():
        return [f"{RUST_FILE} is missing"]
    text, sums = path.read_text(encoding="utf-8"), cargo_lock(root)
    rows = table_rows(text)
    if f"Lockfile packages: {lock_print(sums)}\n" not in text:
        return ["desktop/Cargo.lock changed since the notices were made"]
    found = problems(text, rows)
    found += [f"{r[0]} {r[1]} does not match desktop/Cargo.lock" for r in rows if sums.get((r[0], r[1])) != r[3]]
    where = root / "desktop/Notices/SOURCE.txt"
    said = where.read_text(encoding="utf-8") if where.is_file() else ""
    found += [f"{r[0]} {r[1]} is under the MPL, but SOURCE.txt does not say where its source is"
              for r in rows if "MPL-2.0" in r[2] and r[3] not in said]
    return found or ([] if rows else ["the list is empty"])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("part", choices=("web", "rust"))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    target = {"web": WEB_FILE, "rust": RUST_FILE}[args.part]
    try:
        if args.check:
            found = {"web": check_web, "rust": check_rust}[args.part](ROOT)
            if found:
                print(f"{target} is out of date:", *found, sep="\n  ", file=sys.stderr)
                print(f"Run: python scripts/third-party-notices.py {args.part}", file=sys.stderr)
                return 1
        else:
            text = {"web": web_text, "rust": rust_text}[args.part](ROOT)
            (ROOT / target).parent.mkdir(parents=True, exist_ok=True)
            (ROOT / target).write_text(text, encoding="utf-8", newline="\n")
    except (NoticeError, subprocess.CalledProcessError, OSError) as error:
        print(f"third-party-notices: {error}", file=sys.stderr)
        return 1
    print(f"{target}: {len(table_rows((ROOT / target).read_text(encoding='utf-8')))} packages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

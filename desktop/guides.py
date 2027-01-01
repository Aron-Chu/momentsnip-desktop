"""Checks that every file a shipped guide names is in the same ZIP."""
from pathlib import PurePosixPath
import re
import sys
import zipfile

GUIDES = ("START-HERE.md", "README.md", "LOCAL-MCP.md", "PRIVACY.md")
# Named so people can recognise them, and not part of the app.
OUTSIDE = {"ffmpeg.exe", "ffprobe.exe", "yt-dlp.exe", "node.exe"}
KINDS = ".md .txt .exe .dll .ps1 .cmd .html .ico .json .zip .py .cjs".split()


def named(text):
    """Links to files, and file names written as code."""
    for target in re.findall(r"\]\(([^)\s]+)\)", text):
        if not re.match(r"[a-z]+:|#", target):
            yield target.split("#")[0]
    for block in re.findall(r"```.*?```", text, re.S):
        text = text.replace(block, "")
    for code in re.findall(r"`([^`\n]+)`", text):
        for word in code.split():
            word = word.replace("\\", "/").removeprefix("./")
            if PurePosixPath(word).suffix in KINDS and "%" not in word and "://" not in word:
                yield word


def missing(files):
    """Pairs of guide and file name. The sample pack is a separate, optional download."""
    names = set(files)
    found = [(guide, "(the guide itself)") for guide in GUIDES if guide not in names]
    for guide in GUIDES:
        if guide in names:
            for name in named(files[guide].decode("utf-8")):
                if name not in names and name not in OUTSIDE and not name.startswith("Samples/"):
                    found.append((guide, name))
    return sorted(set(found))


def check(files):
    lost = missing(files)
    if lost:
        raise SystemExit("Not in the ZIP: " + ", ".join(f"{name} (named in {guide})" for guide, name in lost))


if __name__ == "__main__":
    with zipfile.ZipFile(sys.argv[1]) as archive:
        check({name.replace("\\", "/"): archive.read(name) for name in archive.namelist()})

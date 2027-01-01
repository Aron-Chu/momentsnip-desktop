"""Exercise release packaging with the freshly built preview, without signing access."""
from pathlib import Path
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import package


class SigningTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        original = Path.cwd()
        os.chdir(temp.name)
        self.addCleanup(os.chdir, original)
        Path("preview").mkdir()
        shutil.copyfile(original / "out" / package.PORTABLE.name, package.PORTABLE)
        shutil.copyfile(original / "uninstall.exe", "preview/uninstall.exe")
        package.prepare()

    def test_only_our_programs(self):
        self.assertEqual({p.name for p in Path("parts").iterdir()}, set(package.PARTS))
        for file, names in [("parts", package.PARTS), ("installer", ("setup.exe",))]:
            xml = ET.parse(HERE / (file + ".xml"))
            paths = [n.attrib["path"] for n in xml.findall(".//{*}pe-file")]
            self.assertCountEqual(names, paths)
            self.assertEqual(len(names), len(xml.findall(".//{*}authenticode-sign")))

    def test_unsigned_or_extra_files_are_rejected(self):
        shutil.copytree("parts", "signed-parts")
        with self.assertRaisesRegex(ValueError, "certificate table"):
            package.assemble()
        Path("signed-parts/extra.exe").touch()
        with self.assertRaisesRegex(ValueError, "Unexpected signing response"):
            package.assemble()
        self.assertFalse(Path("verified").exists())

    def test_only_signature_fields_may_change(self):
        for file in Path("parts").iterdir():
            original = file.read_bytes()
            checksum, directory = package.pe_fields(original)
            # Synthetic table for the byte comparison only. Windows must reject it.
            candidate = bytearray(original.ljust((len(original) + 7) // 8 * 8, b"\0"))
            struct.pack_into("<II", candidate, directory, len(candidate), 16)
            candidate[checksum] ^= 1
            candidate.extend(bytes(16))
            package.check_payload(original, candidate)
            candidate[1024] ^= 1
            with self.assertRaisesRegex(ValueError, "changed the program"):
                package.check_payload(original, candidate)

    def test_windows_rejects_unsigned_files(self):
        result = subprocess.run(["pwsh", "-NoProfile", "-File", str(HERE / "verify.ps1"), "parts"],
                                env=dict(os.environ, SIGNPATH_CERT_SHA256="0"*64), capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"Missing trusted timestamped signature", result.stderr)

    def test_nsis_second_pass_stays_in_temporary_directory(self):
        # Exercise the same compiler hook with the unsigned uninstaller. This
        # disposable installer never goes into an upload directory.
        subprocess.run([sys.executable, "-I", str(package.ROOT / "desktop/installer/build.py"),
                        str(package.PORTABLE), "trial", "--embed-uninstaller",
                        "parts/uninstall.exe"], check=True)
        result, = Path("trial").glob("*-unsigned.exe")
        package.pe_fields(result.read_bytes())
        self.assertFalse(Path("verified").exists())

    def test_portable_contents(self):
        shutil.copytree("parts", "signed-parts")
        for name in package.PROGRAMS:
            (Path("signed-parts") / name).write_bytes(b"test replacement")
        package.repack()
        with zipfile.ZipFile(package.PORTABLE) as src, zipfile.ZipFile("portable.zip") as dst:
            self.assertEqual(src.namelist(), dst.namelist())
            for name in src.namelist():
                if name in package.PROGRAMS:
                    self.assertEqual(dst.read(name), b"test replacement")
                elif name in ("README.md", "START-HERE.md"):
                    self.assertNotIn(b"unsigned", dst.read(name))
                else:
                    self.assertEqual(src.read(name), dst.read(name))


if __name__ == "__main__":
    unittest.main()

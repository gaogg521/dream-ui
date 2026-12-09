"""Verify shipped Core provenance, platform identities, signatures and updater hashes."""

import argparse
import hashlib
import io
import json
import os
import shutil
from pathlib import Path
import struct
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile

from download_artifact import download_parts
from release_state import Checkpoints, file_hash, release_lock
from release_objects import inventory


def sections(binary):
    magic, _cpu, _, _, count = struct.unpack_from("<IIIII", binary)
    if magic != 0xfeedfacf:
        raise ValueError("Expected a thin 64-bit Mach-O")
    result = {}
    offset = 32
    for _ in range(count):
        command, length = struct.unpack_from("<II", binary, offset)
        if command == 0x19:
            number = struct.unpack_from("<I", binary, offset + 64)[0]
            for index in range(number):
                section = offset + 72 + index * 80
                name, segment, _address, size, position = struct.unpack_from("<16s16sQQI", binary, section)
                flags = struct.unpack_from("<I", binary, section + 64)[0]
                if size and position and flags & 0xff not in (1, 0xc, 0x12):
                    if position + size > len(binary):
                        raise ValueError("Truncated Mach-O section")
                    key = segment.rstrip(b"\0").decode() + "," + name.rstrip(b"\0").decode()
                    result[key] = hashlib.sha256(binary[position:position + size]).hexdigest()
        if length < 8 or offset + length > len(binary):
            raise ValueError("Invalid Mach-O command")
        offset += length
    if "__TEXT,__text" not in result:
        raise ValueError("Missing executable Mach-O code")
    return result


def normalized_pe(binary, size):
    pe = struct.unpack_from("<I", binary, 0x3c)[0]
    optional = pe + 24
    if binary[pe:pe + 4] != b"PE\0\0" or struct.unpack_from("<H", binary, optional)[0] != 0x20b:
        raise ValueError("Expected a PE32+ Core")
    data = bytearray(binary[:size])
    data[optional + 64:optional + 68] = b"\0" * 4
    security = optional + 112 + 32
    data[security:security + 8] = b"\0" * 8
    return bytes(data)


def manifest(data, core):
    value = json.loads(data)
    if value.get("version") != core or value.get("sourceType") != "download":
        raise ValueError("Shipped Core is not the pinned official download")


def official_checksums(core):
    url = "https://github.com/gaogg521/dream-core/releases/download/" + core + "/dreamcore-checksums.txt"
    with urllib.request.urlopen(url, timeout=30) as response:
        return {line.split()[-1].lstrip("*"): line.split()[0] for line in response.read().decode().splitlines() if line.split()}


def reference(core, triple, cache, checksums=None):
    extension = ".zip" if "windows" in triple else ".tar.gz"
    name = f"dreamcore-{core}-{triple}{extension}"
    base = "https://github.com/gaogg521/dream-core/releases/download/" + core + "/"
    checksums = checksums or official_checksums(core)
    if name not in checksums:
        raise ValueError("Official Core checksum is missing")
    url = base + name
    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=30) as response:
        size = int(response.headers["Content-Length"])
    archive = download_parts(url, Path(cache) / name, size, checksums[name])
    if extension == ".zip":
        with zipfile.ZipFile(archive) as bundle:
            members = [entry for entry in bundle.namelist() if entry.rsplit("/", 1)[-1] == "dreamcore.exe"]
            if len(members) != 1:
                raise ValueError("Ambiguous reference Core")
            return bundle.read(members[0])
    with tarfile.open(archive) as bundle:
        members = [entry for entry in bundle if entry.isfile() and entry.name.rsplit("/", 1)[-1] == "dreamcore"]
        if len(members) != 1:
            raise ValueError("Ambiguous reference Core")
        return bundle.extractfile(members[0]).read()


def signature(path, signer):
    environment = os.environ.copy()
    environment["ONEWORK_VERIFY_FILE"] = str(path)
    environment["ONEWORK_VERIFY_SIGNER"] = signer
    # A PowerShell 7 caller can export its module search path into Windows
    # PowerShell 5.1. Let the child initialize its own built-in security module.
    environment.pop("PSModulePath", None)
    script = ("$ErrorActionPreference='Stop'; try {"
              "$s=Get-AuthenticodeSignature -LiteralPath $env:ONEWORK_VERIFY_FILE; "
              "if($s.Status -ne 'Valid' -or !$s.TimeStamperCertificate -or "
              "!$s.SignerCertificate.Subject.Contains($env:ONEWORK_VERIFY_SIGNER)){exit 1}"
              "}catch{exit 3}")
    result = subprocess.run([shutil.which("pwsh") or "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                            capture_output=True, env=environment, timeout=60)
    if result.returncode:
        if result.returncode == 3:
            raise RuntimeError("Windows signature verification tool could not run: " + Path(path).name)
        raise ValueError("Invalid Windows signature/timestamp/publisher: " + Path(path).name)


def verify(directory, version, core, cache, sevenzip, signer):
    files = inventory(directory, version)
    directory = Path(directory)
    results = []
    state = Checkpoints(Path(cache) / "package-checkpoints")
    checksums = official_checksums(core)
    implementation = {name: file_hash(Path(__file__).with_name(name))
                      for name in ("verify_packages.py", "release_state.py", "release_objects.py", "download_artifact.py")}

    contract = Path(__file__).resolve().parents[2] / "resources/windows/support/verify-bundled-dreamcore-install.ps1"
    contract_log = Path(cache) / "windows-install-contract.log"

    def checked(label, paths, triple, action, outputs=()):
        extension = ".zip" if "windows" in triple else ".tar.gz"
        archive_name = f"dreamcore-{core}-{triple}{extension}"
        state.run(label, {"version": version, "core": core, "referenceSha256": checksums[archive_name],
                         "files": {str(path.resolve()): files[str(path.resolve())] for path in paths},
                         "signer": signer, "implementation": implementation,
                         "installContract": file_hash(contract) if label == "windows-x64" else None},
                  action, outputs=outputs, max_age=3600)

    for arch, cpu, triple in (("arm64", 16777228, "aarch64-apple-darwin"),
                             ("x64", 16777223, "x86_64-apple-darwin")):
        path = directory / f"One-Work-{version}-mac-{arch}.zip"
        def check_mac():
            official = reference(core, triple, cache, checksums)
            with zipfile.ZipFile(path) as bundle:
                candidates = [name for name in bundle.namelist() if "/bundled-dreamcore/" in name
                              and name.endswith("/manifest.json") and name.split("/bundled-dreamcore/", 1)[1].count("/") == 1]
                if len(candidates) != 1:
                    raise ValueError("Missing/ambiguous packaged Core manifest")
                root = candidates[0].split(".app/", 1)[0] + ".app"
                for name in (root + "/Contents/_CodeSignature/CodeResources", root + "/Contents/CodeResources"):
                    if not bundle.read(name):
                        raise ValueError("Missing macOS signature seal/notarization ticket")
                main = bundle.read(root + "/Contents/MacOS/onework")
                if struct.unpack_from("<II", main) != (0xfeedfacf, cpu):
                    raise ValueError("Wrong macOS architecture")
                manifest(bundle.read(candidates[0]), core)
                binary = bundle.read(candidates[0].rsplit("/", 1)[0] + "/dreamcore")
                if sections(binary) != sections(official):
                    raise ValueError("Packaged macOS Core differs from the official release")
        checked("mac-" + arch, [path, path.with_name(path.name + ".blockmap"),
                                path.with_suffix(".dmg"), path.with_suffix(".dmg.blockmap")], triple, check_mac)
        results.append(path.name)
        print("Verified macOS package/Core", arch, flush=True)
    for arch, triple in (("amd64", "x86_64-unknown-linux-gnu"), ("arm64", "aarch64-unknown-linux-gnu")):
        path = directory / f"One-Work-{version}-linux-{arch}.deb"
        def check_linux():
            expected = hashlib.sha256(reference(core, triple, cache, checksums)).digest()
            found = set()
            with path.open("rb") as source:
                if source.read(8) != b"!<arch>\n":
                    raise ValueError("Invalid Debian archive")
                while header := source.read(60):
                    name, size = header[:16].decode().strip().rstrip("/"), int(header[48:58])
                    start = source.tell()
                    if name.startswith("control.tar"):
                        with tarfile.open(fileobj=io.BytesIO(source.read(size))) as bundle:
                            control = next(entry for entry in bundle if entry.name.lstrip("./") == "control")
                            fields = dict(line.split(": ", 1) for line in bundle.extractfile(control).read().decode().splitlines() if ": " in line and not line.startswith(" "))
                            if fields.get("Version") != version or fields.get("Architecture") != arch:
                                raise ValueError("Wrong Debian version/architecture")
                            found.add("architecture")
                    elif name.startswith("data.tar"):
                        with tarfile.open(fileobj=source, mode="r|*") as bundle:
                            for entry in bundle:
                                suffix = entry.name.split("/bundled-dreamcore/", 1)[-1]
                                if "/bundled-dreamcore/" not in entry.name or suffix.count("/") != 1:
                                    continue
                                if suffix.endswith("/manifest.json"):
                                    manifest(bundle.extractfile(entry).read(), core)
                                    found.add("manifest")
                                elif suffix.endswith("/dreamcore"):
                                    if hashlib.sha256(bundle.extractfile(entry).read()).digest() != expected:
                                        raise ValueError("Packaged Linux Core differs from the official release")
                                    found.add("binary")
                        break
                    source.seek(start + size + size % 2)
            if found != {"architecture", "manifest", "binary"}:
                raise ValueError("Incomplete Debian verification")
        checked("linux-" + arch, [path], triple, check_linux)
        results.append(path.name)
        print("Verified Linux package/Core", arch, flush=True)
    path = directory / f"One-Work-{version}-win-x64.exe"
    def check_windows():
        signature(path, signer)
        official = reference(core, "x86_64-pc-windows-msvc", cache, checksums)
        with tempfile.TemporaryDirectory(dir=cache) as temporary:
            target = Path(temporary).resolve()
            if target.parent != Path(cache).resolve():
                raise ValueError("Extraction escaped package verification cache")
            prefix = "resources/bundled-dreamcore/win32-x64/"
            # NSIS keeps the whole application tree in a nested payload archive, so the
            # installer's own entries are only `$PLUGINSDIR/*` plus the uninstaller --
            # extracting `resources/...` straight out of the .exe silently matches nothing.
            # The payload is a stored zip under `useZip: true` and a solid 7z otherwise;
            # require exactly one known name rather than falling back, so a future layout
            # change fails loudly here instead of skipping the Core comparison.
            listing = subprocess.run([sevenzip, "l", "-ba", "-slt", str(path)],
                                     check=True, capture_output=True, text=True, timeout=600).stdout
            entries = {line[len("Path = "):].strip().replace("\\", "/")
                       for line in listing.splitlines() if line.startswith("Path = ")}
            payloads = [name for name in ("$PLUGINSDIR/app-64.zip", "$PLUGINSDIR/app-64.7z") if name in entries]
            if len(payloads) != 1:
                raise ValueError("Windows installer does not carry exactly one application payload")
            staging = target / "payload"
            subprocess.run([sevenzip, "x", "-y", "-bd", str(path), "-o" + str(staging), payloads[0]],
                           check=True, capture_output=True, timeout=1800)
            archive = staging / payloads[0]
            subprocess.run([sevenzip, "x", "-y", "-bd", str(archive), "-o" + str(target),
                            prefix + "*", "onework.exe"],
                           check=True, capture_output=True, timeout=1800)
            shutil.rmtree(staging, ignore_errors=True)
            manifest((target / prefix / "manifest.json").read_bytes(), core)
            binary = (target / prefix / "dreamcore.exe").read_bytes()
            if normalized_pe(binary, len(official)) != normalized_pe(official, len(official)):
                raise ValueError("Packaged Windows Core differs from the official release")
            signature(target / prefix / "dreamcore.exe", signer)
            signature(target / "onework.exe", signer)
            environment = os.environ.copy()
            environment.pop("PSModulePath", None)
            subprocess.run([shutil.which("pwsh") or "powershell.exe", "-NoProfile", "-NonInteractive", "-File", str(contract),
                            "-InstallDir", str(target), "-RuntimeKey", "win32-x64", "-LogPath", str(contract_log),
                            "-Session", "release-pipeline", "-Release", version, "-Updated", "0"],
                           env=environment, capture_output=True, check=True, timeout=180)
    checked("windows-x64", [path], "x86_64-pc-windows-msvc", check_windows, [contract_log])
    results.append(path.name)
    print("Verified Windows installer, executable signatures and Core", flush=True)
    return {"version": version, "coreVersion": core, "verifiedPackages": results, "files": files}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("assets", "version", "core", "cache", "sevenzip", "windows-signer", "output"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    Path(args.cache).mkdir(parents=True, exist_ok=True)
    with release_lock(Path(args.cache) / "package-checkpoints"):
        result = verify(args.assets, args.version, args.core, args.cache, args.sevenzip, args.windows_signer)
    Path(args.output).write_text(json.dumps(result, indent=2), encoding="utf-8")
    print("Verified updater hashes, architectures, signed Windows executables and all five packaged Cores")


if __name__ == "__main__":
    main()

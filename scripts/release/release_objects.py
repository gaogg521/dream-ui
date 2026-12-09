"""Dual-bucket publication with per-object upload and public-read checkpoints."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import urllib.error
import urllib.request

from release_state import file_hash, snapshot
from install_tunnel_assets import validate_archive

BUCKETS = ("onework-1521070673", "1onework-1251001122")
ENDPOINT = "https://cos.ap-shanghai.myqcloud.com"
LABELS = ("win32-x64", "darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64")
MANIFESTS = {"latest.yml": ("win-x64.exe",),
             "latest-mac.yml": ("mac-x64.zip", "mac-x64.dmg"),
             "latest-arm64-mac.yml": ("mac-arm64.zip", "mac-arm64.dmg"),
             "latest-linux.yml": ("linux-amd64.deb",),
             "latest-linux-arm64.yml": ("linux-arm64.deb",)}

def read_manifests(directory):
    # Reuse the project's YAML parser; do not invent a partial YAML grammar.
    script = "const fs=require('fs'),y=require('js-yaml');console.log(JSON.stringify(process.argv.slice(1).map(p=>y.load(fs.readFileSync(p,'utf8')))))"
    return json.loads(subprocess.check_output(["node", "-e", script, *[str(directory / name) for name in sorted(MANIFESTS)]], cwd=Path(__file__).resolve().parents[2], text=True, encoding="utf-8"))


def inventory(directory, version):
    directory = Path(directory).resolve(strict=True)
    if {p.name for p in directory.glob("latest*.yml")} != set(MANIFESTS):
        raise ValueError("Exactly five platform update manifests are required")
    names = {"release-notes.md", *MANIFESTS}
    for name, data in zip(sorted(MANIFESTS), read_manifests(directory)):
        expected = {"One-Work-" + version + "-" + suffix for suffix in MANIFESTS[name]}
        if (data.get("version") != version or {entry.get("url") for entry in data.get("files", [])} != expected
                or len(data["files"]) != len(expected)):
            raise ValueError("Wrong version/platform files in " + name)
        primary = [entry for entry in data["files"] if entry["url"] == data.get("path")]
        if len(primary) != 1 or data.get("sha512") != primary[0]["sha512"]:
            raise ValueError("Legacy updater path/checksum disagrees with files: " + name)
        for entry in data["files"]:
            path = directory / entry["url"]
            checksum = base64.b64encode(bytes.fromhex(file_hash(path, "sha512"))).decode()
            if entry.get("sha512") != checksum or ("size" in entry and entry["size"] != path.stat().st_size):
                raise ValueError("Installer size/SHA-512 mismatch: " + path.name)
            names.add(path.name)
            if path.suffix in (".dmg", ".zip"):
                names.add(path.name + ".blockmap")
    archives = {"remote-ui-" + version + "-" + label + ".tar.gz" for label in LABELS}
    if {p.name for p in directory.glob("remote-ui-*.tar.gz")} != archives:
        raise ValueError("Exactly five packaged renderer archives are required")
    for label in LABELS:
        manifest, _ = validate_archive(directory / ("remote-ui-" + version + "-" + label + ".tar.gz"))
        if manifest["version"] != version or manifest["label"] != label:
            raise ValueError("Renderer archive identity mismatch")
    actual = {p.name for p in directory.iterdir() if p.is_file()}
    if actual != names | archives:
        raise ValueError("Unexpected/missing release files: " + str(sorted(actual ^ (names | archives))))
    if any((directory / name).stat().st_size == 0 for name in actual):
        raise ValueError("Empty release asset")
    return snapshot([directory / name for name in sorted(actual)])

def head(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=30) as response:
            return {"etag": response.headers.get("ETag"), "modified": response.headers.get("Last-Modified"),
                    "size": int(response.headers["Content-Length"])}
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise


def remote_hash(url, size):
    digest = hashlib.sha256()
    received = 0
    with urllib.request.urlopen(url, timeout=60) as response:
        for block in iter(lambda: response.read(4 * 1024 * 1024), b""):
            received += len(block)
            if received > size:
                raise ValueError("Public object exceeds expected size")
            digest.update(block)
    if received != size:
        raise ValueError("Truncated public object")
    return digest.hexdigest()


def same_object(url, previous):
    current = head(url)
    return bool(current and previous and current.get("etag") and current.get("modified") and current == previous)


class Publisher:
    def __init__(self, checkpoints, credentials, upload=None):
        self.state = checkpoints
        self.credentials = credentials
        self.upload = upload or self.aws_upload

    def aws_upload(self, path, bucket, key):
        environment = self.credentials(bucket)
        config = self.state.directory / "aws-config"
        config.write_text("[default]\ns3 =\n    addressing_style = virtual\n", encoding="utf-8")
        environment["AWS_CONFIG_FILE"] = str(config.resolve())
        # AWS CLI v2 >= 2.23 defaults request checksums to `when_supported`, which streams
        # every multipart part as `aws-chunked` with a trailing checksum and therefore sends
        # no Content-Length. COS rejects that with `MissingContentLength` on UploadPart, so
        # any file over the multipart threshold fails while small single-PUT objects succeed.
        environment["AWS_REQUEST_CHECKSUM_CALCULATION"] = "when_required"
        environment["AWS_RESPONSE_CHECKSUM_VALIDATION"] = "when_required"
        # Never print credentials or command output (providers may echo secrets).
        result = subprocess.run(["aws", "s3", "cp", str(path), "s3://" + bucket + "/" + key,
                                 "--acl", "public-read", "--no-progress", "--endpoint-url", ENDPOINT],
                                env=environment, capture_output=True, timeout=3600)
        if result.returncode:
            # Quote only the provider's error code: a bounded identifier can carry no secret,
            # while the blanket "credential lifetime/network" hint sent the last failure
            # (`MissingContentLength`) off in two wrong directions before anyone reproduced it.
            code = re.search(rb"An error occurred \(([A-Za-z]{1,64})\)", result.stderr or b"")
            detail = "; provider reported " + code[1].decode() if code else "; check credential lifetime/network"
            raise RuntimeError("COS upload failed for " + bucket + "/" + key + detail)

    def publish(self, path, bucket, key, mutable=False):
        path = Path(path)
        expected = {"sha256": file_hash(path), "size": path.stat().st_size}
        url = "https://" + bucket + ".cos.ap-shanghai.myqcloud.com/" + key
        identity = {"bucket": bucket, "key": key, "content": expected, "endpoint": ENDPOINT,
                    "implementation": file_hash(__file__)}

        def upload():
            previous = head(url)
            if previous and not mutable:
                if remote_hash(url, expected["size"]) != expected["sha256"]:
                    raise ValueError("Refusing to replace an immutable published object: " + key)
            else:
                self.upload(path, bucket, key)
            return head(url)

        self.state.run("upload:" + bucket + ":" + key, identity, upload,
                       validate=lambda previous: same_object(url, previous))

        def verify():
            before = head(url)
            if not before or before["size"] != expected["size"] or remote_hash(url, expected["size"]) != expected["sha256"]:
                raise ValueError("Public download checksum mismatch: " + key)
            after = head(url)
            if before != after:
                raise ValueError("Public object changed during verification: " + key)
            return after

        proof = self.state.run("public:" + bucket + ":" + key, identity, verify,
                               validate=lambda previous: same_object(url, previous))
        # Inputs are re-read even when a remote object is reusable.
        if expected != {"sha256": file_hash(path), "size": path.stat().st_size}:
            raise ValueError("Local release object changed during publication")
        return {"url": url, **expected, "remote": proof}


def credentials(bucket):
    environment = os.environ.copy()
    if bucket == BUCKETS[0]:
        environment["AWS_ACCESS_KEY_ID"] = environment.get("ONEWORK_COS_ACCESS_KEY_ID", "")
        environment["AWS_SECRET_ACCESS_KEY"] = environment.get("ONEWORK_COS_SECRET_ACCESS_KEY", "")
        environment.pop("AWS_SESSION_TOKEN", None)
    else:
        # Exchange short-lived legacy credentials before EACH pending upload.
        if environment.get("COS_ALLOC_SIGN_KEY"):
            script = Path(__file__).resolve().parents[1] / "fetch-cos-credentials.js"
            result = subprocess.run(["node", str(script)], capture_output=True, env=environment, timeout=60)
            if result.returncode:
                raise RuntimeError("Legacy credential refresh failed; sensitive response withheld")
            data = json.loads(result.stdout)
            for source, target in (("accessKeyId", "AWS_ACCESS_KEY_ID"),
                                   ("secretAccessKey", "AWS_SECRET_ACCESS_KEY"), ("sessionToken", "AWS_SESSION_TOKEN")):
                environment[target] = data.get(source, "")
    if not environment.get("AWS_ACCESS_KEY_ID") or not environment.get("AWS_SECRET_ACCESS_KEY"):
        raise ValueError("Missing credentials for " + bucket)
    return environment

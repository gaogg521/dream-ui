"""Digest-bound, range-checked GitHub artifact download with resumable parts."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile

from release_state import file_hash, release_lock


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def blob_url(repo, artifact_id):
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if not token:
        token = subprocess.check_output(["gh", "auth", "token"], text=True).strip()
    request = urllib.request.Request(f"https://api.github.com/repos/{repo}/actions/artifacts/{artifact_id}/zip",
                                     headers={"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json"})
    try:
        urllib.request.build_opener(NoRedirect()).open(request, timeout=30)
    except urllib.error.HTTPError as error:
        if error.code not in (302, 303, 307):
            raise RuntimeError("GitHub artifact redirect failed") from None
        location = error.headers.get("Location", "")
        if urllib.parse.urlparse(location).scheme != "https":
            raise ValueError("Artifact redirect must use HTTPS")
        return location
    raise ValueError("Missing GitHub artifact redirect")


def download_parts(url, directory, size, digest, workers=4):
    directory = Path(directory).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    if size <= 0 or not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("Missing artifact size or SHA-256")
    archive = directory / "artifact.zip"
    if archive.exists() and archive.stat().st_size == size and file_hash(archive) == digest:
        return archive
    count = min(max(1, workers), 8, size)
    ranges = [(size * i // count, size * (i + 1) // count - 1) for i in range(count)]

    def transfer(item):
        index, (start, end) = item
        path = directory / (str(count) + "-" + str(index) + ".part")
        if path.is_symlink():
            raise ValueError("Symlink in artifact cache")
        received = path.stat().st_size if path.exists() else 0
        if received > end - start + 1:
            path.unlink()
            received = 0
        if received == end - start + 1:
            return path
        offset = start + received
        request = urllib.request.Request(url, headers={"Range": f"bytes={offset}-{end}"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                if response.status != 206 or response.headers.get("Content-Range") != f"bytes {offset}-{end}/{size}":
                    raise ValueError("Server did not honor the exact artifact range")
                remaining = end - offset + 1
                with path.open("ab") as output:
                    while remaining:
                        block = response.read(min(1024 * 1024, remaining))
                        if not block:
                            raise ValueError("Interrupted artifact range; verified prefix retained for retry")
                        output.write(block)
                        remaining -= len(block)
                    output.flush()
                    os.fsync(output.fileno())
        except urllib.error.URLError:
            raise RuntimeError("Artifact transport failed; partial ranges retained; retry the same plan") from None
        return path

    with ThreadPoolExecutor(max_workers=count) as pool:
        parts = list(pool.map(transfer, enumerate(ranges)))
    candidate = directory / "assembled.tmp"
    with candidate.open("wb") as output:
        for part in parts:
            with part.open("rb") as source:
                shutil.copyfileobj(source, output)
    if candidate.stat().st_size != size or file_hash(candidate) != digest:
        for part in parts:
            part.unlink()
        candidate.unlink()
        raise ValueError("Artifact SHA-256 mismatch; invalid ranges discarded, retry from fresh metadata")
    os.replace(candidate, archive)
    return archive


def extract(archive, output, cache):
    output = Path(output).resolve()
    cache = Path(cache).resolve()
    if output == output.parent or output == cache or output in cache.parents or cache in output.parents:
        raise ValueError("Artifact cache and output must be separate directories")
    with tempfile.TemporaryDirectory(dir=cache) as temporary:
        staging = Path(temporary).resolve()
        if staging.parent != cache:
            raise ValueError("Staging path escaped artifact cache")
        with zipfile.ZipFile(archive) as bundle:
            names = set()
            for member in bundle.infolist():
                name = member.filename.replace("\\", "/")
                path = PurePosixPath(name)
                if (path.is_absolute() or ".." in path.parts or ":" in name
                        or stat.S_ISLNK(member.external_attr >> 16) or name.casefold() in names):
                    raise ValueError("Unsafe/duplicate artifact member")
                names.add(name.casefold())
                target = (staging / name).resolve()
                if staging not in target.parents:
                    raise ValueError("Artifact member escaped staging")
            bundle.extractall(staging)
        output.parent.mkdir(parents=True, exist_ok=True)
        if output.exists():
            # Keep old packages OUTSIDE build-artifacts: the strict preparation
            # script recursively discovers installers and rejects duplicate names.
            backup = cache / ("previous-extracted-" + uuid.uuid4().hex)
            if output.resolve().parent != output.parent.resolve() or backup.resolve().parent != cache:
                raise ValueError("Artifact replacement escaped its named output/cache directories")
            shutil.move(str(output), str(backup))
        shutil.move(str(staging), str(output))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("run", type=int)
    parser.add_argument("name")
    parser.add_argument("output")
    parser.add_argument("--cache", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", args.repo) or args.run <= 0:
        raise ValueError("Invalid GitHub repository/run")
    pages = json.loads(subprocess.check_output(["gh", "api", f"repos/{args.repo}/actions/runs/{args.run}/artifacts",
                                               "--paginate", "--slurp"], text=True))
    matches = [artifact for page in pages for artifact in page["artifacts"] if artifact["name"] == args.name]
    if len(matches) != 1 or matches[0]["expired"]:
        raise ValueError("Missing, ambiguous or expired artifact")
    artifact = matches[0]
    digest = artifact.get("digest", "").removeprefix("sha256:")
    if not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("GitHub artifact has no authoritative digest")
    cache = Path(args.cache).resolve() / (str(artifact["id"]) + "-" + digest)
    with release_lock(cache):
        archive = download_parts(blob_url(args.repo, artifact["id"]), cache, artifact["size_in_bytes"], digest)
        extract(archive, args.output, cache)
    print("Verified and extracted GitHub artifact", artifact["id"], digest)


if __name__ == "__main__":
    main()

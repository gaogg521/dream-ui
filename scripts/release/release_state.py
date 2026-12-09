"""Atomic, locked checkpoints. A checkpoint is evidence, never a skip flag."""

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import time


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def file_hash(path, algorithm="sha256"):
    digest = hashlib.new(algorithm)
    with Path(path).open("rb") as source:
        for block in iter(lambda: source.read(4 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def snapshot(paths):
    result = {}
    for value in paths:
        path = Path(value).resolve(strict=True)
        files = sorted(path.rglob("*")) if path.is_dir() else [path]
        for item in files:
            if item.is_symlink():
                raise ValueError("Symlinks are not release inputs: " + str(item))
            if item.is_file():
                result[str(item)] = {"size": item.stat().st_size, "sha256": file_hash(item)}
    return result


@contextmanager
def release_lock(directory):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "release.lock").open("a+b") as lock:
        lock.seek(0)
        if os.fstat(lock.fileno()).st_size == 0:
            lock.write(b"0")
            lock.flush()
        lock.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError("Another release process holds this state directory") from error
        try:
            yield
        finally:
            if os.name == "nt":
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock, fcntl.LOCK_UN)


class Checkpoints:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / "state.json"
        self.data = json.loads(self.path.read_text()) if self.path.exists() else {"schema": 1, "steps": {}}
        if type(self.data.get("schema")) is not int or self.data["schema"] != 1 or not isinstance(self.data.get("steps"), dict):
            raise ValueError("Unsupported/corrupt release state; preserve it for diagnosis")

    def save(self):
        temporary = self.path.with_suffix(".tmp")
        with temporary.open("w", encoding="utf-8") as target:
            json.dump(self.data, target, indent=2, sort_keys=True)
            target.flush()
            os.fsync(target.fileno())
        os.replace(temporary, self.path)

    def run(self, name, inputs, action, outputs=(), validate=None, max_age=None):
        key = fingerprint(inputs)
        previous = self.data["steps"].get(name, {})
        if previous.get("status") == "passed" and previous.get("key") == key:
            try:
                reusable = (previous.get("outputs") == snapshot(outputs)
                            and (max_age is None or 0 <= time.time() - previous["finished"] < max_age)
                            and (validate is None or validate(previous.get("result"))))
            except (OSError, ValueError, KeyError):
                reusable = False
            if reusable:
                print("REUSE", name, flush=True)
                return previous.get("result")
        started = time.time()
        self.data["steps"][name] = {"key": key, "status": "running", "started": started}
        self.save()
        print("RUN", name, flush=True)
        try:
            result = action()
            proof = snapshot(outputs)
            snapshot_input = inputs.get("files") if isinstance(inputs, dict) else None
            if snapshot_input:
                if snapshot(list(snapshot_input)) != snapshot_input:
                    raise ValueError("Release inputs changed while the check was running")
        except BaseException:
            self.data["steps"][name].update(status="failed", duration=time.time() - started)
            self.save()
            raise
        self.data["steps"][name].update(status="passed", finished=time.time(),
                                       duration=time.time() - started, outputs=proof, result=result)
        self.save()
        return result

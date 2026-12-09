"""Deploy the frozen website to both nodes and verify public bytes and download pins."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
from pathlib import Path
import re
import shlex
import socket
import subprocess
import sys
import tarfile
import time

from release import load_plan
from release_objects import BUCKETS
from release_state import Checkpoints, file_hash, release_lock, snapshot

REMOTE = "/opt/website-1onework"


def settings(plan):
    website = plan["website"]
    if (len(website["targets"]) != 2 or {target["address"] for target in website["targets"]}
            != {"43.163.105.71", "62.234.93.202"}
            or set(website["domains"]) != {"1work.vip", "work.1oneclaw.com"}):
        raise ValueError("Both production website nodes and domains are required")
    return website, Path(plan["sources"]["website"]["path"]) / "dist"


def validate_pins(plan):
    source = Path(plan["sources"]["website"]["path"]) / "src/site.config.js"
    script = ("const{pathToFileURL}=require('url');import(pathToFileURL(process.argv[1]).href)"
              ".then(m=>console.log(JSON.stringify({version:m.release.version,downloads:m.site.downloads})))")
    data = json.loads(subprocess.check_output(["node", "-e", script, str(source)], text=True))
    if data["version"] != plan["version"]:
        raise ValueError("Website release version differs from the verified release")
    downloads = data["downloads"]
    for name, suffix in (("windows", "win-x64.exe"), ("macArm", "mac-arm64.dmg"),
                         ("macIntel", "mac-x64.dmg"), ("linuxX64", "linux-amd64.deb"),
                         ("linuxArm64", "linux-arm64.deb")):
        filename = "One-Work-" + plan["version"] + "-" + suffix
        expected = "https://" + BUCKETS[0] + ".cos.ap-shanghai.myqcloud.com/releases/" + plan["version"] + "/" + filename
        size = (Path(plan["assets"]) / filename).stat().st_size
        # JavaScript Math.round uses half-up for positive sizes.
        size_label = str(int(size / 1048576 + 0.5)) + " MB"
        if downloads[name]["url"] != expected or downloads[name]["sizeLabel"] != size_label:
            raise ValueError("Website download pin/size differs from the verified release: " + name)


def prepare(plan):
    """Author website release metadata locally; review/commit before refreshing the plan."""
    site = Path(plan["sources"]["website"]["path"])
    if subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=site).strip():
        raise ValueError("Website has unrelated changes; preserve them before preparing release metadata")
    root = Path(__file__).resolve().parents[2]
    subprocess.run(["node", str(root / "scripts/sync-changelog-to-site.js"), "--version", plan["version"],
                    "--site-dir", str(site)], cwd=root, check=True, timeout=60)
    path = site / "src/site.config.js"
    text = path.read_text(encoding="utf-8")
    versions = {key: plan["version"] for key in ("win", "macArm", "macIntel", "linux")}
    sizes = {}
    for name, suffix in (("windows", "win-x64.exe"), ("macArm", "mac-arm64.dmg"), ("macIntel", "mac-x64.dmg"),
                         ("linuxX64", "linux-amd64.deb"), ("linuxArm64", "linux-arm64.deb")):
        size = (Path(plan["assets"]) / ("One-Work-" + plan["version"] + "-" + suffix)).stat().st_size
        sizes[name] = str(int(size / 1048576 + 0.5)) + " MB"
    for block, values in (("platformVersions", versions), ("platformSizes", sizes)):
        match = re.search(r"\b" + block + r":\s*\{([^}]+)\}", text)
        if not match:
            raise ValueError("Website config format changed: " + block)
        body = match[1]
        for key, value in values.items():
            pattern = r"(\b" + key + r"\s*:\s*)(['\"])([^'\"]*)(\2)"
            body, count = re.subn(pattern, lambda entry: entry[1] + entry[2] + value + entry[4], body)
            if count != 1:
                raise ValueError("Website config key is missing/ambiguous: " + key)
        text = text[:match.start(1)] + body + text[match.end(1):]
    path.write_text(text, encoding="utf-8")
    validate_pins(plan)
    return {"version": plan["version"], "prepared": True, "next": "Build canonical site, review, commit/push, then refresh-website"}


def verify(plan, addresses=None):
    website, dist = settings(plan)
    validate_pins(plan)
    files = [dist / name for name in ("index.html", "docs.html", "updates.html")]
    files += sorted(path for path in (dist / "assets").iterdir() if path.suffix in (".js", ".css"))
    expected = snapshot(files)
    tasks = [(target["address"], domain, path) for target in website["targets"]
             if addresses is None or target["address"] in addresses
             for domain in website["domains"] for path in files]
    def check(item):
        address, domain, path = item
        relative = path.relative_to(dist).as_posix()
        result = subprocess.run(["curl", "--fail", "--silent", "--show-error", "--compressed", "--retry", "2",
                                 "--connect-timeout", "10", "--max-time", "45", "--resolve", domain + ":443:" + address,
                                 "https://" + domain + "/" + relative], capture_output=True, check=True, timeout=150)
        import hashlib
        if hashlib.sha256(result.stdout).hexdigest() != expected[str(path.resolve())]["sha256"]:
            raise ValueError("Production website differs from frozen dist: " + domain + "/" + relative)
        return {"address": address, "domain": domain, "file": relative}
    with ThreadPoolExecutor(max_workers=4) as pool:
        result = list(pool.map(check, tasks))
    if snapshot(files) != expected:
        raise ValueError("Website dist changed during public verification")
    return result


def deploy(plan, evidence_directory):
    with release_lock(Path(evidence_directory) / "website-nodes"):
        return _deploy(plan, evidence_directory)


def _deploy(plan, evidence_directory):
    website, dist = settings(plan)
    validate_pins(plan)
    before = snapshot([dist])
    if not before:
        raise ValueError("Website dist is empty")
    archive = Path(evidence_directory) / ("website-" + plan["version"] + ".tar.gz")
    with tarfile.open(archive, "w:gz") as bundle:
        for path in sorted(dist.rglob("*")):
            if path.is_file():
                bundle.add(path, arcname=path.relative_to(dist).as_posix(), recursive=False)
    if snapshot([dist]) != before:
        raise ValueError("Website dist changed while packaging")
    identity = file_hash(archive)[:16]
    remote_archive = "/opt/data/onework-site-" + plan["version"] + "-" + identity + ".tar.gz"
    state = Checkpoints(Path(evidence_directory) / "website-nodes")
    for target in website["targets"]:
        def install(target=target):
            _deploy_target(target, archive, remote_archive, plan["version"])
        def probe(_result, target=target):
            try:
                verify(plan, {target["address"]})
                return True
            except (OSError, ValueError, subprocess.SubprocessError):
                return False
        state.run("node:" + target["address"], {"version": plan["version"], "files": before,
                  "target": target, "domains": website["domains"], "implementation": file_hash(__file__)},
                  install, validate=probe)
    return {"version": plan["version"], "archiveSha256": file_hash(archive), "targets": website["targets"]}


def _deploy_target(target, archive, remote_archive, version):
    if target.get("connectorModule"):
        module_path = Path(target["connectorModule"]).resolve(strict=True)
        sys.path.insert(0, str(module_path.parent))
        spec = importlib.util.spec_from_file_location("onework_site_connector", module_path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        client = module.connect()
        try:
            if client.get_transport().getpeername()[0] != target["address"]:
                raise ValueError("Private SSH connector reached a different website target")
            sftp = client.open_sftp()
            try:
                sftp.put(str(archive), remote_archive)
            finally:
                sftp.close()
            def remote(command):
                _, output, error = client.exec_command(command, timeout=120)
                output.read()
                error.read()
                if output.channel.recv_exit_status():
                    raise RuntimeError("Website deployment failed on " + target["address"])
            _install(remote, remote_archive, version)
        finally:
            client.close()
    else:
        alias = target["ssh"]
        if not re.fullmatch(r"[A-Za-z0-9@_.-]+", alias) or alias.startswith("-"):
            raise ValueError("Invalid website SSH target")
        config = subprocess.check_output(["ssh", "-G", alias], text=True)
        hostname = next(line.split(None, 1)[1] for line in config.splitlines() if line.startswith("hostname "))
        addresses = {entry[4][0] for entry in socket.getaddrinfo(hostname, 22, type=socket.SOCK_STREAM)}
        if target["address"] not in addresses:
            raise ValueError("SSH alias does not resolve to the frozen website target")
        subprocess.run(["scp", "-o", "BatchMode=yes", str(archive), alias + ":" + remote_archive], check=True, timeout=300)
        def remote(command):
            subprocess.run(["ssh", "-o", "BatchMode=yes", alias, command], check=True, timeout=180)
        _install(remote, remote_archive, version)

def _install(remote, archive, version):
    # Fixed, resolved product root; never let config supply a recursive-delete target.
    backup = "/opt/data/onework-site-before-" + version + "-" + str(time.time_ns()) + ".tar.gz"
    remote("set -e; test \"$(readlink -f " + REMOTE + ")\" = " + REMOTE
           + "; tar -czf " + shlex.quote(backup) + " -C " + REMOTE + " .; "
           + "find " + REMOTE + " -mindepth 1 -maxdepth 1 ! -name releases -exec rm -rf -- {} +; "
           + "tar -xzf " + shlex.quote(archive) + " -C " + REMOTE + "; "
           + "chown -R nginx:nginx " + REMOTE + "; nginx -t; systemctl reload nginx")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "deploy", "verify"))
    parser.add_argument("plan")
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    plan = load_plan(args.plan)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    if args.action == "prepare":
        result = prepare(plan)
    else:
        result = deploy(plan, output.parent) if args.action == "deploy" else verify(plan)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print("Website", args.action, "verified")


if __name__ == "__main__":
    main()

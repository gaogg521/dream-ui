"""Resume a frozen desktop release without skipping its checks or promotion gates."""

import argparse
import csv
import json
import os
import signal
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

from release_objects import BUCKETS, LABELS, MANIFESTS, Publisher, credentials, inventory
from release_state import Checkpoints, file_hash, fingerprint, release_lock, snapshot
from tunnel_assets import HOSTS, deploy

ROOT = Path(__file__).resolve().parents[2]
PHASES = ("preflight", "regression", "artifacts", "prepareAssets", "packageVerification", "websiteBuild",
          "websiteDeploy", "websiteVerification", "releaseRecord")
FORBIDDEN_ENV = ("DREAM_SKIP_PREFLIGHT", "DREAM_BACKEND_LOCAL_PATH", "DREAM_BACKEND_RUN_ID",
                 "DREAM_BACKEND_LOCAL_BUNDLE_DIR")


def command(argv, cwd=ROOT):
    return subprocess.check_output(argv, cwd=cwd, text=True, encoding="utf-8").strip()


def process_exists(pid):
    if os.name == "nt":
        result = subprocess.check_output(["tasklist", "/FI", "PID eq " + str(pid), "/FO", "CSV", "/NH"], text=True)
        return any(len(row) > 1 and row[1] == str(pid) for row in csv.reader(result.splitlines()))
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def run_phase(argv, cwd, environment, timeout, started):
    """Keep operators informed and stop this invocation's process tree on interruption."""
    options = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
    child = subprocess.Popen(argv, cwd=cwd, env=environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **options)
    deadline = time.monotonic() + timeout
    try:
        started(child.pid)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(argv, timeout)
            try:
                stdout, stderr = child.communicate(timeout=min(20, remaining))
                return subprocess.CompletedProcess(argv, child.returncode, stdout, stderr)
            except subprocess.TimeoutExpired:
                print("WAIT release check still running; remaining budget", max(0, int(deadline - time.monotonic())), "seconds", flush=True)
    except BaseException:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(child.pid), "/T", "/F"], capture_output=True)
        else:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        child.communicate(timeout=15)
        raise



def load_plan(path):
    path = Path(path).resolve(strict=True)
    plan = json.loads(path.read_text(encoding="utf-8"))
    if type(plan.get("schema")) is not int or plan["schema"] != 1 or not re.fullmatch(r"\d+\.\d+\.\d+", plan.get("version", "")):
        raise ValueError("Expected schema 1 and a stable x.y.z release version")
    if not re.fullmatch(r"v\d+\.\d+\.\d+", plan.get("coreVersion", "")):
        raise ValueError("A released Core tag must be pinned")
    if set(plan.get("sources", {})) != {"ui", "core", "engine", "website"}:
        raise ValueError("Freeze all four source repositories")
    for source in plan["sources"].values():
        if not re.fullmatch(r"[a-f0-9]{40}", source.get("commit", "")):
            raise ValueError("Source commits must be full Git SHAs")
        if not re.fullmatch(r"[a-f0-9]{40}", source.get("ciCommit", source["commit"])):
            raise ValueError("CI commits must be full Git SHAs")
        source["path"] = str((path.parent / source["path"]).resolve(strict=True))
    if set(plan.get("steps", {})) != set(PHASES):
        raise ValueError("Every mandatory release phase must be configured: " + ", ".join(PHASES))
    if set(plan["steps"]["artifacts"]) != set(LABELS):
        raise ValueError("Configure one independent artifact download per platform")
    steps = [(name, step) for name, step in plan["steps"].items() if name != "artifacts"]
    steps += [("artifacts:" + label, step) for label, step in plan["steps"]["artifacts"].items()]
    for name, step in steps:
        if (not isinstance(step.get("argv"), list) or not step["argv"]
                or any(not isinstance(arg, str) or not arg for arg in step["argv"])
                or not isinstance(step.get("cwd"), str) or not step["cwd"]
                or not isinstance(step.get("outputs"), list) or not step["outputs"]
                or any(not isinstance(value, str) or not value for value in step["outputs"])
                or not isinstance(step.get("inputs", []), list)
                or any(not isinstance(value, str) or not value for value in step.get("inputs", []))):
            raise ValueError("Each phase needs argv and persistent evidence outputs: " + name)
        if not 0 < step.get("timeout", 3600) <= 14400:
            raise ValueError("Phase timeout must be between 1 and 14400 seconds")
        if any(step.get("env", {}).get(key) for key in FORBIDDEN_ENV):
            raise ValueError("Release steps cannot bypass preflight or use a local Core override")
        if name in ("websiteDeploy", "releaseRecord") and not step.get("probeArgv"):
            raise ValueError("Remote completion needs a read-only freshness probe: " + name)
        if step.get("probeArgv") and (not isinstance(step["probeArgv"], list)
                or any(not isinstance(value, str) or not value for value in step["probeArgv"])):
            raise ValueError("Freshness probes must be argument arrays")
    if set(plan["steps"]["regression"].get("testCounts", {})) != {"files", "tests", "skipped"}:
        raise ValueError("Freeze the full regression file/test/skip counts")
    if set(plan.get("ciRuns", {})) != {"coreBuild", "coreTests", "client"}:
        raise ValueError("Core build, Core test and client build CI evidence are required")
    website = plan.get("website", {})
    if (len(website.get("targets", [])) != 2
            or {target.get("address") for target in website["targets"]} != set(HOSTS)
            or set(website.get("domains", [])) != {"1work.vip"}):
        # 1oneclaw.com was retired from the website (migration completed 2026-12-26);
        # mainland enforcement blocks it on node 62, so only the live domain is verified.
        raise ValueError("Freeze both website targets and the live public domain")
    for target in website["targets"]:
        if target.get("connectorModule"):
            target["connectorModule"] = str((path.parent / target["connectorModule"]).resolve(strict=True))
        elif not re.fullmatch(r"[A-Za-z0-9@_.-]+", target.get("ssh", "")) or target["ssh"].startswith("-"):
            raise ValueError("Website target needs a configured SSH alias or connector")
    if not plan.get("record", {}).get("repo") or not plan["record"].get("path"):
        raise ValueError("A release-record repository and path are required")
    plan["record"]["repo"] = str((path.parent / plan["record"]["repo"]).resolve(strict=True))
    record_root = Path(plan["record"]["repo"])
    record_path = (record_root / plan["record"]["path"]).resolve()
    if (record_root / "docs").resolve() not in record_path.parents or record_path.suffix != ".md":
        raise ValueError("Release record must stay inside the documentation repository")
    plan["assets"] = str((path.parent / plan["assets"]).resolve())
    plan["_planPath"] = str(path)
    return plan


def verify_sources(plan):
    if any(os.environ.get(key) for key in FORBIDDEN_ENV):
        raise ValueError("Clear preflight bypass/local Core override variables before releasing")
    for name, source in plan["sources"].items():
        if command(["git", "rev-parse", "HEAD"], source["path"]) != source["commit"]:
            raise ValueError("Source HEAD changed: " + name)
        if command(["git", "status", "--porcelain", "--untracked-files=no"], source["path"]):
            raise ValueError("Tracked source changes are not frozen: " + name)
        remote = command(["git", "ls-remote", "origin", "refs/heads/main"], source["path"]).split()
        if not remote or remote[0] != source["commit"]:
            raise ValueError("Frozen source is not the current pushed main: " + name)
        ci_commit = source.get("ciCommit", source["commit"])
        if ci_commit != source["commit"]:
            changed = command(["git", "diff", "--name-only", ci_commit, source["commit"]], source["path"]).splitlines()
            # Release documentation, this pipeline itself, and tests cannot reach the
            # installers: `scripts/` and `tests/` are outside electron-builder's explicit
            # `files` allowlist and the client build workflow never invokes them. Without
            # this, fixing a bug in the verifier (or its own contract tests) would force a
            # full five-platform rebuild of unchanged application code. Everything that
            # does ship still has to match the built SHA, and the verifier still runs
            # from the frozen HEAD.
            if name != "ui" or any(not (path.startswith("scripts/release/")
                                        or path == "CLAUDE.md"  # Root contributor index is not a packaged resource.
                                        or path == "scripts/sync-changelog-to-site.js"
                                        or path.startswith("tests/")
                                        or (path.startswith("docs/guides/") and path.endswith(".md")))
                                   for path in changed):
                raise ValueError("Build source differs by more than release documentation/tooling: " + name)
    ui = Path(plan["sources"]["ui"]["path"])
    package = json.loads((ui / "package.json").read_text())
    if (package["version"] != plan["version"] or package.get("dreamcoreVersion") != plan["coreVersion"]
            or package.get("dreamcoreMinimumVersion") != plan["coreVersion"]):
        raise ValueError("Client version/Core pin/minimum version differ from the frozen release")
    subprocess.run(["git", "cat-file", "-e", plan["sources"]["ui"]["commit"] + ":docs/release-notes/" + plan["version"] + ".json"],
                   cwd=ui, check=True, capture_output=True)
    site = plan["sources"]["website"]["path"]
    if command(["git", "ls-files", "--others", "--exclude-standard", "--", "src", "public", "docs-src"], site):
        raise ValueError("Website has uncommitted build inputs")
    core = plan["sources"]["core"]
    if command(["git", "rev-list", "-n", "1", plan["coreVersion"]], core["path"]) != core["commit"]:
        raise ValueError("Core source is not the released tag")
    lock = (Path(core["path"]) / "Cargo.lock").read_text()
    if "#" + plan["sources"]["engine"]["commit"] not in lock:
        raise ValueError("Core does not pin the frozen engine")
    for commit in plan.get("requiredCoreCommits", []):
        subprocess.run(["git", "merge-base", "--is-ancestor", commit, core["commit"]], cwd=core["path"], check=True)


def verify_ci(plan):
    requirements = {
        "coreBuild": ("gaogg521/dream-core", "core", ["x86_64-pc-windows-msvc", "aarch64-apple-darwin",
                      "x86_64-apple-darwin", "aarch64-unknown-linux-gnu", "x86_64-unknown-linux-gnu"]),
        "coreTests": ("gaogg521/dream-core", "core", ["Test", "Enterprise", "Clippy", "Format",
                      "Migration Immutability", "Security Audit"]),
        "client": ("gaogg521/dream-ui", "ui", ["Code Quality", "windows-x64", "macos-arm64",
                   "macos-x64", "linux-arm64", "linux-x64"]),
    }
    for name, (repo, source, required_jobs) in requirements.items():
        run = plan["ciRuns"][name]
        if not isinstance(run, int) or run <= 0:
            raise ValueError("Invalid CI run ID")
        data = json.loads(command(["gh", "run", "view", str(run), "-R", repo,
                                   "--json", "headSha,status,conclusion,jobs"]))
        if (data["headSha"] != plan["sources"][source].get("ciCommit", plan["sources"][source]["commit"]) or data["status"] != "completed"
                or data["conclusion"] != "success"):
            raise ValueError("CI is not successful for this exact source: " + name)
        for required in required_jobs:
            jobs = [job for job in data["jobs"] if required.lower() in job["name"].lower()]
            if not jobs or any(job["conclusion"] != "success" for job in jobs):
                raise ValueError("CI coverage missing/failed/skipped: " + required)
    assets = json.loads(command(["gh", "release", "view", plan["coreVersion"], "-R", "gaogg521/dream-core",
                                 "--json", "assets,isDraft,isPrerelease"]))
    triples = requirements["coreBuild"][2]
    expected = {"dreamcore-checksums.txt"} | {
        "dreamcore-" + plan["coreVersion"] + "-" + triple + (".zip" if "windows" in triple else ".tar.gz")
        for triple in triples}
    if assets["isDraft"] or assets["isPrerelease"] or not expected <= {asset["name"] for asset in assets["assets"]}:
        raise ValueError("Core release artifacts are not publicly ready")
    return {asset["name"]: {key: asset.get(key) for key in ("size", "digest", "updatedAt")}
            for asset in assets["assets"] if asset["name"] in expected}


def guard_versions(version):
    """Inspect ALL channels before any promotion, not after a partial downgrade."""
    for name in sorted(MANIFESTS):
        for bucket in BUCKETS:
            url = "https://" + bucket + ".cos.ap-shanghai.myqcloud.com/releases/" + name
            try:
                with urllib.request.urlopen(url, timeout=30) as response:
                    current = response.read(128 * 1024).decode()
                match = re.search(r"(?m)^version:\s*['\"]?(\d+\.\d+\.\d+)", current)
                if not match:
                    raise ValueError("Unrecognized current update version")
                if tuple(map(int, match[1].split("."))) > tuple(map(int, version.split("."))):
                    raise ValueError("A newer release is live; refusing a stale resume/downgrade")
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise


class Release:
    def __init__(self, plan, state_directory):
        self.plan = plan
        self.state = Checkpoints(state_directory)
        self.assets = Path(plan["assets"])
        self.bindings = {"root": str(ROOT), "version": plan["version"], "coreVersion": plan["coreVersion"],
                         "assets": str(self.assets), "state": str(self.state.directory.resolve()),
                         "plan": plan.get("_planPath", "")}
        self.implementation = snapshot(Path(__file__).parent.glob("*.py"))
        self.toolchain = {"node": command(["node", "--version"]), "git": command(["git", "--version"])}
        self.fresh_commands = {}

    def expand(self, value):
        for key, replacement in self.bindings.items():
            value = value.replace("{" + key + "}", replacement)
        return value

    def phase(self, name, artifacts=None, step=None):
        step = step or self.plan["steps"][name]
        cwd = Path(self.expand(step["cwd"]))
        if not cwd.is_absolute():
            cwd = Path(self.plan.get("_planPath", str(ROOT / "release.local.json"))).parent / cwd
        inputs = [cwd / self.expand(path) for path in step.get("inputs", [])]
        outputs = [cwd / self.expand(path) for path in step["outputs"]]
        argv = [self.expand(arg) for arg in step["argv"]]
        previous = self.state.data["steps"].get("phase:" + name, {})
        if previous.get("status") in ("running", "failed") and previous.get("childPid") and process_exists(previous["childPid"]):
            raise RuntimeError("Previous phase process is still alive; do not start a competing check: " + name)
        scope = ("website",) if name.startswith("website") else ("ui", "core", "engine")
        if name == "releaseRecord":
            scope = tuple(self.plan["sources"])
        sources = {key: {**value, "commit": value["commit"] if name == "regression" else value.get("ciCommit", value["commit"])}
                   for key, value in self.plan["sources"].items() if key in scope}
        environment_keys = {"PATH", "TEMP", "TMP", "CI", "NODE_OPTIONS", "RUSTFLAGS", "CARGO_BUILD_TARGET"}
        environment_keys.update(step.get("environmentKeys", []))
        recipe = {"step": step, "sources": sources, "version": self.plan["version"],
                  "core": self.plan["coreVersion"], "files": snapshot(inputs), "implementation": self.implementation,
                  "platform": sys.platform, "python": sys.version, "tools": self.toolchain, "artifacts": artifacts,
                  "environment": fingerprint({key: os.environ.get(key) for key in environment_keys})}
        command_identity = fingerprint({"argv": argv, "cwd": str(cwd), "env": step.get("env", {})})

        def execute():
            started = time.time()
            environment = {**os.environ, **step.get("env", {})}
            def remember(pid):
                self.state.data["steps"]["phase:" + name]["childPid"] = pid
                self.state.save()
            if name == "websiteVerification" and command_identity in self.fresh_commands:
                result = self.fresh_commands[command_identity]
                print("REUSE successful read-only probe from this invocation", flush=True)
            else:
                result = run_phase(argv, cwd, environment, step.get("timeout", 3600), remember)
            text = (result.stdout + b"\n" + result.stderr).decode("utf-8", errors="replace")
            for key, value in os.environ.items():
                # `COS_ALLOC_SIGN_KEY` carries a signing secret but matched none of the
                # earlier name fragments, so it would have reached the log verbatim. The
                # length floor keeps a short value (`json`, a port) from redacting every
                # unrelated occurrence of that word and mangling the whole log.
                if len(value) >= 12 and re.search(r"TOKEN|SECRET|PASSWORD|API_KEY|ACCESS_KEY|SIGN_KEY|CREDENTIAL",
                                                  key, re.I):
                    text = text.replace(value, "[REDACTED]")
            # A phase named `artifacts:<label>` made NTFS read everything after the colon
            # as an alternate data stream, so the redacted log silently became a stream on
            # a file named `artifacts` rather than a readable log of its own.
            (self.state.directory / (name.replace(":", "-") + ".log")).write_text(text, encoding="utf-8")
            if result.returncode:
                raise RuntimeError("Release phase failed: " + name + "; see its redacted log")
            if "Unhandled Errors" in text or "Failed to start forks worker" in text:
                raise ValueError("Test workers did not complete")
            if any(not output.exists() or (output.is_file() and output.stat().st_size == 0) for output in outputs):
                raise ValueError("Missing phase evidence: " + name)
            if not snapshot(outputs):
                raise ValueError("Phase evidence directory is empty: " + name)
            if name == "regression":
                if outputs[0].stat().st_mtime < started - 1:
                    raise ValueError("Regression command did not produce a fresh report")
                report = json.loads(outputs[0].read_text())
                policy = step["testCounts"]
                if (not report.get("success") or report.get("numFailedTests") != 0
                        or report.get("numTotalTests") != policy["tests"]
                        or len(report.get("testResults", [])) != policy["files"]
                        or report.get("numPendingTests") != policy["skipped"]):
                    raise ValueError("Regression counts/failures do not match the frozen test policy")
            verify_sources(self.plan)
            self.fresh_commands[command_identity] = result

        def fresh(_previous):
            if name == "websiteVerification":
                return command_identity in self.fresh_commands
            if step.get("probeArgv"):
                probe = [self.expand(arg) for arg in step["probeArgv"]]
                result = subprocess.run(probe, cwd=cwd, env={**os.environ, **step.get("env", {})},
                                        capture_output=True, timeout=step.get("timeout", 3600))
                if result.returncode == 0:
                    self.fresh_commands[fingerprint({"argv": probe, "cwd": str(cwd), "env": step.get("env", {})})] = result
                return result.returncode == 0
            return True

        return self.state.run("phase:" + name, recipe, execute, outputs=outputs, validate=fresh,
                              max_age=step.get("maxAgeSeconds"))

    def run(self, checks_only=False):
        self.fresh_commands = {}
        (self.state.directory / "report.json").write_text(json.dumps({"status": "running", "version": self.plan["version"]}))
        verify_sources(self.plan)
        guard_versions(self.plan["version"])
        # Refresh lightweight remote facts on every invocation; never let a
        # successful run from a different SHA/platform masquerade as coverage.
        core_release = verify_ci(self.plan)
        for name in ("preflight", "regression"):
            self.phase(name)
        for label in LABELS:
            self.phase("artifacts:" + label, step=self.plan["steps"]["artifacts"][label])
        self.phase("prepareAssets")
        files = inventory(self.assets, self.plan["version"])
        self.phase("packageVerification", {"files": files, "coreRelease": core_release})
        if checks_only:
            (self.state.directory / "report.json").write_text(json.dumps({"status": "checks-passed",
                "version": self.plan["version"], "coreVersion": self.plan["coreVersion"], "files": files}, indent=2))
            print("CHECKS VERIFIED; no uploads, update-channel changes or website deployment", flush=True)
            return
        publisher = Publisher(self.state, credentials)
        receipts = []
        distributables = sorted(path for path in self.assets.iterdir() if path.is_file()
                               and path.name in {Path(name).name for name in files}
                               and not path.name.startswith(("latest", "remote-ui-")))
        for bucket in BUCKETS:
            credentials(bucket)  # Reject missing/expired credentials before the first write.
        for path in distributables:
            for bucket in BUCKETS:
                receipts.append(publisher.publish(path, bucket, "releases/" + self.plan["version"] + "/" + path.name))
        deploy(self.assets, self.plan["version"], state_directory=self.state.directory / "remote-assets")
        # Promotion requires every asset's public proof plus both remote hosts.
        if snapshot(list(files)) != files:
            raise ValueError("Release assets changed after verification")
        verify_sources(self.plan)
        guard_versions(self.plan["version"])
        for name in sorted(MANIFESTS):
            for bucket in BUCKETS:
                for key in ("releases/" + self.plan["version"] + "/" + name, "releases/" + name):
                    receipts.append(publisher.publish(self.assets / name, bucket, key, mutable=key == "releases/" + name))
        if len(receipts) != 44:
            raise ValueError("Incomplete dual-bucket publication")
        (self.state.directory / "publication.json").write_text(json.dumps({"version": self.plan["version"],
            "coreVersion": self.plan["coreVersion"], "objects": receipts}, indent=2), encoding="utf-8")
        for name in ("websiteBuild", "websiteDeploy", "websiteVerification", "releaseRecord"):
            self.phase(name, files)
        if len(receipts) != 44:
            raise ValueError("Incomplete dual-bucket publication")
        report = {"schema": 1, "status": "passed", "version": self.plan["version"], "coreVersion": self.plan["coreVersion"],
                  "sources": self.plan["sources"], "objects": receipts, "hosts": HOSTS,
                  "finished": time.time(), "steps": self.state.data["steps"]}
        (self.state.directory / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print("RELEASE VERIFIED", self.plan["version"], "44 public objects; report.json written", flush=True)


def prepare_assets(work, version):
    work = Path(work).resolve(strict=True)
    artifacts, output = work / "build-artifacts", work / "release-assets"
    if output.resolve().parent != work or output.is_symlink() or not artifacts.is_dir():
        raise ValueError("Release staging paths escaped the named work directory")
    canonical = json.loads((ROOT / "docs/release-notes" / (version + ".json")).read_text(encoding="utf-8"))
    if canonical.get("version") != version or not canonical.get("zh") or not canonical.get("en"):
        raise ValueError("Bilingual canonical release notes are not ready")
    bash = str(Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git/bin/bash.exe") if os.name == "nt" else "bash"
    subprocess.run([bash, str(ROOT / "scripts/prepare-release-assets.sh"), artifacts.as_posix(), output.as_posix()],
                   cwd=ROOT, env={**os.environ, "STRICT": "1"}, check=True, timeout=600)
    subprocess.run(["node", "scripts/generate-release-notes.js", "--version", version, "--out", str(output / "release-notes.md")],
                   cwd=ROOT, check=True, timeout=60)
    inventory(output, version)


def record(plan, state_directory, probe=False):
    directory = Path(state_directory)
    receipt = directory / "record.json"
    repo = Path(plan["record"]["repo"]).resolve(strict=True)
    path = (repo / plan["record"]["path"]).resolve()
    if (repo / "docs").resolve() not in path.parents or path.suffix != ".md":
        raise ValueError("Release record must stay inside the documentation repository docs directory")
    if probe:
        previous = json.loads(receipt.read_text())
        remote = command(["git", "ls-remote", "origin", "refs/heads/main"], repo).split()[0]
        if previous["commit"] != remote or previous["sha256"] != file_hash(path):
            raise ValueError("Release record has not been pushed or its contents changed")
        return
    publication = json.loads((directory / "publication.json").read_text())
    website = json.loads((directory / "website-verify.json").read_text())
    if (len(publication["objects"]) != 44 or publication["version"] != plan["version"]
            or publication["coreVersion"] != plan["coreVersion"] or not website):
        raise ValueError("Publication and website verification evidence must precede the release record")
    if command(["git", "branch", "--show-current"], repo) != "main" or command(["git", "diff", "--cached", "--name-only"], repo):
        raise ValueError("Record repository must be on main with no unrelated staged files")
    content = "# One Work " + plan["version"] + " 发布记录\n\n"
    content += "内置 Core：" + plan["coreVersion"] + "。双下载源共 44 个对象已完成公开下载校验，官网双节点验证通过。\n\n"
    for name, source in plan["sources"].items():
        content += "- " + name + ": `" + source["commit"] + "`\n"
    content += "\n完整本地证据：统一发布入口的 report.json、各阶段日志与断点记录。\n\n"
    for item in publication["objects"]:
        if item["url"].endswith((".exe", ".dmg", ".deb")) and BUCKETS[0] in item["url"]:
            content += "- " + item["url"] + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    subprocess.run(["git", "add", "--", str(path)], cwd=repo, check=True)
    if command(["git", "diff", "--cached", "--name-only"], repo):
        subprocess.run(["git", "commit", "--only", "-m", "docs(release): record verified One Work " + plan["version"], "--", str(path)], cwd=repo, check=True)
    subprocess.run(["git", "push", "origin", "main"], cwd=repo, check=True)
    commit = command(["git", "rev-parse", "HEAD"], repo)
    if command(["git", "ls-remote", "origin", "refs/heads/main"], repo).split()[0] != commit:
        raise ValueError("Release record remote HEAD mismatch")
    receipt.write_text(json.dumps({"commit": commit, "sha256": file_hash(path)}), encoding="utf-8")


def initialize(args):
    """Create a complete plan from actual repositories and a chosen CI run."""
    work = Path(args.work_dir).resolve()
    output = Path(args.output).resolve()
    if output.exists():
        raise ValueError("Refusing to overwrite an existing release plan")
    package = json.loads((ROOT / "package.json").read_text())
    version, core = package["version"], package["dreamcoreVersion"]
    sources = {}
    for name, path in (("ui", ROOT), ("core", ROOT.parent / "dream-core"),
                       ("engine", ROOT.parent / "dream-engine"), ("website", Path(args.website))):
        sources[name] = {"path": str(path.resolve()), "commit": command(["git", "rev-parse", "HEAD"], path)}
    client = json.loads(command(["gh", "run", "view", str(args.client_build), "-R", "gaogg521/dream-ui", "--json", "headSha"]))
    sources["ui"]["ciCommit"] = client["headSha"]
    pages = json.loads(command(["gh", "api", f"repos/gaogg521/dream-ui/actions/runs/{args.client_build}/artifacts", "--paginate", "--slurp"]))
    artifacts = [artifact for page in pages for artifact in page["artifacts"] if not artifact["expired"]]
    steps = {}
    def step(name, argv, outputs=None, inputs=(), cwd=ROOT):
        value = {"argv": [str(arg) for arg in argv], "cwd": str(Path(cwd).resolve()), "inputs": [str(path) for path in inputs],
                 "outputs": outputs or ["{state}/" + name + ".log"], "timeout": 3600}
        steps[name] = value
        return value
    py = sys.executable
    step("preflight", ["node", ROOT / "scripts/preflight-package.js"], inputs=[ROOT / "package.json"])
    regression = step("regression", ["node", ROOT / "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=4",
                                    "--reporter=dot", "--reporter=json", "--outputFile={state}/regression.json"],
                      ["{state}/regression.json"])
    regression["testCounts"] = {"files": args.test_files, "tests": args.tests, "skipped": args.skipped}
    artifact_steps = {}
    for label, prefix in zip(LABELS, ("windows-build-x64", "macos-build-arm64", "macos-build-x64", "linux-build-x64", "linux-build-arm64")):
        matches = [artifact for artifact in artifacts if artifact["name"] == prefix or artifact["name"].startswith(prefix + "-")]
        if len(matches) != 1:
            raise ValueError("Ambiguous/missing CI platform artifact: " + prefix)
        destination = work / "build-artifacts" / prefix
        artifact_steps[label] = {"argv": [py, str(ROOT / "scripts/release/download_artifact.py"), "gaogg521/dream-ui",
                                        str(args.client_build), matches[0]["name"], str(destination), "--cache", str(work / "download-cache")],
                                 "cwd": str(ROOT), "outputs": [str(destination)], "timeout": 14400}
    steps["artifacts"] = artifact_steps
    step("prepareAssets", [py, ROOT / "scripts/release/release.py", "prepare-assets", str(work), version],
         [str(work / "release-assets")], [work / "build-artifacts", ROOT / "docs/release-notes" / (version + ".json")])
    packages = step("packageVerification", [py, ROOT / "scripts/release/verify_packages.py", "--assets", "{assets}",
         "--version", version, "--core", core, "--cache", str(work / "core-cache"), "--sevenzip", args.sevenzip,
         "--windows-signer", args.windows_signer, "--output", "{state}/packages.json"], ["{state}/packages.json"])
    packages["maxAgeSeconds"] = 3600
    # Canonical website notes, translations and generated docs are prepared and
    # committed before freezing sources. Do not regenerate timestamped sources.
    step("websiteBuild", ["node", str(Path(args.website) / "node_modules/vite/bin/vite.js"), "build"],
         [str(Path(args.website) / "dist")], cwd=args.website)
    deploy_step = step("websiteDeploy", [py, ROOT / "scripts/release/website.py", "deploy", "{plan}",
                                         "--output", "{state}/website-deploy.json"], ["{state}/website-deploy.json"])
    deploy_step["probeArgv"] = [py, str(ROOT / "scripts/release/website.py"), "verify", "{plan}", "--output", "{state}/website-verify.json"]
    step("websiteVerification", [py, ROOT / "scripts/release/website.py", "verify", "{plan}",
                                 "--output", "{state}/website-verify.json"], ["{state}/website-verify.json"])
    record_path = "docs/release-record-" + version + ".zh-CN.md"
    record_step = step("releaseRecord", [py, ROOT / "scripts/release/release.py", "record", "{plan}", "--state-dir", "{state}"],
                       ["{state}/record.json", str(Path(args.record_repo).resolve() / record_path)])
    record_step["probeArgv"] = record_step["argv"] + ["--probe"]
    target = {"address": "43.163.105.71"}
    if args.site_connector:
        target["connectorModule"] = str(Path(args.site_connector).resolve(strict=True))
    else:
        target["ssh"] = args.site_43_ssh
    plan = {"schema": 1, "version": version, "coreVersion": core, "sources": sources,
            "assets": str(work / "release-assets"), "steps": steps,
            "ciRuns": {"coreBuild": args.core_build, "coreTests": args.core_tests, "client": args.client_build},
            "website": {"targets": [target, {"address": "62.234.93.202", "ssh": args.site_62_ssh}],
                        "domains": ["1work.vip"]},
            "record": {"repo": str(Path(args.record_repo).resolve()), "path": record_path}}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(plan, indent=2, ensure_ascii=False), encoding="utf-8")
    load_plan(output)
    print("Created release plan", output, "(no uploads or deployments)")


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "refresh-website":
        if len(sys.argv) != 3:
            raise ValueError("Usage: release.py refresh-website PLAN")
        plan = load_plan(sys.argv[2])
        plan["sources"]["website"]["commit"] = command(["git", "rev-parse", "HEAD"], plan["sources"]["website"]["path"])
        verify_sources(plan)
        from website import validate_pins
        validate_pins(plan)
        target = Path(plan.pop("_planPath"))
        temporary = target.with_suffix(".tmp")
        temporary.write_text(json.dumps(plan, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(temporary, target)
        print("Refreshed only the committed website source; client/Core checks remain reusable")
        return
    if len(sys.argv) > 1 and sys.argv[1] == "prepare-assets":
        if len(sys.argv) != 4:
            raise ValueError("Usage: release.py prepare-assets WORK_DIR VERSION")
        prepare_assets(sys.argv[2], sys.argv[3])
        return
    if len(sys.argv) > 1 and sys.argv[1] == "record":
        parser = argparse.ArgumentParser()
        parser.add_argument("plan")
        parser.add_argument("--state-dir", required=True)
        parser.add_argument("--probe", action="store_true")
        args = parser.parse_args(sys.argv[2:])
        record(load_plan(args.plan), args.state_dir, args.probe)
        return
    if len(sys.argv) > 1 and sys.argv[1] == "init":
        parser = argparse.ArgumentParser(description="Freeze a complete local release plan (read-only except plan output)")
        for name in ("work-dir", "output", "website", "record-repo", "sevenzip"):
            parser.add_argument("--" + name, required=True)
        for name in ("core-build", "core-tests", "client-build", "test-files", "tests", "skipped"):
            parser.add_argument("--" + name, type=int, required=True)
        auth = parser.add_mutually_exclusive_group(required=True)
        auth.add_argument("--site-connector", help="Existing private SSH connector module; credentials stay outside this repository")
        auth.add_argument("--site-43-ssh", help="Configured SSH alias for primary website node")
        parser.add_argument("--site-62-ssh", default="onework-62")
        parser.add_argument("--windows-signer", default="上海言绪科技有限公司")
        initialize(parser.parse_args(sys.argv[2:]))
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", help="Local JSON plan; see desktop release runbook")
    parser.add_argument("--state-dir", required=True, help="Persistent evidence directory, outside release-assets")
    parser.add_argument("--status", action="store_true", help="Read checkpoints without publishing")
    parser.add_argument("--check-only", action="store_true", help="Run checks/download/prepare/package verification without publication")
    args = parser.parse_args()
    plan = load_plan(args.plan)
    directory = Path(args.state_dir).resolve()
    if directory == Path(plan["assets"]) or Path(plan["assets"]) in directory.parents:
        raise ValueError("State directory must be outside release-assets")
    evidence = directory / plan["version"]
    if args.status:
        print(json.dumps(Checkpoints(evidence).data, indent=2))
        return
    with release_lock(directory):
        release = Release(plan, evidence)
        try:
            release.run(args.check_only)
        except BaseException:
            (evidence / "report.json").write_text(json.dumps({"status": "failed", "version": plan["version"]}))
            raise


if __name__ == "__main__":
    main()

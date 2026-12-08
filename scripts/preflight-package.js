#!/usr/bin/env node
/**
 * Pre-flight for desktop packaging: refuse to build an installer that silently
 * lacks work which is already committed.
 *
 * An installer is assembled from parts that go stale independently, and the
 * build itself notices none of them:
 *
 *   1. the renderer/main bundles — compiled from THIS checkout
 *   2. dreamcore                 — downloaded from the dream-core GitHub release
 *                                  pinned by package.json "dreamcoreVersion",
 *                                  NOT built from dream-core main
 *   3. dream-engine              — compiled into dreamcore, pinned by
 *                                  dream-core's Cargo.lock
 *
 * Each check is a mistake that was actually made or nearly made (2026-10-08:
 * the pin sat on v0.1.79 while dream-core main had the backend half of a new
 * feature; the v0.1.80 release then came out without macOS binaries because
 * GitHub had no macOS runner). See docs/guides/desktop-release-runbook.zh-CN.md.
 *
 * Usage:
 *   node scripts/preflight-package.js [--platform win32|darwin|linux] [--arch x64,arm64]
 * Called by scripts/build-with-builder.js before any build work.
 * Env:
 *   DREAM_SKIP_PREFLIGHT=1  skip (say why in the release notes / commit)
 *   GH_TOKEN / GITHUB_TOKEN used for GitHub API calls when present (rate limit)
 */

const { execSync } = require('child_process');
const path = require('path');
const { resolveDreamcoreVersion } = require('./resolveDreamcoreVersion.js');

const CORE_REPO = 'gaogg521/dream-core';
const ENGINE_REPO = 'gaogg521/dream-engine';
const PROJECT_ROOT = path.resolve(__dirname, '..');

const TRIPLES = {
  darwin: { x64: 'x86_64-apple-darwin', arm64: 'aarch64-apple-darwin' },
  win32: { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' },
  linux: { x64: 'x86_64-unknown-linux-gnu', arm64: 'aarch64-unknown-linux-gnu' },
};

/**
 * Files whose change makes a dreamcore binary different. Tests and docs do not.
 *
 * Path alone cannot settle a `crates/<crate>/src/<module>.rs` file: it holds
 * shipped code AND its inline `#[cfg(test)]` tests. So this is the cheap first
 * pass, and `isTestOnlyEdit` then clears the ones whose shipped half turns out
 * byte-identical.
 */
const isBuildRelevant = (file) =>
  (file === 'Cargo.toml' || file === 'Cargo.lock' || file.startsWith('.cargo/') || file.startsWith('crates/')) &&
  !/\/tests\//.test(file) &&
  !file.endsWith('_test.rs') &&
  !file.endsWith('.md');

/** Where an inline-test-only edit is worth probing: a crate's own sources. */
const INLINE_TEST_FILE = /^crates\/[^/]+\/src\/.+\.rs$/;
/** Probing costs two raw fetches per file; past this a release is due anyway. */
const INLINE_TEST_PROBE_LIMIT = 40;

/**
 * The part of a Rust source file that is compiled into a release binary, or
 * `null` when that cannot be established with certainty.
 *
 * `#[cfg(test)]` code reaches no release build, so an edit confined to it
 * cannot change dreamcore. Proving the confinement needs the file's structure,
 * and this does NOT parse Rust: it recognizes one shape, the column-0
 * `#[cfg(test)]` item this repo actually writes — a trailing `mod tests { … }`
 * closed by a column-0 `}`, or a one-line `const`/`use`/`type`. Any other
 * mention of a test cfg outside a comment returns `null`.
 *
 * The two mistakes are not symmetric: calling a test edit "shipped" costs one
 * needless release, while calling a shipped edit "test-only" packages a stale
 * backend. Every ambiguity therefore resolves to the former.
 */
const shippedSource = (text) => {
  const lines = text.split('\n');
  const kept = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!/^#\[cfg\(test\)\]$/.test(line)) {
      // A test cfg in a shape this does not model (mid-item, nested, cfg_attr,
      // `any(test, …)`) must not be mistaken for shipped code.
      if (!line.trimStart().startsWith('//') && /cfg(_attr)?\s*\(.*\btest\b/.test(line)) return null;
      kept.push(line);
      index += 1;
      continue;
    }
    // A doc comment or further attributes directly above the gate belong to the
    // gated item, so they leave with it.
    while (kept.length > 0 && /^(\/\/\/|#\[)/.test(kept[kept.length - 1])) kept.pop();
    index += 1;
    while (index < lines.length && /^#\[/.test(lines[index])) index += 1;
    const head = lines[index];
    if (head === undefined) return null;
    if (head.endsWith('{')) {
      index += 1;
      while (index < lines.length && lines[index] !== '}') index += 1;
      if (index >= lines.length) return null; // never closed at column 0
      index += 1;
    } else if (head.endsWith(';')) {
      index += 1;
    } else {
      return null; // a multi-line signature, or a shape not modelled here
    }
    // The blank separator below the item leaves with it, so inserting a gated
    // item does not read as a one-newline change to the shipped half.
    while (index < lines.length && lines[index] === '') index += 1;
  }
  return kept.join('\n');
};

/** True only when this file's shipped half is identical at `tag` and at main. */
async function isTestOnlyEdit(repo, tag, file) {
  if (file.status !== 'modified' || !INLINE_TEST_FILE.test(file.filename)) return false;
  try {
    const [pinned, current] = await Promise.all([
      rawFile(repo, tag, file.filename),
      rawFile(repo, 'main', file.filename),
    ]);
    const before = shippedSource(pinned);
    return before !== null && before === shippedSource(current);
  } catch {
    return false; // cannot read it -> assume it ships code
  }
}

const parseArgs = (argv) => {
  const read = (flag) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  return {
    platform: read('--platform') || process.platform,
    archs: (read('--arch') || process.arch).split(',').filter(Boolean),
  };
};

const git = (args) => execSync(`git ${args}`, { cwd: PROJECT_ROOT, encoding: 'utf8' }).trim();

async function github(pathname) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com${pathname}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'dream-ui-preflight',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub ${pathname} -> HTTP ${response.status}`);
  return response.json();
}

async function rawFile(repo, ref, file) {
  const response = await fetch(`https://raw.githubusercontent.com/${repo}/${ref}/${file}`);
  if (!response.ok) throw new Error(`${repo}@${ref}:${file} -> HTTP ${response.status}`);
  return response.text();
}

async function main() {
  const { platform, archs } = parseArgs(process.argv.slice(2));
  const fails = [];
  const warns = [];
  const fail = (message) => fails.push(message);

  console.log('==> pre-flight: is all committed work actually in this installer?');

  // --- 1. this checkout: what gets compiled is what is on GitHub ------------
  // CI checks out a pushed ref, so only local builds can be dirty or ahead.
  if (!process.env.CI) {
    try {
      const dirty = git('status --porcelain --untracked-files=no');
      if (dirty) {
        fail(
          `dream-ui has uncommitted changes — commit and push them, or the installer contains code nobody can find:\n${dirty
            .split('\n')
            .slice(0, 5)
            .map((line) => `        ${line}`)
            .join('\n')}`
        );
      }
      const ahead = git('rev-list --count @{u}..HEAD');
      if (ahead !== '0') fail(`dream-ui has ${ahead} commit(s) not pushed — push before packaging`);
    } catch (error) {
      warns.push(`could not inspect the dream-ui checkout (${error.message.split('\n')[0]})`);
    }
  }

  // --- 2. dreamcore: the pinned release contains dream-core main ------------
  const tag = resolveDreamcoreVersion(PROJECT_ROOT);
  if (process.env.DREAM_BACKEND_LOCAL_PATH || process.env.DREAM_BACKEND_RUN_ID) {
    warns.push(
      'dreamcore comes from DREAM_BACKEND_LOCAL_PATH / DREAM_BACKEND_RUN_ID, not the pinned release — this installer cannot be reproduced; do not publish it'
    );
  } else if (tag === 'latest') {
    fail('no "dreamcoreVersion" pin in package.json — packaging would take whatever release is newest');
  } else {
    try {
      const compare = await github(`/repos/${CORE_REPO}/compare/${tag}...main`);
      const changed = (compare.files || []).filter((file) => isBuildRelevant(file.filename));
      const testOnly =
        changed.length <= INLINE_TEST_PROBE_LIMIT
          ? await Promise.all(changed.map((file) => isTestOnlyEdit(CORE_REPO, tag, file)))
          : changed.map(() => false);
      const missing = changed.filter((_, at) => !testOnly[at]).map((file) => file.filename);
      const cleared = changed.length - missing.length;
      if (missing.length > 0) {
        const subjects = (compare.commits || [])
          .map((commit) => `        ${commit.sha.slice(0, 7)} ${commit.commit.message.split('\n')[0]}`)
          .slice(-10);
        fail(
          `pinned dreamcore ${tag} is ${compare.ahead_by} commit(s) behind dream-core main, ${missing.length} build-relevant file(s) changed — the installer would ship the old backend:\n${subjects.join('\n')}\n      fix: release dream-core (merge the release-please PR, then run the Release workflow for the new tag — tags do NOT trigger it), then bump "dreamcoreVersion"`
        );
      } else if (compare.ahead_by > 0) {
        const why = cleared > 0 ? `${cleared} of them touch inline tests only` : 'none of them build-relevant';
        warns.push(`dream-core main is ${compare.ahead_by} commit(s) past ${tag}, ${why}`);
      }
    } catch (error) {
      fail(
        `could not compare ${tag} with dream-core main (${error.message}) — cannot tell whether the backend is current`
      );
    }

    // --- 3. the release has the binaries this build will download -----------
    try {
      const release = await github(`/repos/${CORE_REPO}/releases/tags/${tag}`);
      const names = new Set((release.assets || []).map((asset) => asset.name));
      // Remote SSH installs its Core from this same pinned release on demand.
      for (const asset of [
        'dreamcore-compatibility-checksums.txt',
        `dreamcore-${tag}-x86_64-unknown-linux-gnu-glibc-2.28.tar.gz`,
      ]) {
        if (!names.has(asset)) {
          fail(
            `release ${tag} is missing remote SSH asset ${asset} — publish the compatibility assets before packaging`
          );
        }
      }
      for (const arch of archs) {
        const triple = TRIPLES[platform]?.[arch];
        if (!triple) continue;
        const asset = `dreamcore-${tag}-${triple}${platform === 'win32' ? '.zip' : '.tar.gz'}`;
        if (!names.has(asset)) {
          fail(
            `release ${tag} has no ${asset} — its Release workflow did not finish for this platform (re-run the failed jobs: gh run rerun <id> --failed)`
          );
        }
      }
    } catch (error) {
      fail(`could not read release ${tag} (${error.message})`);
    }
  }

  // --- 4. dream-engine work that no dreamcore contains yet -----------------
  try {
    const lock = await rawFile(CORE_REPO, 'main', 'Cargo.lock');
    const pin = (lock.match(/dream-engine\.git\?branch=main#([0-9a-f]{40})/) || [])[1];
    if (!pin) {
      warns.push('no dream-engine pin found in dream-core main Cargo.lock');
    } else {
      const compare = await github(`/repos/${ENGINE_REPO}/compare/${pin}...main`);
      if (compare.status === 'diverged' || compare.status === 'behind') {
        fail(
          `dream-core pins dream-engine ${pin.slice(0, 9)}, which is not on dream-engine main (history rewritten) — repin: cd dream-core && cargo update -p dream-engine-agent`
        );
      } else {
        const code = (compare.files || []).filter((file) => isBuildRelevant(file.filename)).length;
        if (code > 0) {
          warns.push(
            `dream-engine main has ${code} changed source file(s) past the pin ${pin.slice(0, 9)} — not in any dreamcore yet; if intended, ignore; else: cargo update -p dream-engine-agent in dream-core, then release`
          );
        }
      }
    }
  } catch (error) {
    warns.push(`could not check the dream-engine pin (${error.message})`);
  }

  console.log(`    platform ${platform}, arch ${archs.join(',')}, dreamcore ${tag}`);
  warns.forEach((warning) => console.log(`    warn: ${warning}`));
  if (fails.length > 0) {
    fails.forEach((failure) => console.log(`    FAIL: ${failure}`));
    console.log('\npre-flight failed — the installer would silently miss committed work.');
    console.log(
      'Fix the above (docs/guides/desktop-release-runbook.zh-CN.md), or set DREAM_SKIP_PREFLIGHT=1 if you know why.'
    );
    process.exit(1);
  }
  console.log('    pre-flight passed');
}

if (process.env.DREAM_SKIP_PREFLIGHT === '1') {
  console.log('⚠️  DREAM_SKIP_PREFLIGHT=1: packaging pre-flight skipped');
} else if (require.main === module) {
  main().catch((error) => {
    console.error(`pre-flight crashed: ${error.stack || error}`);
    process.exit(1);
  });
}

module.exports = { isBuildRelevant, isTestOnlyEdit, shippedSource };

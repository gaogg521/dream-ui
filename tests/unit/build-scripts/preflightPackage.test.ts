/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 *
 * The packaging pre-flight fails a build when dream-core main has changes the
 * pinned dreamcore release lacks. Which files count decides between a false
 * alarm on every docs commit and a silent miss of real backend code.
 */

import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { isBuildRelevant, shippedSource } = require('../../../scripts/preflight-package.js') as {
  isBuildRelevant: (file: string) => boolean;
  shippedSource: (text: string) => string | null;
};

const rust = (...lines: string[]) => lines.join('\n');

describe('preflight isBuildRelevant', () => {
  it('counts source, manifests and the lockfile (an engine re-pin lives only there)', () => {
    expect(isBuildRelevant('crates/dream-core-ai-agent/src/capability/backend_protocol_sink.rs')).toBe(true);
    expect(isBuildRelevant('Cargo.lock')).toBe(true);
    expect(isBuildRelevant('Cargo.toml')).toBe(true);
    expect(isBuildRelevant('.cargo/config.toml')).toBe(true);
  });

  it('ignores tests, docs and CI, which never change the shipped binary', () => {
    expect(isBuildRelevant('crates/dream-core-app/tests/shell_e2e.rs')).toBe(false);
    expect(isBuildRelevant('crates/dream-engine-agent/src/context_test.rs')).toBe(false);
    expect(isBuildRelevant('crates/dream-core-db/README.md')).toBe(false);
    expect(isBuildRelevant('docs/guides/anything.zh-CN.md')).toBe(false);
    expect(isBuildRelevant('.github/workflows/release.yml')).toBe(false);
    expect(isBuildRelevant('CHANGELOG.md')).toBe(false);
  });
});

/**
 * A crate source file carries shipped code and its inline `#[cfg(test)]` tests
 * in one path, so the path alone cannot clear a test-only commit. Getting this
 * wrong in the lenient direction packages a stale backend, so every shape the
 * extractor does not model must come back `null`.
 */
describe('preflight shippedSource', () => {
  const shipped = rust(
    'pub fn resolve() -> u8 {',
    '    7',
    '}',
    '',
    '#[cfg(test)]',
    'mod tests {',
    '    use super::*;',
    '',
    '    #[test]',
    '    fn resolves() {',
    '        assert_eq!(resolve(), 7);',
    '    }',
    '}',
    ''
  );

  it('drops a trailing test module', () => {
    expect(shippedSource(shipped)).toBe(rust('pub fn resolve() -> u8 {', '    7', '}', ''));
  });

  it('reads an edit inside the test module as no change to the shipped half', () => {
    const edited = shipped.replace('assert_eq!(resolve(), 7);', 'assert_eq!(resolve(), 7, "seven");');
    expect(shippedSource(edited)).toBe(shippedSource(shipped));
  });

  it('still sees a one-token edit to the shipped half', () => {
    const edited = shipped.replace('    7', '    8');
    expect(shippedSource(edited)).not.toBe(shippedSource(shipped));
  });

  it('takes a gated one-line item with the doc comment and separator above it', () => {
    const withConst = rust(
      'pub fn resolve() -> u8 {',
      '    7',
      '}',
      '',
      '/// Pinned so a rename cannot slip past the guard below.',
      '#[cfg(test)]',
      'const PINNED: &str = "CODEX_HOME";',
      '',
      '#[cfg(test)]',
      'mod tests {',
      '    use super::*;',
      '}',
      ''
    );
    expect(shippedSource(withConst)).toBe(shippedSource(shipped));
  });

  it('refuses a shape it does not model rather than guess', () => {
    // A gate inside an item: the column-0 scan cannot bound it.
    expect(
      shippedSource(rust('pub fn resolve() -> u8 {', '    #[cfg(test)]', '    let _ = 1;', '    7', '}', ''))
    ).toBeNull();
    // cfg_attr, and a compound cfg, are not the modelled attribute.
    expect(shippedSource(rust('#[cfg_attr(test, derive(Debug))]', 'pub struct S;', ''))).toBeNull();
    expect(shippedSource(rust('#[cfg(all(test, unix))]', 'mod tests {', '}', ''))).toBeNull();
    // A gated item whose signature wraps, so the head line ends in neither.
    expect(
      shippedSource(rust('#[cfg(test)]', 'fn helper(', '    value: u8,', ') -> u8 {', '    value', '}', ''))
    ).toBeNull();
    // A gated block that never closes at column 0.
    expect(shippedSource(rust('#[cfg(test)]', 'mod tests {', '    fn a() {}', ''))).toBeNull();
  });

  it('does not trip over a comment that merely mentions a test cfg', () => {
    const text = rust('//! Test doubles, gated behind `cfg(test)`.', 'pub struct Double;', '');
    expect(shippedSource(text)).toBe(text);
  });
});

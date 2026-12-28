import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  planProfileMove,
  requestProfileMove,
  resolveProfileLocation,
} from '../../../packages/desktop/src/process/utils/profileLocation';

let temp: string;
function fixture(unified = false) {
  temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'one-profile-test-')));
  const base = path.join(temp, 'One Work');
  const parent = path.join(temp, '新磁盘');
  fs.mkdirSync(parent);
  for (const dir of ['config', '1one', 'Partitions/one-browser'])
    fs.mkdirSync(path.join(base, dir), { recursive: true });
  fs.writeFileSync(path.join(base, '1one', 'one-backend.db'), 'data');
  fs.writeFileSync(path.join(base, 'Partitions/one-browser', 'Cookies'), 'session');
  fs.writeFileSync(
    path.join(base, 'config', '.one-env'),
    btoa(encodeURIComponent(JSON.stringify({ 'one.dir': { cacheDir: path.join(base, 'config'), workDir: temp } })))
  );
  const target = planProfileMove(base, parent);
  requestProfileMove(base, target, unified);
  const file = path.join(base, '.onework-location.json');
  function exited() {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete record.owner;
    fs.writeFileSync(file, JSON.stringify(record));
  }
  return { base, target, exited };
}
afterEach(() => {
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
});
describe('profile migration', () => {
  it.each([true, false])('sets unified work and log paths with existing settings: %s', (existing) => {
    const { base, target, exited } = fixture(true);
    if (!existing) fs.unlinkSync(path.join(base, 'config', '.one-env'));
    exited();
    expect(resolveProfileLocation(base, vi.fn())).toBe(target);
    const env = JSON.parse(decodeURIComponent(atob(fs.readFileSync(path.join(target, 'config', '.one-env'), 'utf8'))));
    expect(env['one.dir']).toEqual({
      cacheDir: path.join(target, 'config'),
      workDir: path.join(target, 'Workspace'),
      logDir: path.join(target, 'logs'),
    });
    expect(env['aionui.dir']).toEqual(env['one.dir']);
    expect(fs.statSync(env['one.dir'].workDir).isDirectory()).toBe(true);
  });
  it('requires a cold start, moves browser and database together, and refuses a missing active disk', () => {
    const { base, target, exited } = fixture();
    const fail = vi.fn();
    expect(() => resolveProfileLocation(base, fail)).toThrow(/still running/);
    exited();
    expect(resolveProfileLocation(base, fail)).toBe(target);
    expect(fail).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(target, 'Partitions/one-browser/Cookies'), 'utf8')).toBe('session');
    expect(fs.readFileSync(path.join(target, '1one/one-backend.db'), 'utf8')).toBe('data');
    expect(
      JSON.parse(decodeURIComponent(atob(fs.readFileSync(path.join(target, 'config', '.one-env'), 'utf8'))))['one.dir']
    ).toEqual({ cacheDir: path.join(target, 'config'), workDir: temp });
    expect(resolveProfileLocation(base, fail)).toBe(target);
    fs.renameSync(target, target + '-offline');
    expect(() => resolveProfileLocation(base, fail)).toThrow();
  });
  it('preserves existing snapshots, refuses nested targets and keeps the original active on failure', () => {
    const { base, target, exited } = fixture();
    expect(() => planProfileMove(base, base)).toThrow();
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'old.db'), 'old');
    exited();
    const fail = vi.fn();
    expect(resolveProfileLocation(base, fail)).toBe(base);
    expect(fail).toHaveBeenCalledOnce();
    expect(fs.readFileSync(path.join(target, 'old.db'), 'utf8')).toBe('old');
    expect(fs.readFileSync(path.join(base, '1one/one-backend.db'), 'utf8')).toBe('data');
  });
  it('rebases directory junctions without following cycles', () => {
    const { base, target, exited } = fixture();
    fs.symlinkSync(path.join(base, '1one'), path.join(base, '1one/loop'), 'junction');
    exited();
    expect(resolveProfileLocation(base, vi.fn())).toBe(target);
    expect(fs.realpathSync.native(path.join(target, '1one/loop'))).toBe(path.join(target, '1one'));
  });
});

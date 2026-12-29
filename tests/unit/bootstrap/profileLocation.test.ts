import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  scanProfileBackups,
  type VerifiedMove,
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
  function migrated() {
    const { base, target, exited } = fixture(true);
    fs.mkdirSync(path.join(base, 'Workspace'));
    fs.writeFileSync(path.join(base, 'Workspace', 'project'), 'keep');
    exited();
    let move!: VerifiedMove;
    expect(
      resolveProfileLocation(base, vi.fn(), (m) => {
        move = m;
      })
    ).toBe(target);
    return { base, target, move, finish: () => fs.unlinkSync(path.join(target, '.userdata-moved-from')) };
  }
  it.each(['immediate', 'after restart', 'replaced'])(
    'retains old output if the active copy is lost (%s)',
    async (mode) => {
      const { base, target, exited } = fixture(true);
      const relative = '1one/outputs/artifact.png';
      fs.mkdirSync(path.join(base, '1one/outputs'));
      fs.writeFileSync(path.join(base, relative), 'user output');
      exited();
      let move!: VerifiedMove;
      resolveProfileLocation(base, vi.fn(), (m) => {
        move = m;
      });
      fs.unlinkSync(path.join(target, '.userdata-moved-from'));
      if (mode === 'after restart') [move] = await scanProfileBackups(base, target);
      if (mode === 'replaced') fs.writeFileSync(path.join(target, relative), 'bad content');
      else fs.unlinkSync(path.join(target, relative));
      await move.clean();
      expect(fs.readFileSync(path.join(base, relative), 'utf8')).toBe('user output');
    }
  );
  it('requires repair and explicit cleanup, keeps settings, projects, new files and startup routing', async () => {
    const { base, target, move, finish } = migrated();
    await expect(move.clean()).rejects.toThrow();
    finish();
    fs.writeFileSync(path.join(base, '1one', 'new'), 'untouched');
    expect(await move.clean()).toEqual({ bytes: 11, skipped: 0 });
    for (const file of ['1one/one-backend.db', 'Partitions/one-browser/Cookies']) {
      expect(fs.existsSync(path.join(base, file))).toBe(false);
      expect(fs.existsSync(path.join(target, file))).toBe(true);
    }
    for (const file of ['config/.one-env', 'Workspace/project', '1one/new', '.onework-location.json']) {
      expect(fs.existsSync(path.join(base, file))).toBe(true);
    }
    expect(resolveProfileLocation(base, vi.fn())).toBe(target);
  });
  it('recognizes retained files after restart while preserving new files', async () => {
    const { base, target, finish } = migrated();
    expect(await scanProfileBackups(base, target)).toEqual([]);
    finish();
    fs.appendFileSync(path.join(target, '1one/one-backend.db'), 'new');
    fs.writeFileSync(path.join(base, '1one/later'), 'new file');
    expect(resolveProfileLocation(base, vi.fn())).toBe(target);
    const [backup] = await scanProfileBackups(base, target);
    expect(backup.bytes).toBe(11);
    expect((await backup.clean()).bytes).toBe(11);
    expect(fs.existsSync(path.join(base, '1one/later'))).toBe(true);
    expect(fs.existsSync(path.join(base, 'config/.one-env'))).toBe(true);
  });
  it('only offers matching legacy files and excludes the live profile', async () => {
    const { base, target, finish } = migrated();
    finish();
    const file = path.join(base, '.onework-location.json');
    const { active, token } = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ active, token }));
    fs.appendFileSync(path.join(target, '1one/one-backend.db'), 'more');
    expect(await scanProfileBackups(base, base)).toEqual([]);
    const [backup] = await scanProfileBackups(base, target);
    expect(backup.bytes).toBe(7);
    const cookies = path.join(target, 'Partitions/one-browser/Cookies');
    const oldTime = fs.statSync(cookies).mtime;
    fs.writeFileSync(cookies, 'changed');
    fs.utimesSync(cookies, oldTime, oldTime);
    await expect(backup.clean()).rejects.toThrow();
    fs.writeFileSync(cookies, 'session');
    const [verified] = await scanProfileBackups(base, target);
    await verified.clean();
    expect(fs.existsSync(path.join(base, '1one/one-backend.db'))).toBe(true);
    expect(fs.existsSync(path.join(target, 'Partitions/one-browser/Cookies'))).toBe(true);
  });
  it('never offers an old backup again after keeping it', () => {
    const { base, target, finish } = migrated();
    finish();
    const prompt = vi.fn();
    expect(resolveProfileLocation(base, vi.fn(), prompt)).toBe(target);
    expect(prompt).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(base, '1one/one-backend.db'))).toBe(true);
  });
  it.each(['source', 'target', 'identity', 'browser'])(
    'stops before deleting anything on change to %s',
    async (kind) => {
      const { base, target, move, finish } = migrated();
      finish();
      if (kind === 'source') fs.writeFileSync(path.join(base, 'Partitions/one-browser/Cookies'), 'modified');
      else if (kind === 'browser') fs.renameSync(path.join(target, 'Partitions'), path.join(target, 'gone'));
      else fs.unlinkSync(path.join(target, kind === 'target' ? '1one/one-backend.db' : '.onework-profile-id'));
      await expect(move.clean()).rejects.toThrow();
      expect(fs.existsSync(path.join(base, '1one/one-backend.db'))).toBe(true);
      expect(fs.existsSync(path.join(base, 'Partitions/one-browser/Cookies'))).toBe(true);
    }
  );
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

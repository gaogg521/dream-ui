import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { USERDATA_MOVED_FROM_MARKER } from '@/common/platform';

type Location = { active: string; token?: string; pending?: string; owner?: number; unified?: boolean };
const marker = '.onework-profile-id';
const locationFile = (base: string) => path.join(base, '.onework-location.json');
function save(base: string, location: Location) {
  const file = locationFile(base);
  const temporary = file + '.' + randomUUID();
  fs.writeFileSync(temporary, JSON.stringify(location), { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, file);
}
function read(base: string): Location {
  const file = locationFile(base);
  if (!fs.existsSync(file)) return { active: base };
  const state: Location = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    state.active !== base &&
    (!state.token ||
      !path.isAbsolute(state.active) ||
      fs.readFileSync(path.join(state.active, marker), 'utf8') !== state.token)
  )
    throw Error('One Work data folder unavailable');
  return state;
}
function within(root: string, file: string) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
function validate(base: string, source: string, target: string) {
  if (
    !path.isAbsolute(target) ||
    path.basename(target) !== path.basename(base) ||
    within(source, target) ||
    within(base, target) ||
    fs.existsSync(target)
  )
    throw Error('Choose a different folder without an existing One Work profile.');
}
export function planProfileMove(base: string, parent: string) {
  const current = read(base);
  const pending = path.join(fs.realpathSync.native(parent), path.basename(base));
  validate(base, current.active, pending);
  fs.accessSync(parent, fs.constants.W_OK);
  return pending;
}
export function requestProfileMove(base: string, pending: string, unified = true) {
  const state = read(base);
  validate(base, state.active, pending);
  save(base, { ...state, pending, unified, owner: process.pid });
}
function digest(file: string, buffer: Buffer) {
  const fd = fs.openSync(file, 'r');
  try {
    const hash = createHash('sha256');
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}
function copyVerified(source: string, target: string, unified: boolean) {
  for (const entry of ['config', 'config/.one-env', 'config/.aionui-env', '1one', USERDATA_MOVED_FROM_MARKER]) {
    if (fs.lstatSync(path.join(source, entry), { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error('Linked data or configuration directory: ' + entry);
  }
  if (fs.existsSync(path.join(source, USERDATA_MOVED_FROM_MARKER))) throw Error('Previous path repair is incomplete');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const rebase = (file: string) => (within(source, file) ? path.join(target, path.relative(source, file)) : file);
  function copy(dir: string) {
    const out = rebase(dir);
    fs.mkdirSync(out, { mode: 0o700 });
    for (const name of fs.readdirSync(dir)) {
      if (
        dir === source &&
        [
          marker,
          '.onework-location.json',
          '.onework-location.json.moving',
          'DevToolsActivePort',
          'SingletonLock',
          'SingletonCookie',
          'SingletonSocket',
        ].includes(name)
      )
        continue;
      const file = path.join(dir, name);
      const dest = path.join(out, name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) {
        // Never traverse linked workspaces. Rebase internal skill junctions.
        const link = fs.readlinkSync(file);
        const absolute = path.resolve(dir, link);
        const directory = process.platform === 'win32' && fs.statSync(file).isDirectory();
        fs.symlinkSync(rebase(absolute), dest, directory ? 'junction' : 'file');
      } else if (stat.isDirectory()) copy(file);
      else if (stat.isFile()) {
        fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
        if (digest(file, buffer) !== digest(dest, buffer)) throw Error('Verification failed: ' + name);
        fs.utimesSync(dest, stat.atime, stat.mtime);
      } else throw Error('Unsupported entry: ' + name);
    }
  }
  copy(source);
  const config = path.join(target, 'config');
  if (unified) {
    for (const directory of [config, path.join(target, 'Workspace'), path.join(target, 'logs')]) {
      if (fs.lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink())
        throw Error('Linked storage directory: ' + directory);
      fs.mkdirSync(directory, { recursive: true });
    }
  }
  const files = ['.one-env', '.aionui-env'].filter((name) => fs.existsSync(path.join(config, name)));
  if (unified && !files.length) files.push('.one-env');
  for (const name of files) {
    const file = path.join(target, 'config', name);
    const env = fs.existsSync(file) ? JSON.parse(decodeURIComponent(atob(fs.readFileSync(file, 'utf8')))) : {};
    for (const key of ['one.dir', 'aionui.dir']) {
      for (const field of ['cacheDir', 'workDir', 'logDir']) {
        const value = env[key]?.[field];
        if (typeof value === 'string' && path.isAbsolute(value)) env[key][field] = rebase(value);
      }
    }
    if (unified) {
      const dirs = {
        cacheDir: config,
        ...(env['one.dir'] ?? env['aionui.dir']),
        workDir: path.join(target, 'Workspace'),
        logDir: path.join(target, 'logs'),
      };
      env['one.dir'] = dirs;
      env['aionui.dir'] = dirs;
    }
    fs.writeFileSync(file, btoa(encodeURIComponent(JSON.stringify(env))));
  }
  fs.writeFileSync(path.join(target, USERDATA_MOVED_FROM_MARKER), source);
}

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

// Runs synchronously before Electron opens Chromium storage or starts Core.
// Never fall back to the backup when a previously activated disk is missing.
export function resolveProfileLocation(base: string, onFailure: (error: unknown) => void) {
  const { active, token, pending, owner, unified } = read(base);
  if (!pending) return active;
  if (owner && running(owner)) throw Error('One Work is still running');
  const lock = locationFile(base) + '.moving';
  if (fs.existsSync(lock)) {
    const previous = Number(fs.readFileSync(lock, 'utf8'));
    if (previous && running(previous)) throw Error('Migration already in progress');
    fs.unlinkSync(lock);
  }
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  try {
    const parent = fs.realpathSync.native(path.dirname(pending));
    if (path.join(parent, path.basename(base)) !== pending) throw Error('Destination changed');
    validate(base, active, pending);
    copyVerified(active, pending, unified === true);
    const id = randomUUID();
    fs.writeFileSync(path.join(pending, marker), id, { flag: 'wx' });
    save(base, { active: pending, token: id });
    return pending;
  } catch (error) {
    save(base, { active, token });
    onFailure(error);
    return active;
  } finally {
    fs.unlinkSync(lock);
  }
}

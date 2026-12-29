import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { USERDATA_MOVED_FROM_MARKER } from '@/common/platform';

type Backup = { source: string; token?: string; manifest?: string };
type Location = {
  backups?: Backup[];
  active: string;
  token?: string;
  pending?: string;
  owner?: number;
  unified?: boolean;
};
// Legacy installations retain these filenames and directory keys across upgrades.
const legacyEnvFile = '.aionui-env';
const legacyDirKey = 'aionui.dir';
const databaseFiles = ['one-backend.db', 'aionui-backend.db'];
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
// Enumerate managed folders ourselves. A stored hash can prove a match, never supply a deletion path.
const managed = new Set([
  '1one',
  'Updates',
  'Partitions',
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Service Worker',
  'blob_storage',
  'logs',
]);
type Candidate = { relative: string; stat: fs.Stats; hash?: string; duplicate?: fs.Stats; destination?: fs.Stats };
export type VerifiedMove = {
  retained?: number;
  source: string;
  target: string;
  bytes: number;
  clean: () => Promise<{ bytes: number; skipped: number }>;
};

function unchanged(file: string, expected: fs.Stats) {
  const now = fs.lstatSync(file, { throwIfNoEntry: false });
  return (
    now &&
    !now.isSymbolicLink() &&
    now.dev === expected.dev &&
    now.ino === expected.ino &&
    (expected.isDirectory()
      ? now.isDirectory()
      : now.isFile() && now.size === expected.size && now.mtimeMs === expected.mtimeMs)
  );
}

function verifiedMove(base: string, source: string, target: string, id: string, entries: Candidate[]): VerifiedMove {
  const root = fs.lstatSync(source);
  const activeRoot = fs.lstatSync(target);
  function checkLocation() {
    const state = read(base);
    if (
      state.active !== target ||
      state.token !== id ||
      state.pending ||
      !unchanged(source, root) ||
      !unchanged(target, activeRoot) ||
      fs.existsSync(path.join(target, USERDATA_MOVED_FROM_MARKER)) ||
      within(fs.realpathSync.native(source), fs.realpathSync.native(target)) ||
      within(fs.realpathSync.native(target), fs.realpathSync.native(source))
    )
      throw Error('Profile location changed or repair incomplete');
  }
  return {
    source,
    target,
    bytes: entries.reduce((n, e) => n + (e.hash ? e.stat.size : 0), 0),
    async clean() {
      checkLocation();
      const directories = new Map(entries.filter((e) => !e.hash).map((e) => [e.relative, e.stat]));
      function safe(e: Candidate) {
        for (let dir = path.dirname(e.relative); dir !== '.'; dir = path.dirname(dir)) {
          const expected = directories.get(dir);
          if (!expected || !unchanged(path.join(source, dir), expected)) return false;
        }
        return unchanged(source, root) && unchanged(path.join(source, e.relative), e.stat);
      }
      // A manifest describes the migration, not what still exists at confirmation.
      // Never remove the last copy. SQLite sidecars may be checkpointed into
      // the live database during startup and are validated as a group below.
      function hasLiveCopy(entry: Candidate) {
        const primary = entry.relative.replace(/-(wal|shm|journal)$/i, '');
        if (
          primary !== entry.relative &&
          path.dirname(primary) === '1one' &&
          databaseFiles.includes(path.basename(primary).toLowerCase())
        )
          return entries.some((e) => e.destination && e.relative === primary);
        for (let dir = path.dirname(entry.relative); dir !== '.'; dir = path.dirname(dir)) {
          if (!fs.lstatSync(path.join(target, dir), { throwIfNoEntry: false })?.isDirectory()) return false;
        }
        const file = fs.lstatSync(path.join(target, entry.relative), { throwIfNoEntry: false });
        return file?.isFile() && (entry.stat.size === 0 || file.size > 0);
      }
      const outputCopies = new Map<string, fs.Stats>();
      const isOutput = (entry: Candidate) => entry.relative.startsWith('1one' + path.sep + 'outputs' + path.sep);
      // Check the entire old snapshot before unlinking anything, including SQLite sidecars.
      for (const entry of entries) {
        if (!safe(entry)) throw Error('Original data changed');
        if (!entry.hash) continue;
        if ((await fileHash(path.join(source, entry.relative))) !== entry.hash) throw Error('Original data changed');
        // Saved artifacts are not live databases. A different file at the
        // same path is not evidence that the output is still recoverable.
        if (!entry.duplicate && isOutput(entry) && hasLiveCopy(entry)) {
          const live = path.join(target, entry.relative);
          const stat = fs.lstatSync(live);
          if (stat.size === entry.stat.size && (await fileHash(live)) === entry.hash)
            outputCopies.set(entry.relative, stat);
        }
        // Size and mtime alone cannot prove that a pre-manifest backup is still duplicated.
        if (entry.duplicate && (await fileHash(path.join(target, entry.relative))) !== entry.hash)
          throw Error('Migrated copy changed');
      }
      checkLocation();
      for (const entry of entries) {
        if (!entry.hash && ['1one', 'Partitions'].includes(entry.relative)) {
          const folder = fs.lstatSync(path.join(target, entry.relative));
          if (!folder.isDirectory() || folder.isSymbolicLink()) throw Error('Migrated data folder unavailable');
        }
        if (entry.duplicate && !unchanged(path.join(target, entry.relative), entry.duplicate))
          throw Error('Migrated copy changed');
        if (entry.destination) {
          const db = fs.lstatSync(path.join(target, entry.relative));
          if (!db.isFile() || db.ino !== entry.destination.ino || db.dev !== entry.destination.dev || !db.size)
            throw Error('Database replaced');
        }
      }
      let bytes = 0,
        skipped = 0;
      // Post-order, no recursive removal. New files, links and non-empty folders stay.
      let batch = 0;
      for (const entry of entries) {
        if (++batch % 100 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          checkLocation();
        }
        const file = path.join(source, entry.relative);
        try {
          const output = outputCopies.get(entry.relative);
          if (
            !safe(entry) ||
            (entry.hash && !hasLiveCopy(entry)) ||
            (entry.hash &&
              !entry.duplicate &&
              isOutput(entry) &&
              (!output || !unchanged(path.join(target, entry.relative), output)))
          ) {
            skipped++;
            continue;
          }
          if (entry.hash) {
            fs.unlinkSync(file);
            bytes += entry.stat.size;
          } else fs.rmdirSync(file);
        } catch (error) {
          if (entry.hash || (error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') skipped++;
        }
      }
      return { bytes, skipped };
    },
  };
}

function copyVerified(source: string, target: string, unified: boolean) {
  for (const entry of ['config', 'config/.one-env', 'config/' + legacyEnvFile, '1one', USERDATA_MOVED_FROM_MARKER]) {
    if (fs.lstatSync(path.join(source, entry), { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error('Linked data or configuration directory: ' + entry);
  }
  if (fs.existsSync(path.join(source, USERDATA_MOVED_FROM_MARKER))) throw Error('Previous path repair is incomplete');
  const entries: Candidate[] = [];
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const rebase = (file: string) => (within(source, file) ? path.join(target, path.relative(source, file)) : file);
  function copy(dir: string) {
    const out = rebase(dir);
    fs.mkdirSync(out, { mode: 0o700 });
    for (const name of fs.readdirSync(dir)) {
      if (dir === source && /^\.onework-backup-[a-f0-9-]+\.json$/.test(name)) continue;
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
      const relative = path.relative(source, file);
      const eligible = managed.has(relative.split(path.sep)[0]) && (dir !== source || stat.isDirectory());
      if (stat.isSymbolicLink()) {
        // Never traverse linked workspaces. Rebase internal skill junctions.
        const link = fs.readlinkSync(file);
        const absolute = path.resolve(dir, link);
        const directory = process.platform === 'win32' && fs.statSync(file).isDirectory();
        fs.symlinkSync(rebase(absolute), dest, directory ? 'junction' : 'file');
      } else if (stat.isDirectory()) {
        copy(file);
        if (eligible) entries.push({ relative, stat });
      } else if (stat.isFile()) {
        fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
        const hash = digest(file, buffer);
        if (hash !== digest(dest, buffer)) throw Error('Verification failed: ' + name);
        fs.utimesSync(dest, stat.atime, stat.mtime);
        if (eligible)
          entries.push({
            relative,
            stat,
            hash,
            destination: databaseFiles.includes(name.toLowerCase()) ? fs.statSync(dest) : undefined,
          });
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
  const files = ['.one-env', legacyEnvFile].filter((name) => fs.existsSync(path.join(config, name)));
  if (unified && !files.length) files.push('.one-env');
  for (const name of files) {
    const file = path.join(target, 'config', name);
    const env = fs.existsSync(file) ? JSON.parse(decodeURIComponent(atob(fs.readFileSync(file, 'utf8')))) : {};
    for (const key of ['one.dir', legacyDirKey]) {
      for (const field of ['cacheDir', 'workDir', 'logDir']) {
        const value = env[key]?.[field];
        if (typeof value === 'string' && path.isAbsolute(value)) env[key][field] = rebase(value);
      }
    }
    if (unified) {
      const dirs = {
        cacheDir: config,
        ...(env['one.dir'] ?? env[legacyDirKey]),
        workDir: path.join(target, 'Workspace'),
        logDir: path.join(target, 'logs'),
      };
      env['one.dir'] = dirs;
      env[legacyDirKey] = dirs;
    }
    fs.writeFileSync(file, btoa(encodeURIComponent(JSON.stringify(env))));
  }
  fs.writeFileSync(path.join(target, USERDATA_MOVED_FROM_MARKER), source);
  return entries;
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
export function resolveProfileLocation(
  base: string,
  onFailure: (error: unknown) => void,
  onVerified?: (move: VerifiedMove) => void
) {
  const { active, token, pending, owner, unified, backups } = read(base);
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
    const entries = copyVerified(active, pending, unified === true);
    const id = randomUUID();
    fs.writeFileSync(path.join(pending, marker), id, { flag: 'wx' });
    const move = verifiedMove(base, active, pending, id, entries);
    const manifest = '.onework-backup-' + id + '.json';
    const hashes = Object.fromEntries(entries.filter((e) => e.hash).map((e) => [e.relative, e.hash]));
    fs.writeFileSync(path.join(base, manifest), JSON.stringify(hashes), { flag: 'wx', mode: 0o600 });
    const older = backups ?? (active !== base ? [{ source: base }] : []);
    save(base, { active: pending, token: id, backups: [{ source: active, token, manifest }, ...older] });
    if (move.bytes) onVerified?.(move);
    return pending;
  } catch (error) {
    save(base, { active, token, backups });
    onFailure(error);
    return active;
  } finally {
    fs.unlinkSync(lock);
  }
}

async function fileHash(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Older releases only recorded the active folder. For those backups require
// matching file contents on both disks. Never infer ownership from timestamps.
export async function scanProfileBackups(base: string, current: string) {
  const { active, token, pending, backups } = read(base);
  const moves: VerifiedMove[] = [];
  if (
    active === base ||
    current !== active ||
    pending ||
    !token ||
    fs.existsSync(path.join(active, USERDATA_MOVED_FROM_MARKER))
  )
    return moves;
  for (const backup of backups ?? [{ source: base }]) {
    const source = backup.source;
    if (
      !path.isAbsolute(source) ||
      path.basename(source) !== path.basename(base) ||
      !fs.existsSync(source) ||
      fs.lstatSync(source).isSymbolicLink() ||
      within(active, source) ||
      within(source, active)
    )
      continue;
    if (
      source !== base &&
      (!backup.token ||
        !fs.existsSync(path.join(source, marker)) ||
        fs.readFileSync(path.join(source, marker), 'utf8') !== backup.token)
    )
      continue;
    const manifest = backup.manifest;
    const hashes: Record<string, string> | undefined =
      manifest && /^\.onework-backup-[a-f0-9-]+\.json$/.test(manifest) && fs.existsSync(path.join(base, manifest))
        ? JSON.parse(fs.readFileSync(path.join(base, manifest), 'utf8'))
        : undefined;
    const entries: Candidate[] = [];
    let retained = 0;
    async function visit(relative: string) {
      const file = path.join(source, relative);
      const dest = path.join(active, relative);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return;
      const next = fs.lstatSync(dest, { throwIfNoEntry: false });
      if (stat.isSymbolicLink() || next?.isSymbolicLink()) {
        retained++;
        return;
      }
      if (stat.isDirectory()) {
        if (!next?.isDirectory()) {
          retained++;
          return;
        }
        for (const name of await fs.promises.readdir(file)) await visit(path.join(relative, name));
        entries.push({ relative, stat });
      } else if (stat.isFile() && relative.includes(path.sep)) {
        const db = databaseFiles.includes(path.basename(file).toLowerCase());
        if (db && !next?.isFile()) throw Error('Missing active database');
        if (!next?.isFile()) {
          retained++;
          return;
        }
        const hash =
          hashes?.[relative] ??
          (!hashes && next?.isFile() && next.size === stat.size ? await fileHash(dest) : undefined);
        if (!hash || hash !== (await fileHash(file))) {
          retained++;
          return;
        }
        entries.push({
          relative,
          stat,
          hash,
          duplicate: hashes ? undefined : next,
          destination: db ? next : undefined,
        });
      }
    }
    for (const name of managed) await visit(name);
    // Keep SQLite and its journal together when any member cannot be verified.
    for (const name of databaseFiles) {
      const prefix = path.join('1one', name);
      const group = [prefix, prefix + '-wal', prefix + '-shm', prefix + '-journal'];
      if (group.some((rel) => fs.existsSync(path.join(source, rel)) && !entries.some((e) => e.relative === rel))) {
        for (let i = entries.length - 1; i >= 0; i--)
          if (group.includes(entries[i].relative)) {
            entries.splice(i, 1);
            retained++;
          }
      }
    }
    const move = verifiedMove(base, source, active, token, entries);
    move.retained = retained;
    if (move.bytes || retained) moves.push(move);
  }
  return moves;
}

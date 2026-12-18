// Prepare a new directory only. To import a database, supply a separate
// standalone *offline backup*, never a running app's SQLite file.
import { copyFileSync, constants, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

const name = 'orkeva-verified-canvas-preview';
const [target, option, backup, ...rest] = process.argv.slice(2);
if (!target || !isAbsolute(target) || rest.length || (option && (option !== '--from-offline-backup' || !backup || !isAbsolute(backup)))) {
  throw new Error('Usage: node scripts/prepare-verified-canvas-preview.mjs ABSOLUTE_NEW_DIR [--from-offline-backup ABSOLUTE_CLOSED_BACKUP_DB]');
}
const dest = resolve(target);
if (basename(dest) !== name && !basename(dest).endsWith('-' + name)) {
  throw new Error('Choose a new directory whose final name is or ends with orkeva-verified-canvas-preview.');
}
if (realpathSync(dirname(dest)) !== dirname(dest)) {
  throw new Error('Use a canonical destination path with an existing parent directory.');
}
function checkNoSidecars(file) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      lstatSync(file + suffix);
      throw new Error('SQLite sidecars found. Supply a standalone offline backup, not a live database file.');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
}
let sourceBefore;
if (backup) {
  sourceBefore = lstatSync(backup, { bigint: true });
  if (realpathSync(backup) !== resolve(backup) || !sourceBefore.isFile() || sourceBefore.nlink !== 1n) {
    throw new Error('The offline backup must be an independent (not hard-linked) regular file at its canonical location.');
  }
  checkNoSidecars(backup);
}
// No overwrite on interruption: completion is recorded only if the copy
// succeeds. If initialization failed, use a different new directory.
mkdirSync(dest, { mode: 0o700 });
mkdirSync(join(dest, 'workspace'), { mode: 0o700 });
if (backup) {
  const copy = join(dest, 'orkeva.db');
  copyFileSync(backup, copy, constants.COPYFILE_EXCL);
  checkNoSidecars(backup);
  const after = lstatSync(backup, { bigint: true });
  if (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some(key => sourceBefore[key] !== after[key])) {
    throw new Error('The backup changed during copying. The preview directory was not marked ready.');
  }
  const db = new DatabaseSync(copy, { readOnly: true });
  try {
    const result = db.prepare('PRAGMA quick_check').all();
    if (result.length !== 1 || result[0].quick_check !== 'ok') {
      throw new Error('The copied SQLite file failed quick_check.');
    }
  } finally {
    db.close();
  }
}
writeFileSync(join(dest, '.' + name + '.json'), JSON.stringify({ format: 1, profile: name, dataDir: dest }) + '\n',
  { flag: 'wx', mode: 0o600 });
console.log('Prepared an independent verified-canvas preview data directory.');
console.log('Use a distinct preview port and only synthetic or separately isolated workspace paths.');
if (backup) console.log('The database copy retains absolute paths. Do not use it with an original project.');

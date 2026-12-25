/** Reading, backing up and writing the hosts file. */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { ChangedError, CliError, PermissionError } from "./errors.ts";

const KEEP_BACKUPS = 20;
const LOCK_WAIT_MS = 3000;

export const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? "";
const isDenied = (e: unknown): boolean => ["EACCES", "EPERM", "EROFS"].includes(errorCode(e));

export function read(path: string): Buffer {
  try {
    return fs.readFileSync(path);
  } catch (e) {
    if (errorCode(e) === "ENOENT") throw new CliError(`There is no hosts file at ${path}`);
    if (isDenied(e)) throw new PermissionError(`This terminal isn't allowed to read ${path}`);
    throw e;
  }
}

export type Backup = { name: string; path: string; when: Date };

/** Newest first. */
export function backups(path: string): Backup[] {
  const prefix = `${basename(path)}.hostedit-`;
  const found: Backup[] = [];
  for (const name of fs.readdirSync(dirname(path))) {
    if (!name.startsWith(prefix)) continue;
    const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z\.bak$/.exec(name.slice(prefix.length));
    if (!m) continue;
    const [y, mo, d, h, mi, s, ms] = m.slice(1).map(Number) as [number, number, number, number, number, number, number];
    found.push({ name, path: join(dirname(path), name), when: new Date(Date.UTC(y, mo - 1, d, h, mi, s, ms)) });
  }
  return found.sort((a, b) => (a.name < b.name ? 1 : -1));
}

function writeAll(fd: number, bytes: Buffer): void {
  let done = 0;
  while (done < bytes.length) done += fs.writeSync(fd, bytes, done, bytes.length - done, done);
  fs.ftruncateSync(fd, bytes.length);
  fs.fsyncSync(fd);
}

function makeBackup(path: string, bytes: Buffer): Backup {
  // Later than every existing backup, so "newest" is right even if the clock went back.
  const newest = backups(path)[0]?.when.getTime() ?? 0;
  const when = new Date(Math.max(Date.now(), newest + 1));
  const name = `${basename(path)}.hostedit-${when.toISOString().replace(/[-:.]/g, "")}.bak`;
  const target = join(dirname(path), name);
  const fd = fs.openSync(target, "wx", 0o644);
  try {
    writeAll(fd, bytes);
  } finally {
    fs.closeSync(fd);
  }
  if (!fs.readFileSync(target).equals(bytes)) throw new CliError(`The backup ${target} didn't save correctly, so nothing was changed.`);
  return { name, path: target, when };
}

/** Keeps the newest ones and the very first, which is the file before hostedit. */
function pruneBackups(path: string): void {
  for (const old of backups(path).slice(KEEP_BACKUPS, -1)) {
    try {
      fs.unlinkSync(old.path);
    } catch {
      // An old backup that can't be removed does no harm.
    }
  }
}

function lockOwnerIsGone(lock: string): boolean {
  try {
    const pid = Number(fs.readFileSync(lock, "utf8"));
    if (!Number.isInteger(pid) || pid <= 0) return Date.now() - fs.statSync(lock).mtimeMs > LOCK_WAIT_MS;
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return errorCode(e) === "ESRCH";
  }
}

export function withLock<T>(path: string, run: () => T): T {
  const lock = `${path}.hostedit.lock`;
  const started = Date.now();
  const deadline = started + LOCK_WAIT_MS;
  const pause = (): unknown => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      // Windows answers "denied" for a moment while another process deletes its lock.
      if (process.platform === "win32" && isDenied(e) && Date.now() - started < 500) {
        pause();
        continue;
      }
      if (errorCode(e) !== "EEXIST") throw e;
      if (lockOwnerIsGone(lock)) {
        fs.rmSync(lock, { force: true });
      } else if (Date.now() > deadline) {
        throw new CliError(`Another hostedit is still working. If that's wrong, delete ${lock}`);
      } else {
        pause();
      }
    }
  }
  try {
    return run();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/**
 * Replaces `before` with `after`, keeping a backup.
 *
 * The file is rewritten in place and not swapped for a new one, because a swap
 * drops its permissions on Windows and breaks symlinks and container mounts.
 * What a swap would protect against, a half-finished write, is covered by the
 * backup made first, the read-back afterwards and the rollback if they differ.
 */
export function commit(path: string, before: Buffer, after: Buffer): Backup {
  let fd: number | undefined;
  try {
    fd = fs.openSync(path, "r+");
    const file = fd;
    return withLock(path, () => {
      const backup = makeBackup(path, before);
      let written = false;
      try {
        if (!read(path).equals(before)) throw new ChangedError(path);
        try {
          written = true;
          writeAll(file, after);
          if (!read(path).equals(after)) throw new Error("the file read back differently");
        } catch (e) {
          const reason = (e as Error).message;
          try {
            writeAll(file, before);
          } catch {
            throw new CliError(`Writing failed (${reason}) and so did putting the original back. It is saved in ${backup.path}`);
          }
          throw new CliError(`Writing failed (${reason}). The original content was put back.`);
        }
      } finally {
        if (!written) fs.rmSync(backup.path, { force: true });
      }
      pruneBackups(path);
      return backup;
    });
  } catch (e) {
    if (isDenied(e)) throw new PermissionError(`This terminal isn't allowed to change ${path}`);
    throw e;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

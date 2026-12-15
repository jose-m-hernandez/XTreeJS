import { $ } from 'bun';
import { getCachedTools, toolCommand } from './detect-tools.js';
import * as path from 'path';
import * as fs from 'fs/promises';
import { constants as fsConstants } from 'fs';
import { randomUUID } from 'crypto';

export interface OperationResult {
  success: boolean;
  error?: string;
}

export interface CopyOptions {
  /** Replace items that already exist at the destination. Off by default. */
  overwrite?: boolean;
  /** Replace only these destination paths: the ones the user was asked about. */
  replace?: string[];
}

export interface CopyResult extends OperationResult {
  /**
   * Set when the copy was refused because these destination paths already
   * exist. Nothing was copied; retry with `{ overwrite: true }` to replace them.
   */
  conflicts?: string[];
}

/**
 * Why these sources can't share one folder, or null. Names that differ only in
 * letter case or in how an accent is encoded are one file on a case-insensitive
 * disk (the macOS default), so they are refused everywhere.
 */
function nameClash(sources: string[]): string | null {
  const seen = new Map<string, string>();
  for (const src of sources) {
    const name = path.basename(src);
    const folded = name.normalize('NFC').toUpperCase().toLowerCase();
    const other = seen.get(folded);
    if (other === name) return `Two items would both be named ${name}`;
    if (other !== undefined) {
      return `${other} and ${name} differ only in letter case or accent form; a case-insensitive disk would keep one. Nothing was changed: rename one, or use separate folders.`;
    }
    seen.set(folded, name);
  }
  return null;
}

/**
 * Where each source would land in `destination`, and which of those landing
 * spots are taken by an existing file or directory.
 */
async function findCopyConflicts(
  sources: string[],
  destination: string
): Promise<{ conflicts: string[]; sameAsSource: string | null }> {
  const conflicts: string[] = [];
  // Compare real paths so a symlinked folder can't hide that the destination
  // is the source's own folder, or inside a folder being copied.
  const realDest = await realPathOrResolved(destination);
  for (const src of sources) {
    const name = path.basename(src);
    const destPath = path.join(destination, name);
    const realSrc = path.join(await realPathOrResolved(path.dirname(src)), name);
    const destInsideSrc = realDest === realSrc || realDest.startsWith(realSrc + path.sep);
    if (path.join(realDest, name) === realSrc || destInsideSrc) {
      return { conflicts, sameAsSource: src };
    }
    if (await pathExists(destPath)) conflicts.push(destPath);
  }
  return { conflicts, sameAsSource: null };
}

/** fs.realpath, or the plain resolved path when it doesn't exist yet. */
async function realPathOrResolved(p: string): Promise<string> {
  try {
    return await fs.realpath(p);
  } catch {
    return path.resolve(p);
  }
}

/** lstat-based existence: a dangling symlink counts as existing. */
async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch (err: any) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

export async function copyFiles(
  sources: string[],
  destination: string,
  options: CopyOptions = {}
): Promise<CopyResult> {
  try {
    const tools = getCachedTools();

    const clash = nameClash(sources);
    if (clash) return { success: false, error: clash };
    const check = await findCopyConflicts(sources, destination);
    if (check.sameAsSource) {
      return { success: false, error: `Can't copy ${check.sameAsSource} onto or into itself` };
    }
    const approved = new Set(options.replace);
    const mayReplace = (p: string) => options.overwrite === true || approved.has(p);
    const refused = check.conflicts.filter((c) => !mayReplace(c));
    if (refused.length > 0) {
      return {
        success: false,
        error: options.replace
          ? `${refused.map((c) => path.basename(c)).join(', ')} appeared in ${destination} after you were asked. Nothing was copied; copy again to be asked about it.`
          : `${refused.length} item(s) already exist in ${destination}`,
        conflicts: refused,
      };
    }

    // Ensure destination directory exists
    await fs.mkdir(destination, { recursive: true });

    for (const src of sources) {
      // Look again right before writing: the preflight can be out of date.
      const destPath = path.join(destination, path.basename(src));
      if (!mayReplace(destPath) && (await pathExists(destPath))) {
        return { success: false, error: `${destPath} appeared during the copy; it was not replaced` };
      }
      if (tools?.rsync) {
        const result = await $`${toolCommand('rsync')} -a --ignore-times ${src} ${destination}/`.quiet().nothrow();
        if (result.exitCode !== 0) {
          return { success: false, error: `rsync failed for ${src}` };
        }
      } else {
        const error = await copyEntryNoFollow(src, destPath);
        if (error) return { success: false, error };
      }
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

/**
 * Copy one file, symlink or directory to `dest` without rsync, merging into
 * a directory that already exists. A symlink already at a destination path
 * is removed and replaced, never written through: `cp` and `fs.copyFile`
 * both open an existing destination and follow it, so replacing a file
 * whose name in `dest` is a link would overwrite the link's target outside
 * the destination. A file is written beside `dest` and renamed over it, so a
 * hard link at `dest` is replaced without changing the file's other links.
 * A directory is never replaced by a file or the other way
 * round; that returns an error instead. Returns an error message, or null.
 */
async function copyEntryNoFollow(src: string, dest: string): Promise<string | null> {
  const srcStat = await fs.lstat(src);
  const destStat = await fs.lstat(dest).catch((err: any) => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });

  if (destStat?.isSymbolicLink()) {
    await fs.unlink(dest);
  } else if (destStat && destStat.isDirectory() !== srcStat.isDirectory()) {
    return srcStat.isDirectory()
      ? `Cannot replace the file ${dest} with a directory`
      : `Cannot replace the directory ${dest} with a file`;
  }

  if (srcStat.isDirectory()) {
    if (!destStat || destStat.isSymbolicLink()) await fs.mkdir(dest, { mode: srcStat.mode & 0o7777 });
    for (const name of await fs.readdir(src)) {
      const error = await copyEntryNoFollow(path.join(src, name), path.join(dest, name));
      if (error) return error;
    }
  } else if (srcStat.isSymbolicLink()) {
    await fs.symlink(await fs.readlink(src), dest);
  } else {
    const part = path.join(path.dirname(dest), `.xtree-copy-${randomUUID()}`);
    try {
      await fs.copyFile(src, part, fsConstants.COPYFILE_EXCL);
      await fs.chmod(part, srcStat.mode & 0o7777);
      await fs.rename(part, dest);
    } catch (err) {
      await fs.unlink(part).catch(() => {});
      throw err;
    }
  }
  return null;
}

export async function moveFiles(
  sources: string[],
  destination: string
): Promise<OperationResult> {
  type MovePlan = { src: string; destPath: string; isDirectory: boolean };

  try {
    const clash = nameClash(sources);
    if (clash) return { success: false, error: clash };

    await fs.mkdir(destination, { recursive: true });
    const moves: MovePlan[] = [];

    for (const src of sources) {
      const destPath = path.join(destination, path.basename(src));
      const stat = await fs.lstat(src);

      try {
        await fs.lstat(destPath);
        return { success: false, error: `Destination already exists: ${destPath}` };
      } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
      }

      moves.push({ src, destPath, isDirectory: stat.isDirectory() });
    }

    const moved: MovePlan[] = [];
    try {
      for (const move of moves) {
        // rename() replaces silently, so look again right before it.
        if (await pathExists(move.destPath)) {
          throw new Error(`Destination already exists: ${move.destPath}`);
        }
        await fs.rename(move.src, move.destPath);
        moved.push(move);
      }
      return { success: true };
    } catch (err: any) {
      for (const move of moved.reverse()) {
        try {
          await fs.rename(move.destPath, move.src);
        } catch {
          return {
            success: false,
            error: `Move failed and rollback failed for ${move.src}: ${err.message}`,
          };
        }
      }

      if (err?.code !== 'EXDEV') {
        return { success: false, error: err.message };
      }
    }

    const copyResult = await copyFiles(sources, destination, { overwrite: false });
    if (!copyResult.success) return copyResult;

    for (const move of moves) {
      if (move.isDirectory) {
        await fs.rm(move.src, { recursive: true });
      } else {
        await fs.unlink(move.src);
      }
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteFiles(
  sources: string[]
): Promise<OperationResult> {
  try {
    const tools = getCachedTools();
    if (!tools?.trash) {
      return {
        success: false,
        error: 'Safe delete requires the `trash` CLI. Install it and retry.',
      };
    }

    for (const src of sources) {
      const result = await $`${toolCommand('trash')} ${src}`.quiet().nothrow();
      if (result.exitCode !== 0) {
        return {
          success: false,
          error: `trash failed for ${src}`,
        };
      }
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function pruneDirectory(
  dirPath: string
): Promise<OperationResult> {
  try {
    const stat = await fs.lstat(dirPath);
    if (!stat.isDirectory()) {
      return { success: false, error: 'Not a directory' };
    }

    const tools = getCachedTools();
    if (!tools?.trash) {
      return {
        success: false,
        error: 'Safe prune requires the `trash` CLI. Install it and retry.',
      };
    }

    const result = await $`${toolCommand('trash')} ${dirPath}`.quiet().nothrow();
    if (result.exitCode !== 0) {
      return { success: false, error: `trash failed for ${dirPath}` };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

/** A new name typed by the user must be a plain name, never a path. */
function invalidNameReason(name: string): string | null {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    return 'must be a file name, not a path';
  }
  return null;
}

/**
 * True when `target` exists and is not `src` itself. On a case-insensitive
 * volume (the macOS default) `a.txt` -> `A.txt` finds the source under the
 * new name; that is a case change, not a collision.
 */
async function isTakenByAnotherFile(src: string, target: string): Promise<boolean> {
  let targetStat;
  try {
    targetStat = await fs.lstat(target);
  } catch (err: any) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
  const srcStat = await fs.lstat(src);
  const sameInode = targetStat.ino === srcStat.ino && targetStat.dev === srcStat.dev;
  // Same inode under a name that differs only by case is the same directory
  // entry on a case-insensitive disk (macOS): a case-only rename. Same inode
  // under any other name is a hard link, and rename() between two links to
  // one file does nothing, so treat it as taken.
  const caseOnly =
    path.dirname(src) === path.dirname(target) &&
    path.basename(src).toLowerCase() === path.basename(target).toLowerCase();
  return !(sameInode && caseOnly);
}

export async function renameFile(
  oldPath: string,
  newName: string
): Promise<OperationResult> {
  try {
    if (invalidNameReason(newName)) {
      return { success: false, error: 'Rename must be a file name, not a path' };
    }

    const dir = path.dirname(oldPath);
    const newPath = path.join(dir, newName);
    // fs.rename silently replaces an existing file; a rename never should.
    if (await isTakenByAnotherFile(oldPath, newPath)) {
      return { success: false, error: `${newName} already exists` };
    }
    await fs.rename(oldPath, newPath);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function makeDirectory(
  parentPath: string,
  name: string
): Promise<OperationResult> {
  try {
    const dirPath = path.join(parentPath, name);
    await fs.mkdir(dirPath, { recursive: true });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export interface FileAttributes {
  permissions: string;
  owner: number;
  group: number;
  mode: number;
  size: number;
  mtime: Date;
  atime: Date;
  isDirectory: boolean;
  isSymlink: boolean;
}

export async function getFileAttributes(
  filePath: string
): Promise<FileAttributes> {
  const stat = await fs.lstat(filePath);
  return {
    permissions: (stat.mode & 0o777).toString(8),
    owner: stat.uid,
    group: stat.gid,
    mode: stat.mode,
    size: stat.size,
    mtime: stat.mtime,
    atime: stat.atime,
    isDirectory: stat.isDirectory(),
    isSymlink: stat.isSymbolicLink(),
  };
}

export async function setFilePermissions(
  filePath: string,
  mode: number
): Promise<OperationResult> {
  try {
    await fs.chmod(filePath, mode);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

/**
 * Renames each file whose name matches `fromPattern` (a `*` glob, case
 * insensitive) to `toPattern`, where each `*` takes the text the matching `*`
 * captured: `*.txt` -> `*.md`.
 *
 * Every new name is worked out and checked before anything is renamed. A
 * rename that would leave the directory, replace a file that exists, or give
 * two files the same name is reported in `errors` and skipped, so a pattern
 * like `*.txt` -> `notes.txt` can never collapse several files into one.
 */
export async function patternRename(
  files: string[],
  fromPattern: string,
  toPattern: string
): Promise<{ success: boolean; renamed: number; errors: string[] }> {
  const errors: string[] = [];
  let renamed = 0;

  // Convert glob pattern to regex, capturing * as groups
  const fromEscaped = fromPattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '(.*)');
  const fromRegex = new RegExp(`^${fromEscaped}$`, 'i');

  type Plan = { src: string; dest: string; fileName: string; newName: string };
  const plans: Plan[] = [];

  for (const filePath of files) {
    const fileName = path.basename(filePath);
    const match = fileName.match(fromRegex);
    if (!match) continue;

    // Build new name by substituting captured groups into toPattern
    let captureIdx = 1;
    let pos = 0;
    let newName = '';
    for (let i = 0; i < toPattern.length; i++) {
      if (toPattern[i] === '*' && captureIdx < match.length) {
        newName += toPattern.slice(pos, i) + match[captureIdx];
        captureIdx++;
        pos = i + 1;
      }
    }
    newName += toPattern.slice(pos);

    if (newName === fileName) continue;
    if (invalidNameReason(newName)) {
      errors.push(`${fileName}: new name "${newName}" is not a plain file name`);
      continue;
    }
    plans.push({ src: filePath, dest: path.join(path.dirname(filePath), newName), fileName, newName });
  }

  // Two files bound for the same new path: rename neither.
  const destCount = new Map<string, number>();
  for (const p of plans) destCount.set(p.dest, (destCount.get(p.dest) ?? 0) + 1);

  for (const plan of plans) {
    if ((destCount.get(plan.dest) ?? 0) > 1) {
      errors.push(`${plan.fileName}: more than one file would be renamed to ${plan.newName}`);
      continue;
    }
    try {
      if (await isTakenByAnotherFile(plan.src, plan.dest)) {
        errors.push(`${plan.fileName}: ${plan.newName} already exists`);
        continue;
      }
      await fs.rename(plan.src, plan.dest);
      renamed++;
    } catch (err: any) {
      errors.push(`${plan.fileName}: ${err.message}`);
    }
  }

  return { success: errors.length === 0, renamed, errors };
}

/**
 * The command line for the user's editor: $VISUAL, then $EDITOR, then `vi`.
 * The variable may carry arguments (`code --wait`, `subl -w`); they are split
 * on whitespace, with simple single or double quotes around a part that
 * contains spaces (`"/Applications/My Editor.app/x" -w`).
 */
export function editorCommand(env: Record<string, string | undefined> = process.env): string[] {
  const raw = (env.VISUAL || env.EDITOR || '').trim() || 'vi';
  const parts: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) parts.push(m[1] ?? m[2] ?? m[3]);
  return parts;
}

export async function openInEditor(filePath: string): Promise<void> {
  const proc = Bun.spawn([...editorCommand(), filePath], {
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  await proc.exited;
}

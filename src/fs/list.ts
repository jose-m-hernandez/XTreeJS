import * as path from 'path';
import * as fs from 'fs/promises';
import type { Dirent } from 'fs';
import { mapLimit, FS_CONCURRENCY } from '../util/map-limit.js';
import type { SortOrder, SortDirection } from '../types.js';

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isSymlink: boolean;
  isExecutable: boolean;
  size: number;
  mtime: Date;
}

/**
 * Stats `fullPath` and builds a FileEntry for it, or returns null if it
 * can't be stat'd (e.g. a race with deletion, a broken symlink target).
 */
async function toFileEntry(fullPath: string, name: string): Promise<FileEntry | null> {
  try {
    const stat = await fs.lstat(fullPath);
    return {
      name,
      path: fullPath,
      isDirectory: stat.isDirectory(),
      isSymlink: stat.isSymbolicLink(),
      isExecutable: !stat.isDirectory() && (stat.mode & 0o111) !== 0,
      size: stat.size,
      mtime: stat.mtime,
    };
  } catch {
    return null;
  }
}

/**
 * One directory level: every entry readdir returns, hidden files and symlinks
 * included, stat'd with bounded concurrency. Entries that vanish or can't be
 * stat'd between the readdir and the lstat are skipped.
 *
 * This used to shell out to `fd` when it was installed. fd's defaults hide
 * dotfiles, gitignored files and symlinks, so the file list changed with
 * whether fd happened to be on the PATH, and fd only returns names, so every
 * entry still needed an lstat. For a single level, readdir is both correct
 * and faster.
 */
async function listOneLevel(dirPath: string): Promise<FileEntry[]> {
  let names: string[];
  try {
    names = await fs.readdir(dirPath);
  } catch {
    return [];
  }
  const entries = await mapLimit(names, FS_CONCURRENCY, (name) =>
    toFileEntry(path.join(dirPath, name), name)
  );
  return entries.filter((e): e is FileEntry => e !== null);
}

export function sortEntries(
  entries: FileEntry[],
  sortOrder: SortOrder = 'name',
  sortDirection: SortDirection = 'asc'
): FileEntry[] {
  if (sortOrder === 'unsorted') return entries;

  const sorted = [...entries];
  const dir = sortDirection === 'asc' ? 1 : -1;

  sorted.sort((a, b) => {
    // Directories always sort first
    if (a.isDirectory && !b.isDirectory) return -1;
    if (!a.isDirectory && b.isDirectory) return 1;

    let cmp = 0;
    switch (sortOrder) {
      case 'name':
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        break;
      case 'ext': {
        const extA = path.extname(a.name).toLowerCase();
        const extB = path.extname(b.name).toLowerCase();
        cmp = extA.localeCompare(extB);
        if (cmp === 0) {
          cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        }
        break;
      }
      case 'size':
        cmp = a.size - b.size;
        break;
      case 'date':
        cmp = a.mtime.getTime() - b.mtime.getTime();
        break;
    }
    return cmp * dir;
  });

  return sorted;
}

export function filterByFilespec(
  entries: FileEntry[],
  filespec: string
): FileEntry[] {
  if (!filespec || filespec === '*') return entries;

  const specs = filespec.trim().split(/\s+/);
  return entries.filter((entry) => {
    if (entry.isDirectory) return true; // always show directories
    return specs.some((spec) => matchFilespec(entry.name, spec));
  });
}

export function matchFilespec(name: string, spec: string): boolean {
  if (spec === '*') return true;
  // Convert filespec glob to regex: * -> .*, ? -> .
  const escaped = spec
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(name);
}

export async function listDirectory(
  dirPath: string,
  sortOrder: SortOrder = 'name',
  sortDirection: SortDirection = 'asc',
  filespec: string = '*'
): Promise<FileEntry[]> {
  let entries = await listOneLevel(dirPath);
  entries = filterByFilespec(entries, filespec);
  entries = sortEntries(entries, sortOrder, sortDirection);

  return entries;
}

export async function listDirectoryRecursive(
  dirPath: string,
  sortOrder: SortOrder = 'name',
  sortDirection: SortDirection = 'asc',
  filespec: string = '*'
): Promise<FileEntry[]> {
  const entries: FileEntry[] = [];

  async function walk(dir: string): Promise<void> {
    try {
      const names = await fs.readdir(dir);
      for (const name of names) {
        const fullPath = path.join(dir, name);
        const entry = await toFileEntry(fullPath, path.relative(dirPath, fullPath));
        if (!entry) continue;
        if (entry.isDirectory) {
          await walk(fullPath);
        } else {
          entries.push(entry);
        }
      }
    } catch {
      // Skip dirs we can't read
    }
  }

  await walk(dirPath);
  let filtered = filterByFilespec(entries, filespec);
  filtered = sortEntries(filtered, sortOrder, sortDirection);
  return filtered;
}

export async function listAllFilesRecursive(dirPath: string): Promise<string[]> {
  const paths: string[] = [];

  async function walk(dir: string): Promise<void> {
    try {
      const names = await fs.readdir(dir);
      for (const name of names) {
        const fullPath = path.join(dir, name);
        try {
          const stat = await fs.lstat(fullPath);
          if (stat.isDirectory()) {
            await walk(fullPath);
          } else {
            paths.push(fullPath);
          }
        } catch {
          // Skip
        }
      }
    } catch {
      // Skip
    }
  }

  await walk(dirPath);
  return paths;
}

export async function hasSubdirectories(dirPath: string): Promise<boolean> {
  try {
    // lstat semantics, on purpose: a symlink to a dir does not count here,
    // although expandNode lists it (known asymmetry, not changed).
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) return true;
      if (entry.isSymbolicLink() || hasKnownType(entry)) continue;
      // DT_UNKNOWN: the Dirent says nothing, so ask lstat.
      try {
        const stat = await fs.lstat(path.join(dirPath, entry.name));
        if (stat.isDirectory()) return true;
      } catch {
        continue;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function hasKnownType(entry: Dirent): boolean {
  return (
    entry.isFile() ||
    entry.isBlockDevice() ||
    entry.isCharacterDevice() ||
    entry.isFIFO() ||
    entry.isSocket()
  );
}

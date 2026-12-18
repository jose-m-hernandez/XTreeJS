// Content-hash-based duplicate detection and merge planning.
//
// Born from a real cleanup job: several old backup copies of a "Sites"
// folder tree, with cosmetic differences (.DS_Store, AppleDouble ._* files,
// Windows thumbs.db) masking whether the real content was actually the
// same. This module answers "is A the same as B" and "what would merging
// N folders into one actually produce" without guessing -- a file is only
// ever considered a duplicate when its SHA-256 matches exactly, and a path
// that disagrees across sources is surfaced as a conflict rather than
// silently resolved by picking one side.

import * as fs from 'fs/promises';
import { createReadStream, constants as fsConstants } from 'fs';
import { createHash } from 'crypto';
import * as path from 'path';

export type JunkPredicate = (name: string) => boolean;

// Filesystem noise that differs between copies without representing real
// content: macOS Finder/AppleDouble files and the Windows thumbnail cache.
export const isJunkFile: JunkPredicate = (name) =>
  name === '.DS_Store' || name.startsWith('._') || name.toLowerCase() === 'thumbs.db';

export async function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

// relative path -> sha256 content hash
export interface FileManifest extends Map<string, string> {
  /** symlinks and special files found in the tree and not read */
  skipped: string[];
  /** every directory under the root, so a merge can keep the empty ones */
  directories: string[];
}

export async function scanTree(
  root: string,
  isJunk: JunkPredicate = isJunkFile
): Promise<FileManifest> {
  const manifest: FileManifest = Object.assign(new Map<string, string>(), {
    skipped: [] as string[],
    directories: [] as string[],
  });

  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      // Only a regular file is noise. A directory or symlink with a junk name
      // can hold or point to real content.
      if (entry.isFile() && isJunk(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        manifest.directories.push(path.relative(root, full));
        await walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full);
        manifest.set(rel, await hashFile(full));
      } else {
        manifest.skipped.push(path.relative(root, full));
      }
    }
  }

  await walk(root);
  return manifest;
}

// A folder on disk, told apart by device and inode rather than by spelling, so
// symlinks and letter case cannot make one folder look like two. `self` is
// missing when the path does not exist yet; `chain` then starts at its nearest
// existing parent.
async function folderIdentity(dir: string): Promise<{ self?: string; chain: Set<string> }> {
  let current = path.resolve(dir);
  let exists = true;
  let real: string;
  for (;;) {
    try {
      real = await fs.realpath(current);
      break;
    } catch (err: any) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      exists = false;
      current = path.dirname(current);
    }
  }

  const ids: string[] = [];
  for (let at = real; ; at = path.dirname(at)) {
    const stat = await fs.stat(at, { bigint: true });
    ids.push(`${stat.dev}:${stat.ino}`);
    if (at === path.dirname(at)) break;
  }
  return { self: exists ? ids[0] : undefined, chain: new Set(ids) };
}

/**
 * Why these two folders cannot be compared or merged -- they are one folder, or
 * one holds the other -- or null when they are separate. Comparing a folder
 * with itself would otherwise call the only copy safe to discard.
 */
export async function overlapRefusal(
  dirA: string,
  dirB: string,
  labelA: string = dirA,
  labelB: string = dirB
): Promise<string | null> {
  const [a, b] = await Promise.all([folderIdentity(dirA), folderIdentity(dirB)]);
  let problem: string;
  if (a.self && a.self === b.self) problem = `${labelA} and ${labelB} are the same folder`;
  else if (a.self && b.chain.has(a.self)) problem = `${labelA} holds ${labelB}`;
  else if (b.self && a.chain.has(b.self)) problem = `${labelB} holds ${labelA}`;
  else return null;
  return `Refusing: ${problem}. Choose separate folders; nothing was compared or merged.`;
}

export interface TreeComparison {
  /** paths present only in A */
  onlyInA: string[];
  /** paths present only in B */
  onlyInB: string[];
  /** paths present in both with matching content */
  identical: string[];
  /** paths present in both, but content differs -- needs a human decision */
  conflicts: string[];
  /** symlinks and special files in A, which were not compared */
  notCompared: string[];
}

export function compareManifests(a: FileManifest, b: FileManifest): TreeComparison {
  const onlyInA: string[] = [];
  const identical: string[] = [];
  const conflicts: string[] = [];

  for (const [rel, hash] of a) {
    if (!b.has(rel)) {
      onlyInA.push(rel);
    } else if (b.get(rel) === hash) {
      identical.push(rel);
    } else {
      conflicts.push(rel);
    }
  }

  const onlyInB = [...b.keys()].filter((rel) => !a.has(rel));

  onlyInA.sort();
  onlyInB.sort();
  identical.sort();
  conflicts.sort();
  const notCompared = [...a.skipped].sort();
  return { onlyInA, onlyInB, identical, conflicts, notCompared };
}

/** Is `a` a subset of `b` -- i.e. safe to discard `a` outright? */
export function isRedundant(comparison: TreeComparison): boolean {
  return (
    comparison.onlyInA.length === 0 &&
    comparison.conflicts.length === 0 &&
    comparison.notCompared.length === 0
  );
}

// Shared by the CLI and the TUI report pane so both surfaces describe a
// comparison identically.
export function formatComparisonLines(
  labelA: string,
  labelB: string,
  cmp: TreeComparison
): string[] {
  const lines: string[] = [];
  lines.push(`${labelA}  vs  ${labelB}`);
  lines.push(`  identical: ${cmp.identical.length}`);
  lines.push(`  only in ${labelA}: ${cmp.onlyInA.length}`);
  for (const rel of cmp.onlyInA) lines.push(`    ${rel}`);
  lines.push(`  only in ${labelB}: ${cmp.onlyInB.length}`);
  for (const rel of cmp.onlyInB) lines.push(`    ${rel}`);
  lines.push(`  conflicts (same path, different content): ${cmp.conflicts.length}`);
  for (const rel of cmp.conflicts) lines.push(`    ${rel}`);
  const skipped = cmp.notCompared.length;
  if (skipped > 0) {
    lines.push(`  not compared in ${labelA} (symlinks and special files): ${skipped}`);
    for (const rel of cmp.notCompared) lines.push(`    ${rel}`);
  }
  lines.push('');
  if (cmp.onlyInA.length > 0 || cmp.conflicts.length > 0) {
    lines.push(`${labelA} has content not present in ${labelB} -- do not discard without reviewing the differences above.`);
  } else if (skipped > 0) {
    lines.push(`${labelA} holds ${skipped} item(s) that were not compared -- do not discard without reviewing them.`);
  } else {
    lines.push(`${labelA} is a redundant subset of ${labelB} -- safe to discard ${labelA}.`);
  }
  return lines;
}

export interface MergeAction {
  type: 'copy' | 'conflict-copy';
  relPath: string;
  sourceRoot: string;
  /** where under the destination this lands; differs from relPath only for conflict-copy */
  destRelPath: string;
}

export interface MergePlan {
  actions: MergeAction[];
  /** every directory in any source, relative to it; made even when empty */
  directories: string[];
  totalUniquePaths: number;
  duplicateCopiesSkipped: number;
  conflicts: Array<{ relPath: string; sources: string[] }>;
  /** symlinks and special files in the sources, which the merge does not copy */
  notMerged: string[];
}

// For any relative path found in more than one source: if every occurrence
// hashes the same, it's a true duplicate (kept once). If any occurrence
// disagrees, every version is kept side by side with a "(CONFLICT-<source>)"
// suffix rather than picking a winner -- silent data loss is worse than an
// extra file to review by hand.
export async function planMerge(
  sourceRoots: string[],
  isJunk: JunkPredicate = isJunkFile
): Promise<MergePlan> {
  const manifests = new Map<string, FileManifest>();
  for (const root of sourceRoots) {
    manifests.set(root, await scanTree(root, isJunk));
  }

  const allRels = new Set<string>();
  for (const m of manifests.values()) {
    for (const rel of m.keys()) allRels.add(rel);
  }

  const actions: MergeAction[] = [];
  const conflicts: Array<{ relPath: string; sources: string[] }> = [];
  let duplicateCopiesSkipped = 0;
  // Every destination name in use, so two sources with the same folder name
  // (or a real file already named like a conflict copy) never share one.
  const usedDest = new Set(allRels);

  for (const rel of [...allRels].sort()) {
    const present = sourceRoots
      .filter((root) => manifests.get(root)!.has(rel))
      .map((root) => ({ root, hash: manifests.get(root)!.get(rel)! }));

    const hashes = new Set(present.map((p) => p.hash));

    if (hashes.size === 1) {
      actions.push({
        type: 'copy',
        relPath: rel,
        sourceRoot: present[0].root,
        destRelPath: rel,
      });
      duplicateCopiesSkipped += present.length - 1;
    } else {
      conflicts.push({ relPath: rel, sources: present.map((p) => p.root) });
      const ext = path.extname(rel);
      const base = rel.slice(0, rel.length - ext.length);
      for (const { root } of present) {
        const tag = path.basename(root).replace(/\s+/g, '_');
        let destRelPath = `${base} (CONFLICT-${tag})${ext}`;
        for (let n = 2; usedDest.has(destRelPath); n++) {
          destRelPath = `${base} (CONFLICT-${tag}-${n})${ext}`;
        }
        usedDest.add(destRelPath);
        actions.push({
          type: 'conflict-copy',
          relPath: rel,
          sourceRoot: root,
          destRelPath,
        });
      }
    }
  }

  return {
    actions,
    directories: [...new Set(sourceRoots.flatMap((root) => manifests.get(root)!.directories))].sort(),
    totalUniquePaths: allRels.size,
    duplicateCopiesSkipped,
    conflicts,
    notMerged: sourceRoots
      .flatMap((root) => manifests.get(root)!.skipped.map((rel) => path.join(root, rel)))
      .sort(),
  };
}

export interface MergeExecutionResult {
  copied: number;
  errors: string[];
}

// The first symlink on the way from `destRoot` down to `rel`, or null. Writing
// past one lands wherever it points, which can be inside a source.
async function linkOnTheWay(destRoot: string, rel: string): Promise<string | null> {
  let at = destRoot;
  for (const part of rel.split(path.sep)) {
    at = path.join(at, part);
    try {
      if ((await fs.lstat(at)).isSymbolicLink()) return at;
    } catch (err: any) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }
  return null;
}

async function refuseLinkOnTheWay(destRoot: string, rel: string): Promise<void> {
  const link = await linkOnTheWay(destRoot, rel);
  if (link) throw new Error(`${link} is a symlink in the destination; nothing was written there`);
}

export async function executeMergePlan(
  plan: MergePlan,
  destRoot: string
): Promise<MergeExecutionResult> {
  let copied = 0;
  const errors: string[] = [];

  for (const action of plan.actions) {
    const src = path.join(action.sourceRoot, action.relPath);
    const dest = path.join(destRoot, action.destRelPath);
    try {
      await refuseLinkOnTheWay(destRoot, action.destRelPath);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      // Never replace a file already in the destination: a merge into a
      // non-empty directory reports the clash instead of losing that file.
      await fs.copyFile(src, dest, fsConstants.COPYFILE_EXCL);
      // Preserve the source's mtime so the merged copy still reflects when
      // the content was actually last touched, not when it was merged.
      const stat = await fs.stat(src);
      await fs.utimes(dest, stat.atime, stat.mtime);
      copied++;
    } catch (err: any) {
      errors.push(`${action.relPath}: ${err.message}`);
    }
  }

  for (const rel of plan.directories) {
    try {
      await refuseLinkOnTheWay(destRoot, rel);
      await fs.mkdir(path.join(destRoot, rel), { recursive: true });
    } catch (err: any) {
      errors.push(`${rel}: ${err.message}`);
    }
  }

  return { copied, errors };
}

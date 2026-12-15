// The copy command's ask-before-replacing flow, kept apart from the screen so
// it can be tested with a stand-in for the confirm box.

import * as fs from 'fs/promises';
import * as path from 'path';
import { copyFiles, type CopyResult } from '../fs/operations.js';

const NAMES_SHOWN = 5;

/** Keeps both ends of a long name or path, within `max` characters. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = Math.floor((max - 3) / 2);
  return `${text.slice(0, max - 3 - tail)}...${text.slice(-tail)}`;
}

/**
 * What the confirm box says when a copy would land on existing names. A file
 * of the same name is replaced, but a folder of the same name is merged into
 * and keeps its other files, so the question says that when a folder is
 * involved instead of promising a plain "replace".
 */
export async function replaceQuestion(conflicts: string[], destDir: string): Promise<string> {
  const listed = conflicts.slice(0, NAMES_SHOWN).map((c) => clip(path.basename(c), 40));
  const hidden = conflicts.length - listed.length;
  if (hidden > 0) listed.push(`and ${hidden} more not shown`);
  const names = listed.join(', ');
  const isFolder = await Promise.all(
    conflicts.map((c) => fs.lstat(c).then((s) => s.isDirectory(), () => false))
  );
  const lead = `${conflicts.length} item(s) already exist in ${clip(destDir, 60)} (${names}).`;
  if (!isFolder.some(Boolean)) return `${lead} Replace them?`;
  return `${lead} Replace same-named files and merge into same-named folders, keeping their other files?`;
}

/**
 * Copy, and if anything at the destination would be replaced, ask first.
 * Returns the copy's result, or null when the user said no (nothing copied).
 */
export async function copyAskingFirst(
  sources: string[],
  destDir: string,
  ask: (question: string) => Promise<boolean>
): Promise<CopyResult | null> {
  const first = await copyFiles(sources, destDir);
  if (!first.conflicts) return first;
  // Nothing was copied yet: ask before replacing anything.
  if (!(await ask(await replaceQuestion(first.conflicts, destDir)))) return null;
  return copyFiles(sources, destDir, { replace: [...first.conflicts, ...(first.inside ?? [])] });
}

// Non-interactive entry point for the dedupe feature: `xtree dedupe ...`.
// Kept separate from the TUI so it can run in scripts/CI without a
// terminal, and so the core logic in fs/dedupe.ts stays UI-agnostic.

import * as path from 'path';
import {
  scanTree,
  compareManifests,
  isRedundant,
  formatComparisonLines,
  planMerge,
  executeMergePlan,
  overlapRefusal,
} from '../fs/dedupe.js';

const USAGE = `Usage:
  xtree dedupe compare <dirA> <dirB>
      Compare two directory trees by content hash (ignoring regular files
      named .DS_Store, ._* (AppleDouble) or thumbs.db). Reports paths unique to each
      side and any path present in both with conflicting content. Symlinks
      and special files are not compared. Exits with status 1 if dirA is NOT
      a redundant subset of dirB, or holds any of those, and 0 otherwise.
      Exits with status 2, comparing nothing, if the two are the same folder
      or one holds the other.

  xtree dedupe merge <destDir> <sourceDir> [<sourceDir> ...]
      Merge two or more directory trees into <destDir>, deduplicating any
      file whose content is identical everywhere it appears. A path with
      different content across sources is never silently resolved -- every
      version is written to <destDir> with a "(CONFLICT-<source>)" suffix
      for manual review. Sources are left untouched. Empty directories are
      copied. Symlinks and special files are not: they are listed and the
      exit status is 1. Nothing is written through a symlink already in
      <destDir>; that is listed too, with status 1. No two
      of the folders given may be the same or hold one another (status 2).`;

async function runCompare(args: string[]): Promise<number> {
  const [dirA, dirB] = args;
  if (!dirA || !dirB) {
    console.error(USAGE);
    return 2;
  }
  const refusal = await overlapRefusal(path.resolve(dirA), path.resolve(dirB), dirA, dirB);
  if (refusal) {
    console.error(refusal);
    return 2;
  }
  const a = await scanTree(path.resolve(dirA));
  const b = await scanTree(path.resolve(dirB));
  const cmp = compareManifests(a, b);
  for (const line of formatComparisonLines(dirA, dirB, cmp)) console.log(line);
  return isRedundant(cmp) ? 0 : 1;
}

async function runMerge(args: string[]): Promise<number> {
  const [destArg, ...sourceArgs] = args;
  if (!destArg || sourceArgs.length < 2) {
    console.error(USAGE);
    return 2;
  }
  const dest = path.resolve(destArg);
  const sources = sourceArgs.map((s) => path.resolve(s));

  const folders = [dest, ...sources];
  for (let i = 0; i < folders.length; i++) {
    for (let j = i + 1; j < folders.length; j++) {
      const refusal = await overlapRefusal(folders[i], folders[j], args[i], args[j]);
      if (refusal) {
        console.error(refusal);
        return 2;
      }
    }
  }

  const plan = await planMerge(sources);
  console.log(`Merging ${sources.length} sources into ${dest}`);
  console.log(`  unique paths: ${plan.totalUniquePaths}`);
  console.log(`  duplicate copies skipped: ${plan.duplicateCopiesSkipped}`);
  console.log(`  conflicts: ${plan.conflicts.length}`);
  for (const c of plan.conflicts) {
    console.log(`    ${c.relPath}  (differs across: ${c.sources.join(', ')})`);
  }

  const result = await executeMergePlan(plan, dest);
  console.log(`Copied ${result.copied} file(s).`);
  if (result.errors.length > 0) {
    console.error(`Errors:`);
    for (const e of result.errors) console.error(`  ${e}`);
  } else if (plan.conflicts.length > 0) {
    console.log(
      `\n${plan.conflicts.length} conflict(s) were written as separate (CONFLICT-<source>) ` +
        `files -- review and resolve them by hand before treating the merge as final.`
    );
  }
  if (plan.notMerged.length > 0) {
    console.error(`\nNot merged (symlinks and special files): ${plan.notMerged.length}`);
    for (const p of plan.notMerged) console.error(`  ${p}`);
    console.error(`Do not discard a source that holds any of these -- they were not copied.`);
  }
  return result.errors.length > 0 || plan.notMerged.length > 0 ? 1 : 0;
}

export async function runDedupeCommand(args: string[]): Promise<number> {
  const [subcommand, ...rest] = args;
  switch (subcommand) {
    case 'compare':
      return runCompare(rest);
    case 'merge':
      return runMerge(rest);
    default:
      console.error(USAGE);
      return 2;
  }
}

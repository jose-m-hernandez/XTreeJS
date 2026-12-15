// What the command line asks for, worked out before anything touches the
// terminal, so bad input gets a plain message instead of a blank TUI.

import * as fs from 'fs';
import * as path from 'path';

export const HELP_TEXT = `XTreeJS: a keyboard-first, two-pane terminal file manager.

Usage:
  xtree [directory]                       browse, starting in directory (default: here)
  xtree dedupe compare <dirA> <dirB>      is dirA a redundant copy of dirB?
  xtree dedupe merge <dest> <src> <src>...  merge trees, keeping one copy of each file
  xtree --help | --version

Inside the app, press ? for the keys and q to quit.`;

export type CliAction =
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'dedupe'; args: string[] }
  | { kind: 'browse'; startPath: string }
  | { kind: 'error'; message: string };

export function parseCliArgs(args: string[], cwd: string = process.cwd()): CliAction {
  const [first, ...rest] = args;
  if (first === '--help' || first === '-h' || first === 'help') return { kind: 'help' };
  if (first === '--version' || first === '-v' || first === '-V') return { kind: 'version' };
  if (first === 'dedupe') return { kind: 'dedupe', args: rest };
  if (first === undefined) return { kind: 'browse', startPath: cwd };
  if (first.startsWith('-')) {
    return { kind: 'error', message: `xtree: unknown option ${first}\n\n${HELP_TEXT}` };
  }
  if (rest.length > 0) {
    return { kind: 'error', message: `xtree: expected one directory, got ${args.length} arguments\n\n${HELP_TEXT}` };
  }

  const startPath = path.resolve(cwd, first);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(startPath);
  } catch {
    return { kind: 'error', message: `xtree: no such directory: ${first}` };
  }
  if (!stat.isDirectory()) {
    return { kind: 'error', message: `xtree: not a directory: ${first}` };
  }
  return { kind: 'browse', startPath };
}

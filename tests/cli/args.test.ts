import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { parseCliArgs } from '../../src/cli/args.js';

let tmp: string;
beforeAll(() => {
  fs.mkdirSync('/tmp/claude', { recursive: true });
  tmp = fs.mkdtempSync('/tmp/claude/xtree-args-');
  fs.mkdirSync(path.join(tmp, 'docs'));
  fs.writeFileSync(path.join(tmp, 'readme.txt'), '');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('parseCliArgs', () => {
  test('no arguments browses the current directory', () => {
    expect(parseCliArgs([], tmp)).toEqual({ kind: 'browse', startPath: tmp });
  });

  test('a relative directory is resolved from the current directory', () => {
    expect(parseCliArgs(['docs'], tmp)).toEqual({ kind: 'browse', startPath: path.join(tmp, 'docs') });
  });

  // Before: `xtree --help` tried to open a directory named "--help".
  test('--help and --version are answered without the TUI', () => {
    expect(parseCliArgs(['--help'], tmp).kind).toBe('help');
    expect(parseCliArgs(['-h'], tmp).kind).toBe('help');
  });

  test('a folder named help is opened, not read as asking for help', () => {
    fs.mkdirSync(path.join(tmp, 'help'));
    expect(parseCliArgs(['help'], tmp)).toEqual({ kind: 'browse', startPath: path.join(tmp, 'help') });
    expect(parseCliArgs(['--version'], tmp).kind).toBe('version');
  });

  test('a missing directory, a file, or an unknown option is an error with a message', () => {
    const missing = parseCliArgs(['nope'], tmp);
    expect(missing).toEqual({ kind: 'error', message: 'xtree: no such directory: nope' });
    expect(parseCliArgs(['readme.txt'], tmp)).toEqual({ kind: 'error', message: 'xtree: not a directory: readme.txt' });
    const unknown = parseCliArgs(['--frobnicate'], tmp);
    expect(unknown.kind).toBe('error');
  });

  test('dedupe passes the rest of the arguments through', () => {
    expect(parseCliArgs(['dedupe', 'compare', 'a', 'b'], tmp)).toEqual({ kind: 'dedupe', args: ['compare', 'a', 'b'] });
  });
});

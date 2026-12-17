import { afterEach, describe, expect, test } from 'bun:test';
import { createHeadlessScreen, screenText, type HeadlessScreen } from '../helpers/headless-screen.js';
import { createFilePane } from '../../src/tui/file-pane.js';
import type { FileEntry } from '../../src/fs/list.js';

let h: HeadlessScreen | null = null;
afterEach(() => {
  h?.destroy();
  h = null;
});

function entry(name: string, size: number, isDirectory = false): FileEntry {
  return {
    name, path: `/demo/${name}`, isDirectory, isSymlink: false, isExecutable: false,
    size, mtime: new Date(2026, 2, 14),
  };
}

// Before: names were never padded and '<DIR>' was padded with its colour
// markup counted, so the size and date columns wandered with name length.
describe('file pane columns', () => {
  test('size and date columns line up whatever the name length or entry type', () => {
    h = createHeadlessScreen();
    const pane = createFilePane(h.screen);
    pane.refresh(
      [entry('src', 0, true), entry('a.ts', 900), entry('a-much-longer-name.json', 5200), entry('{bold}x.md', 12)],
      new Set(['/demo/a.ts'])
    );
    h.screen.render();
    const rows = screenText(h.screen).filter((r) => r.includes('03/14/26'));
    expect(rows).toHaveLength(4);
    const dateCols = rows.map((r) => r.indexOf('03/14/26'));
    expect(new Set(dateCols).size).toBe(1);
    const sizeEnds = rows.map((r) => r.indexOf('03/14/26') - 2);
    for (const [i, r] of rows.entries()) expect(r[sizeEnds[i] - 1]).not.toBe(' ');
    // the tag-text name is still drawn literally
    expect(rows.some((r) => r.includes('{bold}x.md'))).toBe(true);
  });
});

// One group per way the app could lose a file or call a folder safe to delete
// when it was not. A few cases are guards that also passed before the fixes.

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { buildDemo } from '../../scripts/demo-data';
import { copyAskingFirst, replaceQuestion } from '../../src/app/copy-flow.js';
import { compareManifests, formatComparisonLines, isRedundant, scanTree } from '../../src/fs/dedupe.js';
import { detectTools, setCachedToolsForTesting, type AvailableTools } from '../../src/fs/detect-tools.js';
import { copyFiles, moveFiles } from '../../src/fs/operations.js';
import { showConfirm } from '../../src/tui/prompt.js';
import { createHeadlessScreen, flush, press, screenText } from '../helpers/headless-screen.js';

const HAS_RSYNC = Bun.which('rsync') !== null;
let originalTools: AvailableTools | null = null;
let tmp: string;

function useRsync(rsync: boolean): void {
  setCachedToolsForTesting({ bat: false, trash: false, rsync, duf: false, chafa: false });
}

const at = (rel: string) => path.join(tmp, rel);
const read = (rel: string) => fs.readFile(at(rel), 'utf-8');

async function write(rel: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(at(rel)), { recursive: true });
  await fs.writeFile(at(rel), content);
}

beforeEach(async () => {
  originalTools = { ...(await detectTools()) };
  useRsync(false);
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'xtree-loss-'));
  await fs.mkdir(at('dst'));
});

afterEach(async () => {
  setCachedToolsForTesting(originalTools);
  await fs.rm(tmp, { recursive: true, force: true });
});

const tools = [true, false].filter((rsync) => !rsync || HAS_RSYNC);

describe('names that are one file on a case-insensitive disk', () => {
  for (const rsync of tools) {
    test(`copy refuses them and copies nothing (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await write('a/Image', 'first');
      await write('b/image', 'second');
      const result = await copyFiles([at('a/Image'), at('b/image')], at('dst'));
      expect(result.success).toBe(false);
      expect(result.error).toContain('letter case');
      expect(await fs.readdir(at('dst'))).toEqual([]);
    });
  }

  test('move refuses them and both sources stay', async () => {
    await write('a/Image', 'first');
    await write('b/image', 'second');
    const result = await moveFiles([at('a/Image'), at('b/image')], at('dst'));
    expect(result.success).toBe(false);
    expect(result.error).toContain('letter case');
    expect(await read('a/Image')).toBe('first');
    expect(await read('b/image')).toBe('second');
    expect(await fs.readdir(at('dst'))).toEqual([]);
  });

  test('composed and decomposed accents count as the same name', async () => {
    await write('a/café', 'first');
    await write('b/café', 'second');
    const result = await moveFiles([at('a/café'), at('b/café')], at('dst'));
    expect(result.success).toBe(false);
    expect(await read('a/café')).toBe('first');
    expect(await read('b/café')).toBe('second');
  });
});

describe('a yes covers only what the question named', () => {
  for (const rsync of tools) {
    test(`an item that appears while the question is open is kept (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await write('src/x', 'new x');
      await write('src/y', 'new y');
      await write('dst/x', 'old x');
      const result = await copyAskingFirst([at('src/x'), at('src/y')], at('dst'), async () => {
        await write('dst/y', 'someone else wrote this');
        return true;
      });
      expect(result?.success).toBe(false);
      expect(result?.error).toContain('y');
      expect(result?.error).toContain('Nothing was copied');
      expect(await read('dst/y')).toBe('someone else wrote this');
      expect(await read('dst/x')).toBe('old x');
    });
  }
});

describe('an item that appears after the copy or move has started', () => {
  // Runs `write` for dst/y as soon as the first item is in place.
  function appearsAfterFirst() {
    const rename = fs.rename;
    return spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      if (String(to).endsWith(`${path.sep}x`)) await write('dst/y', 'someone else wrote this');
    });
  }

  for (const [verb, run] of [['copy', copyFiles], ['move', moveFiles]] as const) {
    test(`${verb} does not replace it`, async () => {
      await write('src/x', 'new x');
      await write('src/y', 'new y');
      const spy = appearsAfterFirst();
      try {
        const result = await run([at('src/x'), at('src/y')], at('dst'));
        expect(result.success).toBe(false);
      } finally {
        spy.mockRestore();
      }
      expect(await read('dst/y')).toBe('someone else wrote this');
      expect(await read('src/y')).toBe('new y');
    });
  }
});

describe('replacing a file that has other hard links', () => {
  for (const rsync of tools) {
    test(`leaves the other link alone (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await write('src/data', 'new');
      await write('outside/data', 'unrelated');
      await fs.link(at('outside/data'), at('dst/data'));
      const result = await copyFiles([at('src/data')], at('dst'), { overwrite: true });
      expect(result.success).toBe(true);
      expect(await read('dst/data')).toBe('new');
      expect(await read('outside/data')).toBe('unrelated');
      expect((await fs.readdir(at('dst'))).sort()).toEqual(['data']);
    });
  }

  test('a copy that fails partway keeps the old file and leaves no part file', async () => {
    await write('src/data', 'new');
    await write('dst/data', 'old');
    const spy = spyOn(fs, 'copyFile').mockImplementation(async (_from, to) => {
      await fs.writeFile(to as string, 'ne');
      throw new Error('disk full');
    });
    try {
      const result = await copyFiles([at('src/data')], at('dst'), { overwrite: true });
      expect(result.success).toBe(false);
    } finally {
      spy.mockRestore();
    }
    expect(await read('dst/data')).toBe('old');
    expect(await fs.readdir(at('dst'))).toEqual(['data']);
  });
});

describe('the copy question stays readable', () => {
  async function ask(question: string, columns: number, rows: number): Promise<string> {
    const h = createHeadlessScreen(columns, rows);
    try {
      const answer = showConfirm(h.screen, question);
      await flush();
      // Box borders and padding removed, so wrapped text reads as one line.
      const text = screenText(h.screen)
        .map((row) => row.split('│').at(-2) ?? '')
        .join(' ')
        .replace(/\s+/g, ' ');
      press(h.screen, 'n');
      await answer;
      return text;
    } finally {
      h.destroy();
    }
  }

  for (const [columns, rows] of [[120, 40], [80, 24]]) {
    test(`one folder: whole question and the keys (${columns}x${rows})`, async () => {
      await fs.mkdir(at('dst/photos'));
      const text = await ask(await replaceQuestion([at('dst/photos')], at('dst')), columns, rows);
      expect(text).toContain('keeping their other files?');
      expect(text).toContain('y = Yes');
      expect(text).toContain('n/Esc = No');
    });

    test(`many long names: the keys and a count of the rest (${columns}x${rows})`, async () => {
      const conflicts = Array.from({ length: 30 }, (_, i) => at(`dst/${'long-name-'.repeat(12)}${i}.txt`));
      const question = await replaceQuestion(conflicts, at('dst'));
      const text = await ask(question, columns, rows);
      const shown = question.match(/\.txt/g)?.length ?? 0;
      expect(text).toContain(`and ${30 - shown} more not shown`);
      expect(text).toContain('Replace them?');
      expect(text).toContain('y = Yes');
      expect(text).toContain('n/Esc = No');
    });
  }

  test('text too tall for the screen still shows the keys', async () => {
    const text = await ask('word '.repeat(600), 80, 24);
    expect(text).toContain('y = Yes');
    expect(text).toContain('n/Esc = No');
  });
});

describe('a folder with entries the comparison does not read', () => {
  test('is not called safe to discard', async () => {
    await fs.mkdir(at('a/sub'), { recursive: true });
    await fs.symlink(at('nowhere'), at('a/sub/link'));
    const cmp = compareManifests(await scanTree(at('a')), await scanTree(at('dst')));
    const report = formatComparisonLines('A', 'B', cmp).join('\n');
    expect(isRedundant(cmp)).toBe(false);
    expect(report).not.toContain('safe to discard');
    expect(report).toContain('sub/link');
    expect(report).toContain('do not discard');
  });

  test('a symlink only in the second folder does not block the first', async () => {
    await write('a/f', 'same');
    await write('dst/f', 'same');
    await fs.symlink(at('nowhere'), at('dst/link'));
    const cmp = compareManifests(await scanTree(at('a')), await scanTree(at('dst')));
    expect(isRedundant(cmp)).toBe(true);
  });
});

describe('rebuilding the demo tree', () => {
  test('refuses, and keeps them, when files were added', async () => {
    const { game } = buildDemo(at('demo'));
    await write('demo/extra', 'mine');
    await fs.writeFile(path.join(game, 'notes.md'), 'also mine');
    await fs.mkdir(at('demo/my-folder'));
    expect(() => buildDemo(at('demo'))).toThrow(/extra/);
    expect(await read('demo/extra')).toBe('mine');
    expect(await fs.readFile(path.join(game, 'notes.md'), 'utf-8')).toBe('also mine');
    expect((await fs.stat(at('demo/my-folder'))).isDirectory()).toBe(true);
  });

  test('still rebuilds an untouched demo, Finder files aside', async () => {
    const { game } = buildDemo(at('demo'));
    await write('demo/projects/.DS_Store', 'finder');
    await fs.rm(path.join(game, 'LICENSE'));
    buildDemo(at('demo'));
    expect((await fs.stat(path.join(game, 'LICENSE'))).isFile()).toBe(true);
  });
});

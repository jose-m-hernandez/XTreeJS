// One group per way the app could lose a file or call a folder safe to delete
// when it was not. A few cases are guards that also passed before the fixes.

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { buildDemo } from '../../scripts/demo-data';
import { createApp } from '../../src/app/app.js';
import { createCommands } from '../../src/app/commands.js';
import { copyAskingFirst, replaceQuestion } from '../../src/app/copy-flow.js';
import { runDedupeCommand } from '../../src/cli/dedupe-cli.js';
import { compareManifests, formatComparisonLines, isRedundant, scanTree } from '../../src/fs/dedupe.js';
import * as detectModule from '../../src/fs/detect-tools.js';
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
    const link = fs.link;
    const appear = async (to: unknown) => {
      if (String(to).endsWith(`${path.sep}x`)) await write('dst/y', 'someone else wrote this');
    };
    const spies = [
      spyOn(fs, 'rename').mockImplementation(async (from, to) => { await rename(from, to); await appear(to); }),
      spyOn(fs, 'link').mockImplementation(async (from, to) => { await link(from, to); await appear(to); }),
    ];
    return { mockRestore: () => spies.forEach((spy) => spy.mockRestore()) };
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

describe('a file replaced after the copy wrote it', () => {
  // Removes `dest` and writes something else there, as soon as the copy has
  // put its own file in place.
  function replacedOnceWritten(dest: string) {
    const rename = fs.rename;
    const link = fs.link;
    let replaced = false;
    const replace = async (to: unknown) => {
      if (String(to) !== dest) return;
      await fs.unlink(dest);
      await fs.writeFile(dest, 'someone else wrote this');
      replaced = true;
    };
    const spies = [
      spyOn(fs, 'rename').mockImplementation(async (from, to) => { await rename(from, to); await replace(to); }),
      spyOn(fs, 'link').mockImplementation(async (from, to) => { await link(from, to); await replace(to); }),
    ];
    return { happened: () => replaced, mockRestore: () => spies.forEach((spy) => spy.mockRestore()) };
  }

  for (const [kind, overwrite] of [['a new file', false], ['an approved overwrite', true]] as const) {
    test(`copy reports it: ${kind}`, async () => {
      useRsync(false);
      await write('src/x', 'new x');
      if (overwrite) await write('dst/x', 'old x');
      const spy = replacedOnceWritten(at('dst/x'));
      let result;
      try {
        result = await copyFiles([at('src/x')], at('dst'), { overwrite });
      } finally {
        spy.mockRestore();
      }
      expect(spy.happened()).toBe(true);
      expect(result.success).toBe(false);
      expect(result.error).toContain(at('dst/x'));
      expect(await read('dst/x')).toBe('someone else wrote this');
      expect(await read('src/x')).toBe('new x');
    });
  }

  test('copy still succeeds for files, a folder and an approved overwrite left alone', async () => {
    useRsync(false);
    await write('src/x', 'new x');
    await write('src/empty', '');
    await write('src/folder/deep/z', 'new z');
    const sources = [at('src/x'), at('src/empty'), at('src/folder')];
    expect(await copyFiles(sources, at('dst'))).toEqual({ success: true });
    expect(await copyFiles(sources, at('dst'), { overwrite: true })).toEqual({ success: true });
    expect(await read('dst/x')).toBe('new x');
    expect(await read('dst/folder/deep/z')).toBe('new z');
  });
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

/** `xtree dedupe ...`: its exit status and everything it printed. */
async function dedupe(...args: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const collect = (...parts: unknown[]) => void lines.push(parts.join(' '));
  const log = spyOn(console, 'log').mockImplementation(collect);
  const error = spyOn(console, 'error').mockImplementation(collect);
  try {
    const code = await runDedupeCommand(args);
    return { code, out: lines.join('\n') };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

// Each entry: what the two folders are, and the arguments that name them.
const OVERLAPS: Array<[string, () => Promise<[string, string]>]> = [
  ['the same folder twice', async () => [at('x'), at('x')]],
  ['a folder and a symlink to it', async () => {
    await fs.symlink(at('x'), at('link'));
    return [at('x'), at('link')];
  }],
  ['a symlink to a folder and the folder', async () => {
    await fs.symlink(at('x'), at('link'));
    return [at('link'), at('x')];
  }],
  ['a folder and one inside it', async () => [at('x'), at('x/sub')]],
  ['a folder and the one holding it', async () => [at('x/sub'), at('x')]],
  ['a folder and one reached through a symlink into it', async () => {
    await fs.symlink(at('x/sub'), at('link'));
    return [at('x'), at('link')];
  }],
];

describe('dedupe given folders that are not separate', () => {
  beforeEach(async () => {
    await write('x/sub/f', 'the only copy');
  });

  for (const [what, args] of OVERLAPS) {
    test(`compare refuses ${what}`, async () => {
      const { code, out } = await dedupe('compare', ...(await args()));
      expect(code).not.toBe(0);
      expect(out).toContain('Refusing');
      expect(out).not.toContain('safe to discard');
    });
  }

  test('compare refuses one folder spelled in another letter case', async () => {
    // Only meaningful where the disk treats the two spellings as one folder.
    if (!(await fs.stat(at('X')).catch(() => null))) return;
    const { code, out } = await dedupe('compare', at('x'), at('X'));
    expect(code).not.toBe(0);
    expect(out).toContain('Refusing');
    expect(out).not.toContain('safe to discard');
  });

  test('compare still accepts two separate folders, one a name prefix of the other', async () => {
    await write('x2/sub/f', 'the only copy');
    const { code, out } = await dedupe('compare', at('x'), at('x2'));
    expect(code).toBe(0);
    expect(out).toContain('safe to discard');
  });

  const merges: Array<[string, () => Promise<string[]>]> = [
    ['the destination inside a source', async () => [at('x/out'), at('x'), at('other')]],
    ['a source inside the destination', async () => [at('x'), at('x/sub'), at('other')]],
    ['the destination that is a source', async () => [at('x'), at('x'), at('other')]],
    ['the same source twice', async () => [at('merged'), at('x'), at('x')]],
    ['one source inside another', async () => [at('merged'), at('x'), at('x/sub')]],
    ['a source given again as a symlink', async () => {
      await fs.symlink(at('x'), at('link'));
      return [at('merged'), at('x'), at('link')];
    }],
    ['a new destination under a symlink into a source', async () => {
      await fs.symlink(at('x'), at('link'));
      return [at('link/new/out'), at('x'), at('other')];
    }],
  ];

  for (const [what, args] of merges) {
    test(`merge refuses ${what} and writes nothing`, async () => {
      await write('other/g', 'other');
      const argv = await args();
      const before = (await fs.readdir(tmp, { recursive: true })).sort();
      const { code, out } = await dedupe('merge', ...argv);
      expect(code).not.toBe(0);
      expect(out).toContain('Refusing');
      expect((await fs.readdir(tmp, { recursive: true })).sort()).toEqual(before);
    });
  }

  test('Ctrl+D in the app refuses a folder against the one holding it', async () => {
    await fs.mkdir(at('x/empty'));
    const h = createHeadlessScreen();
    try {
      const app = await createApp(h.screen, at('x'), { treeRoot: at('x') });
      const panel = app.activePanel();
      await panel.loadDirectory(at('x'));
      panel.state.selectedIndex = panel.state.entries.findIndex((e) => e.name === 'empty');
      const running = (createCommands(app).onDedupeCompare as () => Promise<void>)();
      await flush();
      expect(screenText(h.screen).join('\n')).toContain('Compare "empty" against');
      press(h.screen, 'enter'); // the offered path is the folder that holds it
      await flush(150);
      const text = screenText(h.screen).join('\n');
      press(h.screen, 'q');
      await running;
      expect(text).toContain('Refusing');
      expect(text).not.toContain('safe to discard');
    } finally {
      h.destroy();
    }
  });
});

describe('a merge source with entries that are not copied', () => {
  test('lists each symlink and special file and exits non-zero', async () => {
    await write('a/f', 'one');
    await write('b/g', 'two');
    await fs.mkdir(at('a/sub'));
    await fs.symlink(at('nowhere'), at('a/sub/link'));
    expect(Bun.spawnSync(['mkfifo', at('b/pipe')]).exitCode).toBe(0);
    const { code, out } = await dedupe('merge', at('merged'), at('a'), at('b'));
    expect(code).not.toBe(0);
    expect(out).toContain('Not merged');
    expect(out).toContain(at('a/sub/link'));
    expect(out).toContain(at('b/pipe'));
    expect(await read('merged/f')).toBe('one');
    expect(await read('merged/g')).toBe('two');
  });

  test('a merge that copies everything still exits 0', async () => {
    await write('a/f', 'one');
    await write('b/g', 'two');
    const { code, out } = await dedupe('merge', at('merged'), at('a'), at('b'));
    expect(code).toBe(0);
    expect(out).not.toContain('Not merged');
  });
});

describe('a junk name on something that is not a regular file', () => {
  async function fixture(): Promise<void> {
    await write('a/f', 'same');
    await write('b/f', 'same');
    await write('a/._work/document', 'only here');
    await fs.symlink(at('nowhere'), at('a/._link'));
  }

  test('compare does not call the folder safe to discard', async () => {
    await fixture();
    const { code, out } = await dedupe('compare', at('a'), at('b'));
    expect(code).not.toBe(0);
    expect(out).not.toContain('safe to discard');
    expect(out).toContain(path.join('._work', 'document'));
    expect(out).toContain('._link');
  });

  test('merge copies the directory, lists the link and exits non-zero', async () => {
    await fixture();
    const { code, out } = await dedupe('merge', at('merged'), at('a'), at('b'));
    expect(code).not.toBe(0);
    expect(out).toContain('Not merged');
    expect(out).toContain(at('a/._link'));
    expect(await read('merged/._work/document')).toBe('only here');
  });
});

describe('a symlink inside the merge destination', () => {
  for (const [where, target] of [['a source', 'b/held'], ['another folder', 'elsewhere']] as const) {
    test(`pointing into ${where} is not written through`, async () => {
      await write('a/sub/deep/new', 'from a');
      await write('b/held/old', 'from b');
      await fs.mkdir(at(target), { recursive: true });
      const before = await fs.readdir(at(target));
      await fs.mkdir(at('merged'));
      await fs.symlink(at(target), at('merged/sub'));
      const { code, out } = await dedupe('merge', at('merged'), at('a'), at('b'));
      expect(code).not.toBe(0);
      expect(out).toContain(at('merged/sub'));
      expect(out).toContain('symlink');
      expect(await fs.readdir(at(target))).toEqual(before);
    });
  }

  test('standing where a file would go is kept, and its target is not created', async () => {
    await write('a/f', 'from a');
    await write('b/g', 'from b');
    await fs.mkdir(at('merged'));
    await fs.symlink(at('b/planted'), at('merged/f'));
    const { code } = await dedupe('merge', at('merged'), at('a'), at('b'));
    expect(code).not.toBe(0);
    expect(await fs.readdir(at('b'))).toEqual(['g']);
  });
});

describe('directories in a merge', () => {
  test('empty ones are copied', async () => {
    await write('a/f', 'one');
    await fs.mkdir(at('a/empty'));
    await fs.mkdir(at('a/deep/er'), { recursive: true });
    await write('b/only-junk/.DS_Store', 'finder');
    const { code } = await dedupe('merge', at('merged'), at('a'), at('b'));
    expect(code).toBe(0);
    for (const dir of ['empty', 'deep/er', 'only-junk']) {
      expect((await fs.lstat(at(`merged/${dir}`))).isDirectory()).toBe(true);
    }
  });

  test('one that cannot be made is listed and the exit is non-zero', async () => {
    await write('a/name', 'a file');
    await fs.mkdir(at('b/name'), { recursive: true });
    const { code, out } = await dedupe('merge', at('merged'), at('a'), at('b'));
    expect(code).not.toBe(0);
    expect(out).toContain('name');
    expect(await read('merged/name')).toBe('a file');
  });

  test('an empty one is not made through a destination symlink', async () => {
    await fs.mkdir(at('a/sub/empty'), { recursive: true });
    await write('b/held/old', 'from b');
    await fs.mkdir(at('merged'));
    await fs.symlink(at('b/held'), at('merged/sub'));
    const { code, out } = await dedupe('merge', at('merged'), at('a'), at('b'));
    expect(code).not.toBe(0);
    expect(out).toContain('symlink');
    expect(await fs.readdir(at('b/held'))).toEqual(['old']);
  });
});

describe('a file that appears inside a confirmed folder', () => {
  async function fixture(): Promise<void> {
    await write('src/box/sub/item', 'new item');
    await write('src/box/other', 'new other');
    await write('dst/box/other', 'old other');
  }

  for (const rsync of tools) {
    test(`while the question is open is kept (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await fixture();
      const result = await copyAskingFirst([at('src/box')], at('dst'), async () => {
        await write('dst/box/sub/item', 'someone else wrote this');
        return true;
      });
      expect(result?.success).toBe(false);
      expect(result?.error).toContain('item');
      expect(result?.error).toContain('Nothing was copied');
      expect(await read('dst/box/sub/item')).toBe('someone else wrote this');
      expect(await read('dst/box/other')).toBe('old other');
    });

    test(`after the copy has started is kept (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await write('src/first', 'new first');
      await fixture();
      // The copy has started once it makes the destination folder. From then
      // on, the first look at dst/box/sub/item, before the copy writes that
      // file, is when someone else writes it. This does not depend on how many
      // times the copy looks at anything, or on the order readdir returns.
      const lstat = fs.lstat;
      const mkdir = fs.mkdir;
      let copying = false;
      let wrote = false;
      const spyMkdir = spyOn(fs, 'mkdir').mockImplementation((async (p: any, o: any) => {
        if (String(p) === at('dst')) copying = true;
        return mkdir(p, o);
      }) as typeof fs.mkdir);
      const spy = spyOn(fs, 'lstat').mockImplementation((async (p: any, o: any) => {
        if (copying && !wrote && String(p) === at('dst/box/sub/item')) {
          wrote = true;
          await write('dst/box/sub/item', 'someone else wrote this');
        }
        return lstat(p, o);
      }) as typeof fs.lstat);
      try {
        const result = await copyAskingFirst([at('src/first'), at('src/box')], at('dst'), async () => true);
        expect(result?.success).toBe(false);
        expect(result?.error).toContain('item');
        expect(wrote).toBe(true);
      } finally {
        spy.mockRestore();
        spyMkdir.mockRestore();
      }
      expect(await read('dst/first')).toBe('new first');
      expect(await read('dst/box/sub/item')).toBe('someone else wrote this');
    });

    test(`files that were there when asked are still replaced (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await fixture();
      await write('dst/box/sub/item', 'old item');
      await write('dst/box/keep', 'untouched');
      const when = new Date('2010-01-01T00:00:00Z');
      await fs.utimes(at('src/box/other'), when, when);
      const result = await copyAskingFirst([at('src/box')], at('dst'), async () => true);
      expect(result?.success).toBe(true);
      expect(await read('dst/box/sub/item')).toBe('new item');
      expect(await read('dst/box/other')).toBe('new other');
      expect(await read('dst/box/keep')).toBe('untouched');
      expect((await fs.stat(at('dst/box/other'))).mtime.getTime()).toBe(when.getTime());
    });

    test(`merging adds a read-only subfolder with its files (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await fixture();
      await fs.chmod(at('src/box/sub'), 0o555);
      try {
        const result = await copyAskingFirst([at('src/box')], at('dst'), async () => true);
        expect(result?.success).toBe(true);
        expect(await read('dst/box/sub/item')).toBe('new item');
        expect((await fs.stat(at('dst/box/sub'))).mode & 0o777).toBe(0o555);
      } finally {
        await fs.chmod(at('src/box/sub'), 0o755);
        await fs.chmod(at('dst/box/sub'), 0o755).catch(() => {});
      }
    });
  }
});

describe('a name taken between the last look and the write', () => {
  for (const rsync of tools) {
    test(`is kept (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await write('src/box/item', 'new item');
      await fs.mkdir(at('dst/box'));
      const link = fs.link;
      const spy = spyOn(fs, 'link').mockImplementation(async (from, to) => {
        await write('dst/box/item', 'someone else wrote this');
        return link(from, to);
      });
      try {
        const result = await copyAskingFirst([at('src/box')], at('dst'), async () => true);
        expect(result?.success).toBe(false);
        expect(result?.error).toContain('item');
      } finally {
        spy.mockRestore();
      }
      expect(await read('dst/box/item')).toBe('someone else wrote this');
      expect(await fs.readdir(at('dst/box'))).toEqual(['item']);
    });
  }

  for (const taken of [false, true]) {
    test(`on a disk without hard links the file is still ${taken ? 'kept' : 'copied'}`, async () => {
      await write('src/box/item', 'new item');
      await fs.mkdir(at('dst/box'));
      const spy = spyOn(fs, 'link').mockImplementation(async () => {
        if (taken) await write('dst/box/item', 'someone else wrote this');
        throw Object.assign(new Error('no hard links here'), { code: 'ENOTSUP' });
      });
      try {
        const result = await copyAskingFirst([at('src/box')], at('dst'), async () => true);
        expect(result?.success).toBe(!taken);
      } finally {
        spy.mockRestore();
      }
      expect(await read('dst/box/item')).toBe(taken ? 'someone else wrote this' : 'new item');
      expect(await fs.readdir(at('dst/box'))).toEqual(['item']);
    });
  }
});

describe('merging a folder that holds a special file', () => {
  for (const rsync of tools) {
    test(`is refused, not skipped or hung on (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await fs.mkdir(at('src/box'), { recursive: true });
      await fs.mkdir(at('dst/box'));
      expect(Bun.spawnSync(['mkfifo', at('src/box/pipe')]).exitCode).toBe(0);
      const result = await copyAskingFirst([at('src/box')], at('dst'), async () => true);
      expect(result?.success).toBe(false);
      expect(result?.error).toContain('pipe is not a file, folder or link');
    });
  }
});

describe('a move across disks removes nothing until the destination matches', () => {
  const quoted = (rel: string) => `'${at(rel)}'`;

  /** rename() reports another disk for these sources, as a second disk would. */
  function onAnotherDisk(sources: string[]) {
    const rename = fs.rename;
    return spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (sources.includes(String(from))) throw Object.assign(new Error('another disk'), { code: 'EXDEV' });
      return rename(from, to);
    });
  }

  /** Puts a script in rsync's place: the real rsync, then these shell commands. */
  async function afterRsync(commands: string) {
    await write('bin/rsync', `#!/bin/sh\n'${Bun.which('rsync')}' "$@" || exit $?\n${commands}\n`);
    await fs.chmod(at('bin/rsync'), 0o755);
    return spyOn(detectModule, 'toolCommand').mockImplementation(() => at('bin/rsync'));
  }

  /**
   * Replaces the file at `rel` as soon as it has been copied, before anything
   * looks at it: after rsync returns, or, on a disk without hard links, right
   * after the built-in copy's second copy.
   */
  async function replacedOnceCopied(rsync: boolean, rel: string, content: string) {
    if (rsync) {
      const spy = await afterRsync(
        `if [ -f ${quoted(rel)} ] && [ ! -e ${quoted('replaced')} ]; then\n` +
          `  rm ${quoted(rel)} && printf '%s' '${content}' > ${quoted(rel)} && : > ${quoted('replaced')}\nfi`
      );
      return () => spy.mockRestore();
    }
    const copyFile = fs.copyFile;
    const spies = [
      spyOn(fs, 'link').mockImplementation(async () => {
        throw Object.assign(new Error('no hard links here'), { code: 'ENOTSUP' });
      }),
      spyOn(fs, 'copyFile').mockImplementation(async (from, to, mode) => {
        await copyFile(from, to, mode);
        if (String(to) !== at(rel)) return;
        await fs.unlink(at(rel));
        await write(rel, content);
        await write('replaced', '');
      }),
    ];
    return () => spies.forEach((spy) => spy.mockRestore());
  }

  /** The destination folder becomes a link back to the source folder. */
  async function linkBackToSource() {
    await fs.rm(at('dst'), { recursive: true });
    await fs.symlink(at('src'), at('dst'));
    await write('replaced', '');
  }

  for (const rsync of tools) {
    for (const [what, names, changed] of [
      ['the only source', ['x'], 'x'],
      ['the second of two sources', ['x', 'y'], 'y'],
    ] as const) {
      test(`keeps every source when ${what} is replaced (rsync: ${rsync})`, async () => {
        useRsync(rsync);
        for (const name of names) await write(`src/${name}`, `new ${name}`);
        const sources = names.map((name) => at(`src/${name}`));
        const disk = onAnotherDisk(sources);
        // Other content of the same length.
        const restore = await replacedOnceCopied(rsync, `dst/${changed}`, `not ${changed}`);
        let result;
        try {
          result = await moveFiles(sources, at('dst'));
        } finally {
          restore();
          disk.mockRestore();
        }
        expect(await read(`dst/${changed}`)).toBe(`not ${changed}`);
        expect(await fs.readdir(at('src'))).toEqual([...names]);
        for (const name of names) expect(await read(`src/${name}`)).toBe(`new ${name}`);
        expect((await fs.stat(at('replaced'))).isFile()).toBe(true);
        expect(result.success).toBe(false);
        expect(result.error).toContain(at(`dst/${changed}`));
        expect(result.error).toContain('nothing was removed');
      });
    }

    test(`never takes a source for its own copy (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await write('src/x', 'new x');
      const disk = onAnotherDisk([at('src/x')]);
      // Once the copy is done, the destination folder becomes a link back to
      // the source folder: after rsync returns, or after the built-in copy has
      // looked once more at what it wrote.
      let spy;
      if (rsync) {
        spy = await afterRsync(
          `rm -r ${quoted('dst')} && ln -s ${quoted('src')} ${quoted('dst')} && : > ${quoted('replaced')}`
        );
      } else {
        const lstat = fs.lstat;
        let swapped = false;
        spy = spyOn(fs, 'lstat').mockImplementation((async (p: any, o: any) => {
          const stat = await lstat(p, o);
          if (!swapped && String(p) === at('dst/x')) {
            swapped = true;
            await fs.rm(at('dst'), { recursive: true });
            await fs.symlink(at('src'), at('dst'));
            await write('replaced', '');
          }
          return stat;
        }) as typeof fs.lstat);
      }
      let result;
      try {
        result = await moveFiles([at('src/x')], at('dst'));
      } finally {
        spy.mockRestore();
        disk.mockRestore();
      }
      expect(await fs.readdir(at('src'))).toEqual(['x']);
      expect(await read('src/x')).toBe('new x');
      expect(await fs.readlink(at('dst'))).toBe(at('src'));
      expect((await fs.stat(at('replaced'))).isFile()).toBe(true);
      expect(result.success).toBe(false);
      expect(result.error).toContain(at('dst/x'));
      expect(result.error).toContain('nothing was removed');
    });

    test(`never compares a source with itself (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await write('src/x', 'new x');
      const disk = onAnotherDisk([at('src/x')]);
      // The destination folder becomes a link back to the source folder after
      // both paths have been looked at, just before the destination is opened.
      const open = fs.open;
      let swapped = false;
      const spy = spyOn(fs, 'open').mockImplementation((async (p: any, flags?: any, mode?: any) => {
        if (!swapped && String(p) === at('dst/x')) {
          swapped = true;
          await fs.rm(at('dst'), { recursive: true });
          await fs.symlink(at('src'), at('dst'));
          await write('replaced', '');
        }
        return open(p, flags, mode);
      }) as typeof fs.open);
      let result;
      try {
        result = await moveFiles([at('src/x')], at('dst'));
      } finally {
        spy.mockRestore();
        disk.mockRestore();
      }
      expect((await fs.stat(at('replaced'))).isFile()).toBe(true);
      expect(await fs.readlink(at('dst'))).toBe(at('src'));
      expect(await fs.readdir(at('src'))).toEqual(['x']);
      expect(await read('src/x')).toBe('new x');
      expect(result.success).toBe(false);
      expect(result.error).toContain(at('dst/x'));
      expect(result.error).toContain('nothing was removed');
    });

    test(`sees the destination folder swapped before a link is read (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await fs.mkdir(at('src'));
      await fs.symlink(at('nowhere'), at('src/x'));
      const disk = onAnotherDisk([at('src/x')]);
      const readlink = fs.readlink;
      let swapped = false;
      const spy = spyOn(fs, 'readlink').mockImplementation((async (p: any, o?: any) => {
        if (!swapped && String(p) === at('dst/x')) {
          swapped = true;
          await linkBackToSource();
        }
        return readlink(p, o);
      }) as typeof fs.readlink);
      let result;
      try {
        result = await moveFiles([at('src/x')], at('dst'));
      } finally {
        spy.mockRestore();
        disk.mockRestore();
      }
      expect((await fs.stat(at('replaced'))).isFile()).toBe(true);
      expect(await fs.readlink(at('dst'))).toBe(at('src'));
      expect(await fs.readdir(at('src'))).toEqual(['x']);
      expect(await fs.readlink(at('src/x'))).toBe(at('nowhere'));
      expect(result.success).toBe(false);
      expect(result.error).toContain(at('dst/x'));
      expect(result.error).toContain('nothing was removed');
    });

    test(`sees the destination folder swapped before an empty folder is read (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await fs.mkdir(at('src/x'), { recursive: true });
      const disk = onAnotherDisk([at('src/x')]);
      // The built-in copy reads the source folder too, so the swap waits until
      // the destination entry has been looked at.
      const lstat = fs.lstat;
      const readdir = fs.readdir;
      let looked = false;
      let swapped = false;
      const spies = [
        spyOn(fs, 'lstat').mockImplementation((async (p: any, o: any) => {
          const stat = await lstat(p, o);
          if (String(p) === at('dst/x')) looked = true;
          return stat;
        }) as typeof fs.lstat),
        spyOn(fs, 'readdir').mockImplementation((async (p: any, o?: any) => {
          if (looked && !swapped && String(p) === at('src/x')) {
            swapped = true;
            await linkBackToSource();
          }
          return readdir(p, o);
        }) as typeof fs.readdir),
      ];
      let result;
      try {
        result = await moveFiles([at('src/x')], at('dst'));
      } finally {
        spies.forEach((spy) => spy.mockRestore());
        disk.mockRestore();
      }
      expect((await fs.stat(at('replaced'))).isFile()).toBe(true);
      expect(await fs.readlink(at('dst'))).toBe(at('src'));
      expect(await fs.readdir(at('src'))).toEqual(['x']);
      expect((await fs.lstat(at('src/x'))).isDirectory()).toBe(true);
      expect(result.success).toBe(false);
      expect(result.error).toContain(at('dst/x'));
      expect(result.error).toContain('nothing was removed');
    });

    test(`an ordinary move still removes the sources (rsync: ${rsync})`, async () => {
      useRsync(rsync);
      await write('src/x', 'new x');
      await write('src/empty', '');
      await write('src/folder/deep/z', 'new z');
      await fs.symlink('deep/z', at('src/folder/inner-link'));
      await fs.symlink(at('nowhere'), at('src/link'));
      const sources = ['x', 'empty', 'folder', 'link'].map((name) => at(`src/${name}`));
      const disk = onAnotherDisk(sources);
      try {
        expect(await moveFiles(sources, at('dst'))).toEqual({ success: true });
        expect(disk).toHaveBeenCalled();
      } finally {
        disk.mockRestore();
      }
      expect(await fs.readdir(at('src'))).toEqual([]);
      expect(await read('dst/x')).toBe('new x');
      expect(await read('dst/empty')).toBe('');
      expect(await read('dst/folder/deep/z')).toBe('new z');
      expect(await fs.readlink(at('dst/folder/inner-link'))).toBe('deep/z');
      expect(await fs.readlink(at('dst/link'))).toBe(at('nowhere'));
    });
  }

  // What rsync could leave behind, and the destination path the error must name
  // (null: the destination still holds everything, so the move goes ahead).
  // `big` is longer than one read.
  const BIG = 3 * 1024 * 1024;
  const after: Array<[string, () => string, string | null]> = [
    ['nothing changed, one entry extra', () => `: > ${quoted('dst/tree/extra')}`, null],
    ['the last byte of a long file', () =>
      `printf b | dd of=${quoted('dst/tree/big')} bs=1 seek=${BIG - 1} conv=notrunc 2>/dev/null`, 'big'],
    ['a longer file', () => `printf more >> ${quoted('dst/tree/file')}`, 'file'],
    ['a missing empty folder', () => `rmdir ${quoted('dst/tree/hollow')}`, 'hollow'],
    ['a link pointing elsewhere', () => `rm ${quoted('dst/tree/link')} && ln -s other ${quoted('dst/tree/link')}`, 'link'],
    ['a link turned into a file', () => `rm ${quoted('dst/tree/link')} && : > ${quoted('dst/tree/link')}`, 'link'],
    ['a folder turned into a link to a copy of it', () =>
      `mv ${quoted('dst/tree/sub')} ${quoted('moved')} && ln -s ${quoted('moved')} ${quoted('dst/tree/sub')}`, 'sub'],
    ['a file turned into a link to a copy of it', () =>
      `mv ${quoted('dst/tree/file')} ${quoted('moved')} && ln -s ${quoted('moved')} ${quoted('dst/tree/file')}`, 'file'],
    ['a fifo turned into a file', () => `rm ${quoted('dst/tree/pipe')} && : > ${quoted('dst/tree/pipe')}`, 'pipe'],
    ['a file that cannot be read', () => `chmod 000 ${quoted('dst/tree/file')}`, 'file'],
  ];

  for (const [what, commands, named] of after) {
    test.skipIf(!HAS_RSYNC)(`after rsync, ${what}`, async () => {
      useRsync(true);
      await write('src/tree/big', 'a'.repeat(BIG));
      await write('src/tree/file', 'content');
      await write('src/tree/sub/inside', 'inside');
      await fs.mkdir(at('src/tree/hollow'));
      await fs.symlink('file', at('src/tree/link'));
      expect(Bun.spawnSync(['mkfifo', at('src/tree/pipe')]).exitCode).toBe(0);
      const disk = onAnotherDisk([at('src/tree')]);
      const rsync = await afterRsync(`{ ${commands()}; } && : > ${quoted('replaced')}`);
      let result;
      try {
        result = await moveFiles([at('src/tree')], at('dst'));
      } finally {
        rsync.mockRestore();
        disk.mockRestore();
      }
      expect((await fs.stat(at('replaced'))).isFile()).toBe(true);
      expect(await fs.readdir(at('src'))).toEqual(named === null ? [] : ['tree']);
      expect(result.success).toBe(named === null);
      if (named !== null) expect(result.error).toContain(at(`dst/tree/${named}`));
    });
  }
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

  for (const kind of ['directory', 'symlink'] as const) {
    test(`refuses a ${kind} named .DS_Store and keeps it`, async () => {
      buildDemo(at('demo'));
      if (kind === 'directory') await write('demo/.DS_Store/extra', 'mine');
      else await fs.symlink(at('nowhere'), at('demo/.DS_Store'));
      expect(() => buildDemo(at('demo'))).toThrow(/\.DS_Store/);
      expect((await fs.lstat(at('demo/.DS_Store'))).isFile()).toBe(false);
    });
  }

  test('still rebuilds an untouched demo, Finder files aside', async () => {
    const { game } = buildDemo(at('demo'));
    await write('demo/projects/.DS_Store', 'finder');
    await fs.rm(path.join(game, 'LICENSE'));
    buildDemo(at('demo'));
    expect((await fs.stat(path.join(game, 'LICENSE'))).isFile()).toBe(true);
  });
});

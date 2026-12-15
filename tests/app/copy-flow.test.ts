// The copy command asks before replacing anything at the destination; these
// cover the ask, a "no" (nothing copied), a "yes" (retried with overwrite),
// and that the question says folders are merged rather than replaced.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs/promises';
import * as path from 'path';
import { copyAskingFirst } from '../../src/app/copy-flow.js';
import { detectTools, setCachedToolsForTesting, type AvailableTools } from '../../src/fs/detect-tools.js';

const TEST_DIR = '/tmp/claude/xtreejs-copy-flow-test';
const SRC = path.join(TEST_DIR, 'src');
const DST = path.join(TEST_DIR, 'dst');
let originalTools: AvailableTools | null = null;

beforeEach(async () => {
  originalTools = { ...(await detectTools()) };
  setCachedToolsForTesting({ bat: false, trash: false, rsync: false, duf: false, chafa: false });
  await fs.rm(TEST_DIR, { recursive: true, force: true });
  await fs.mkdir(path.join(SRC, 'photos'), { recursive: true });
  await fs.mkdir(DST, { recursive: true });
  await fs.writeFile(path.join(SRC, 'notes.txt'), 'new notes');
  await fs.writeFile(path.join(SRC, 'photos', 'beach.jpg'), 'new beach');
});

afterEach(async () => {
  setCachedToolsForTesting(originalTools);
  await fs.rm(TEST_DIR, { recursive: true, force: true });
});

function recordingAsk(answer: boolean) {
  const questions: string[] = [];
  const ask = async (q: string) => {
    questions.push(q);
    return answer;
  };
  return { questions, ask };
}

describe('copyAskingFirst', () => {
  test('copies without asking when nothing is in the way', async () => {
    const { questions, ask } = recordingAsk(false);
    const result = await copyAskingFirst([path.join(SRC, 'notes.txt')], DST, ask);
    expect(result?.success).toBe(true);
    expect(questions).toEqual([]);
    await expect(fs.readFile(path.join(DST, 'notes.txt'), 'utf-8')).resolves.toBe('new notes');
  });

  test('asks before replacing, and a no copies nothing', async () => {
    await fs.writeFile(path.join(DST, 'notes.txt'), 'old notes');
    const { questions, ask } = recordingAsk(false);
    const result = await copyAskingFirst(
      [path.join(SRC, 'notes.txt'), path.join(SRC, 'photos')],
      DST,
      ask
    );
    expect(result).toBeNull();
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('notes.txt');
    expect(questions[0]).toEndWith('Replace them?');
    await expect(fs.readFile(path.join(DST, 'notes.txt'), 'utf-8')).resolves.toBe('old notes');
    expect(await fs.readdir(DST)).toEqual(['notes.txt']);
  });

  test('a yes replaces the file and copies the rest', async () => {
    await fs.writeFile(path.join(DST, 'notes.txt'), 'old notes');
    const { questions, ask } = recordingAsk(true);
    const result = await copyAskingFirst(
      [path.join(SRC, 'notes.txt'), path.join(SRC, 'photos')],
      DST,
      ask
    );
    expect(result?.success).toBe(true);
    expect(questions).toHaveLength(1);
    await expect(fs.readFile(path.join(DST, 'notes.txt'), 'utf-8')).resolves.toBe('new notes');
    await expect(fs.readFile(path.join(DST, 'photos', 'beach.jpg'), 'utf-8')).resolves.toBe('new beach');
  });

  test('when a folder is in the way, the question says it is merged, and a yes keeps its other files', async () => {
    await fs.mkdir(path.join(DST, 'photos'));
    await fs.writeFile(path.join(DST, 'photos', 'mountain.jpg'), 'old mountain');
    const { questions, ask } = recordingAsk(true);
    const result = await copyAskingFirst([path.join(SRC, 'photos')], DST, ask);
    expect(result?.success).toBe(true);
    expect(questions[0]).toContain('merge into same-named folders');
    expect(questions[0]).not.toEndWith('Replace them?');
    expect((await fs.readdir(path.join(DST, 'photos'))).sort()).toEqual(['beach.jpg', 'mountain.jpg']);
  });
});

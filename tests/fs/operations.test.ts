import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import * as fs from 'fs/promises';
import * as path from 'path';
import {
  copyFiles, moveFiles, deleteFiles, pruneDirectory,
  renameFile, makeDirectory, getFileAttributes, patternRename, editorCommand,
} from '../../src/fs/operations.js';
import {
  detectTools,
  setCachedToolsForTesting,
} from '../../src/fs/detect-tools.js';
import type { AvailableTools } from '../../src/fs/detect-tools.js';

const TEST_DIR = '/tmp/claude/xtreejs-ops-test';
// The "with rsync" tests run the real rsync, so they only run where it is installed.
const HAS_RSYNC = Bun.which('rsync') !== null;
const SRC_DIR = path.join(TEST_DIR, 'src');
const DST_DIR = path.join(TEST_DIR, 'dst');
let originalTools: AvailableTools | null = null;

beforeEach(async () => {
  originalTools = { ...(await detectTools()) };
  await fs.rm(TEST_DIR, { recursive: true, force: true });
  await fs.mkdir(SRC_DIR, { recursive: true });
  await fs.mkdir(DST_DIR, { recursive: true });
  await fs.writeFile(path.join(SRC_DIR, 'file1.txt'), 'content1');
  await fs.writeFile(path.join(SRC_DIR, 'file2.txt'), 'content2');
  await fs.mkdir(path.join(SRC_DIR, 'subdir'));
  await fs.writeFile(path.join(SRC_DIR, 'subdir', 'nested.txt'), 'nested');
});

afterEach(async () => {
  setCachedToolsForTesting(originalTools);
  await fs.rm(TEST_DIR, { recursive: true, force: true });
});

describe('copyFiles', () => {
  test('copies a single file', async () => {
    const result = await copyFiles(
      [path.join(SRC_DIR, 'file1.txt')],
      DST_DIR
    );
    expect(result.success).toBe(true);
    const content = await fs.readFile(path.join(DST_DIR, 'file1.txt'), 'utf-8');
    expect(content).toBe('content1');
  });

  test('copies multiple files', async () => {
    const result = await copyFiles(
      [path.join(SRC_DIR, 'file1.txt'), path.join(SRC_DIR, 'file2.txt')],
      DST_DIR
    );
    expect(result.success).toBe(true);
    const names = await fs.readdir(DST_DIR);
    expect(names).toContain('file1.txt');
    expect(names).toContain('file2.txt');
  });

  test('source files still exist after copy', async () => {
    await copyFiles([path.join(SRC_DIR, 'file1.txt')], DST_DIR);
    const exists = await fs
      .access(path.join(SRC_DIR, 'file1.txt'))
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);
  });

  test('creates destination directory if needed', async () => {
    const newDst = path.join(TEST_DIR, 'newdir');
    const result = await copyFiles(
      [path.join(SRC_DIR, 'file1.txt')],
      newDst
    );
    expect(result.success).toBe(true);
  });
});

describe('moveFiles', () => {
  test('moves a file to destination', async () => {
    const result = await moveFiles(
      [path.join(SRC_DIR, 'file1.txt')],
      DST_DIR
    );
    expect(result.success).toBe(true);
    // File should be at destination
    const content = await fs.readFile(path.join(DST_DIR, 'file1.txt'), 'utf-8');
    expect(content).toBe('content1');
    // File should not be at source
    const exists = await fs
      .access(path.join(SRC_DIR, 'file1.txt'))
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);
  });

  test('does not partially move when a later destination already exists', async () => {
    await fs.writeFile(path.join(DST_DIR, 'file2.txt'), 'existing');

    const result = await moveFiles(
      [path.join(SRC_DIR, 'file1.txt'), path.join(SRC_DIR, 'file2.txt')],
      DST_DIR
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('Destination already exists');
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
    await expect(fs.readFile(path.join(SRC_DIR, 'file2.txt'), 'utf-8')).resolves.toBe('content2');
    await expect(fs.readFile(path.join(DST_DIR, 'file2.txt'), 'utf-8')).resolves.toBe('existing');
  });
});

describe('deleteFiles', () => {
  test('removes a file', async () => {
    const filePath = path.join(SRC_DIR, 'file1.txt');
    const result = await deleteFiles([filePath]);
    const exists = await fs
      .access(filePath)
      .then(() => true)
      .catch(() => false);
    if (result.success) {
      expect(exists).toBe(false);
    } else {
      expect(result.error).toContain('trash');
      expect(exists).toBe(true);
    }
  });

  test('fails safely when trash is unavailable', async () => {
    setCachedToolsForTesting({
      bat: true,
      trash: false,
      rsync: true,
      duf: true,
      chafa: true,
    });
    const filePath = path.join(SRC_DIR, 'file1.txt');
    const result = await deleteFiles([filePath]);
    expect(result.success).toBe(false);
    expect(result.error).toContain('trash');
    const exists = await fs
      .access(filePath)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);
  });
});

describe('pruneDirectory', () => {
  test('removes entire directory tree', async () => {
    const dirPath = path.join(SRC_DIR, 'subdir');
    const result = await pruneDirectory(dirPath);
    const exists = await fs
      .access(dirPath)
      .then(() => true)
      .catch(() => false);
    if (result.success) {
      expect(exists).toBe(false);
    } else {
      expect(result.error).toContain('trash');
      expect(exists).toBe(true);
    }
  });

  test('fails on non-directory', async () => {
    const result = await pruneDirectory(path.join(SRC_DIR, 'file1.txt'));
    expect(result.success).toBe(false);
    expect(result.error).toBe('Not a directory');
  });

  test('fails safely when trash is unavailable', async () => {
    setCachedToolsForTesting({
      bat: true,
      trash: false,
      rsync: true,
      duf: true,
      chafa: true,
    });
    const dirPath = path.join(SRC_DIR, 'subdir');
    const result = await pruneDirectory(dirPath);
    expect(result.success).toBe(false);
    expect(result.error).toContain('trash');
    const exists = await fs
      .access(dirPath)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);
  });
});

describe('renameFile', () => {
  test('renames a file in same directory', async () => {
    const result = await renameFile(
      path.join(SRC_DIR, 'file1.txt'),
      'renamed.txt'
    );
    expect(result.success).toBe(true);
    const exists = await fs
      .access(path.join(SRC_DIR, 'renamed.txt'))
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);
    const oldExists = await fs
      .access(path.join(SRC_DIR, 'file1.txt'))
      .then(() => true)
      .catch(() => false);
    expect(oldExists).toBe(false);
  });

  test('fails for nonexistent file', async () => {
    const result = await renameFile(
      path.join(SRC_DIR, 'nonexistent.txt'),
      'new.txt'
    );
    expect(result.success).toBe(false);
  });

  test('rejects path traversal names', async () => {
    const result = await renameFile(
      path.join(SRC_DIR, 'file1.txt'),
      '../escaped.txt'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('file name');
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
    await expect(fs.access(path.join(TEST_DIR, 'escaped.txt'))).rejects.toThrow();
  });
});

describe('makeDirectory', () => {
  test('creates a new directory', async () => {
    const result = await makeDirectory(SRC_DIR, 'newdir');
    expect(result.success).toBe(true);
    const stat = await fs.lstat(path.join(SRC_DIR, 'newdir'));
    expect(stat.isDirectory()).toBe(true);
  });

  test('creates nested directories', async () => {
    const result = await makeDirectory(SRC_DIR, 'deep/nested');
    expect(result.success).toBe(true);
    const stat = await fs.lstat(path.join(SRC_DIR, 'deep', 'nested'));
    expect(stat.isDirectory()).toBe(true);
  });
});

describe('getFileAttributes', () => {
  test('returns file attributes', async () => {
    const attrs = await getFileAttributes(path.join(SRC_DIR, 'file1.txt'));
    expect(attrs.size).toBe(8); // "content1"
    expect(attrs.isDirectory).toBe(false);
    expect(attrs.isSymlink).toBe(false);
    expect(typeof attrs.permissions).toBe('string');
    expect(typeof attrs.owner).toBe('number');
    expect(attrs.mtime).toBeInstanceOf(Date);
  });

  test('detects directory', async () => {
    const attrs = await getFileAttributes(path.join(SRC_DIR, 'subdir'));
    expect(attrs.isDirectory).toBe(true);
  });
});

describe('patternRename', () => {
  test('renames *.txt to *.md', async () => {
    const files = [
      path.join(SRC_DIR, 'file1.txt'),
      path.join(SRC_DIR, 'file2.txt'),
    ];
    const result = await patternRename(files, '*.txt', '*.md');
    expect(result.success).toBe(true);
    expect(result.renamed).toBe(2);
    const names = await fs.readdir(SRC_DIR);
    expect(names).toContain('file1.md');
    expect(names).toContain('file2.md');
    expect(names).not.toContain('file1.txt');
    expect(names).not.toContain('file2.txt');
  });

  test('skips files not matching from pattern', async () => {
    // nested.txt is in subdir, but we pass the subdir file path
    const nestedPath = path.join(SRC_DIR, 'subdir', 'nested.txt');
    const result = await patternRename([nestedPath], '*.js', '*.ts');
    expect(result.renamed).toBe(0);
    // Original file should still exist
    const exists = await fs.access(nestedPath).then(() => true).catch(() => false);
    expect(exists).toBe(true);
  });

  test('handles no matching files', async () => {
    const result = await patternRename([], '*.txt', '*.md');
    expect(result.success).toBe(true);
    expect(result.renamed).toBe(0);
  });

  test('returns errors for failed renames', async () => {
    const fakeFiles = ['/tmp/claude/nonexistent-xyz-file.txt'];
    const result = await patternRename(fakeFiles, '*.txt', '*.md');
    expect(result.renamed).toBe(0);
  });
});

// Review fixes, December 2026. Each test failed before its fix.

describe('renameFile never replaces an existing file', () => {
  test('refuses a new name that is taken and leaves both files alone', async () => {
    const result = await renameFile(path.join(SRC_DIR, 'file1.txt'), 'file2.txt');
    expect(result.success).toBe(false);
    expect(result.error).toContain('already exists');
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
    await expect(fs.readFile(path.join(SRC_DIR, 'file2.txt'), 'utf-8')).resolves.toBe('content2');
  });

  test('refuses to rename onto an existing directory name', async () => {
    const result = await renameFile(path.join(SRC_DIR, 'file1.txt'), 'subdir');
    expect(result.success).toBe(false);
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
  });
});

describe('renameFile onto a hard link of itself', () => {
  test('is refused instead of reporting a rename that changed nothing', async () => {
    const original = path.join(SRC_DIR, 'file1.txt');
    await fs.link(original, path.join(SRC_DIR, 'alias.txt'));
    const result = await renameFile(original, 'alias.txt');
    expect(result.success).toBe(false);
    expect(result.error).toContain('already exists');
    expect((await fs.readdir(SRC_DIR)).sort()).toEqual(['alias.txt', 'file1.txt', 'file2.txt', 'subdir']);
  });
});

describe('patternRename never collapses or loses files', () => {
  test('two files bound for the same name: neither is renamed', async () => {
    const files = [path.join(SRC_DIR, 'file1.txt'), path.join(SRC_DIR, 'file2.txt')];
    const result = await patternRename(files, '*.txt', 'notes.txt');
    expect(result.success).toBe(false);
    expect(result.renamed).toBe(0);
    expect(result.errors.join(' ')).toContain('more than one file');
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
    await expect(fs.readFile(path.join(SRC_DIR, 'file2.txt'), 'utf-8')).resolves.toBe('content2');
  });

  test('a new name that exists already is skipped, the rest go ahead', async () => {
    await fs.writeFile(path.join(SRC_DIR, 'file1.md'), 'keep me');
    const files = [path.join(SRC_DIR, 'file1.txt'), path.join(SRC_DIR, 'file2.txt')];
    const result = await patternRename(files, '*.txt', '*.md');
    expect(result.renamed).toBe(1);
    expect(result.errors).toHaveLength(1);
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.md'), 'utf-8')).resolves.toBe('keep me');
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
    await expect(fs.readFile(path.join(SRC_DIR, 'file2.md'), 'utf-8')).resolves.toBe('content2');
  });

  test('a TO pattern with a slash cannot move files out of their directory', async () => {
    const result = await patternRename([path.join(SRC_DIR, 'file1.txt')], '*.txt', '../*.txt');
    expect(result.renamed).toBe(0);
    expect(result.success).toBe(false);
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
  });
});

describe('copyFiles asks before replacing', () => {
  for (const rsync of [true, false]) {
    describe.skipIf(rsync && !HAS_RSYNC)(rsync ? 'with rsync' : 'without rsync', () => {
      beforeEach(() => {
        setCachedToolsForTesting({ bat: false, trash: false, rsync, duf: false, chafa: false });
      });

      test('refuses when a destination item exists, copies nothing, names it', async () => {
        await fs.writeFile(path.join(DST_DIR, 'file1.txt'), 'existing');
        const result = await copyFiles(
          [path.join(SRC_DIR, 'file1.txt'), path.join(SRC_DIR, 'file2.txt')],
          DST_DIR
        );
        expect(result.success).toBe(false);
        expect(result.conflicts).toEqual([path.join(DST_DIR, 'file1.txt')]);
        await expect(fs.readFile(path.join(DST_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('existing');
        expect(await fs.readdir(DST_DIR)).toEqual(['file1.txt']);
      });

      test('replaces when asked to with overwrite', async () => {
        await fs.writeFile(path.join(DST_DIR, 'file1.txt'), 'existing');
        const result = await copyFiles([path.join(SRC_DIR, 'file1.txt')], DST_DIR, { overwrite: true });
        expect(result.success).toBe(true);
        await expect(fs.readFile(path.join(DST_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
      });

      test('overwriting a directory merges into it rather than nesting a copy inside', async () => {
        await fs.mkdir(path.join(DST_DIR, 'subdir'));
        const result = await copyFiles([path.join(SRC_DIR, 'subdir')], DST_DIR, { overwrite: true });
        expect(result.success).toBe(true);
        await expect(fs.readFile(path.join(DST_DIR, 'subdir', 'nested.txt'), 'utf-8')).resolves.toBe('nested');
        expect(await fs.readdir(path.join(DST_DIR, 'subdir'))).toEqual(['nested.txt']);
      });

      test('replacing a symlink replaces the link, never the file it points to', async () => {
        const outside = path.join(TEST_DIR, 'outside');
        await fs.mkdir(outside);
        await fs.writeFile(path.join(outside, 'target.txt'), 'keep me');
        await fs.symlink(path.join(outside, 'target.txt'), path.join(DST_DIR, 'file1.txt'));

        const result = await copyFiles([path.join(SRC_DIR, 'file1.txt')], DST_DIR, { overwrite: true });

        expect(result.success).toBe(true);
        await expect(fs.readFile(path.join(outside, 'target.txt'), 'utf-8')).resolves.toBe('keep me');
        expect((await fs.lstat(path.join(DST_DIR, 'file1.txt'))).isSymbolicLink()).toBe(false);
        await expect(fs.readFile(path.join(DST_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
      });

      test('merging a directory replaces symlinks inside it without following them', async () => {
        const outside = path.join(TEST_DIR, 'outside');
        await fs.mkdir(outside);
        await fs.writeFile(path.join(outside, 'nested.txt'), 'keep me');
        await fs.mkdir(path.join(DST_DIR, 'subdir'));
        await fs.symlink(path.join(outside, 'nested.txt'), path.join(DST_DIR, 'subdir', 'nested.txt'));

        const merged = await copyFiles([path.join(SRC_DIR, 'subdir')], DST_DIR, { overwrite: true });
        expect(merged.success).toBe(true);
        await expect(fs.readFile(path.join(outside, 'nested.txt'), 'utf-8')).resolves.toBe('keep me');
        await expect(fs.readFile(path.join(DST_DIR, 'subdir', 'nested.txt'), 'utf-8')).resolves.toBe('nested');
      });

      test('a folder is never copied over a link to a folder: the link stays and an error is returned', async () => {
        const outside = path.join(TEST_DIR, 'outside');
        await fs.mkdir(outside);
        await fs.writeFile(path.join(outside, 'nested.txt'), 'keep me');
        await fs.symlink(outside, path.join(DST_DIR, 'subdir'));

        const result = await copyFiles([path.join(SRC_DIR, 'subdir')], DST_DIR, { overwrite: true });

        expect(result.success).toBe(false);
        expect(result.error).toContain('it is a link; it was not replaced');
        expect((await fs.lstat(path.join(DST_DIR, 'subdir'))).isSymbolicLink()).toBe(true);
        expect(await fs.readdir(outside)).toEqual(['nested.txt']);
      });
    });
  }

  test('two sources with the same name are refused before anything is copied', async () => {
    const other = path.join(TEST_DIR, 'other');
    await fs.mkdir(other);
    await fs.writeFile(path.join(other, 'file1.txt'), 'other content');
    const result = await copyFiles([path.join(SRC_DIR, 'file1.txt'), path.join(other, 'file1.txt')], DST_DIR);
    expect(result.success).toBe(false);
    expect(result.error).toContain('file1.txt');
    expect(await fs.readdir(DST_DIR)).toEqual([]);
  });

  test('copying onto itself through a symlinked folder is refused', async () => {
    const linkToSrc = path.join(TEST_DIR, 'src-link');
    await fs.symlink(SRC_DIR, linkToSrc);
    const result = await copyFiles([path.join(SRC_DIR, 'file1.txt')], linkToSrc, { overwrite: true });
    expect(result.success).toBe(false);
    expect(result.error).toContain('itself');
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
  });

  test('copying a folder into itself is refused', async () => {
    const result = await copyFiles([SRC_DIR], path.join(SRC_DIR, 'subdir'), { overwrite: true });
    expect(result.success).toBe(false);
    expect(result.error).toContain('itself');
    expect(await fs.readdir(path.join(SRC_DIR, 'subdir'))).toEqual(['nested.txt']);
  });

  test('copying a file onto itself is refused', async () => {
    const result = await copyFiles([path.join(SRC_DIR, 'file1.txt')], SRC_DIR, { overwrite: true });
    expect(result.success).toBe(false);
    expect(result.error).toContain('itself');
    await expect(fs.readFile(path.join(SRC_DIR, 'file1.txt'), 'utf-8')).resolves.toBe('content1');
  });
});

describe('editorCommand', () => {
  test('splits an editor variable that carries arguments', () => {
    expect(editorCommand({ EDITOR: 'code --wait' })).toEqual(['code', '--wait']);
  });

  test('keeps a quoted path with spaces as one part', () => {
    expect(editorCommand({ EDITOR: '"/Applications/My Editor.app/bin/ed" -w' })).toEqual([
      '/Applications/My Editor.app/bin/ed',
      '-w',
    ]);
  });

  test('VISUAL wins over EDITOR, and vi is the last resort', () => {
    expect(editorCommand({ VISUAL: 'nvim', EDITOR: 'nano' })).toEqual(['nvim']);
    expect(editorCommand({})).toEqual(['vi']);
    expect(editorCommand({ EDITOR: '   ' })).toEqual(['vi']);
  });
});

import { describe, expect, test } from 'bun:test';
import { resolveUserPath } from '../../src/util/user-path.js';

// Before: a copy destination of `~/backup` made a directory literally named
// `~` under wherever xtree was started, and `backup` landed there too
// instead of beside the directory on screen.
describe('resolveUserPath', () => {
  test('~ and ~/x mean the home directory', () => {
    expect(resolveUserPath('~', '/work', '/home/pat')).toBe('/home/pat');
    expect(resolveUserPath('~/backup', '/work', '/home/pat')).toBe('/home/pat/backup');
  });

  test('a relative path is taken from the directory on screen', () => {
    expect(resolveUserPath('backup', '/work/project', '/home/pat')).toBe('/work/project/backup');
    expect(resolveUserPath('../shared', '/work/project', '/home/pat')).toBe('/work/shared');
  });

  test('an absolute path is kept, surrounding spaces are dropped', () => {
    expect(resolveUserPath('  /srv/data  ', '/work', '/home/pat')).toBe('/srv/data');
  });

  test('~user forms are not expanded (only the current user)', () => {
    expect(resolveUserPath('~pat/x', '/work', '/home/pat')).toBe('/work/~pat/x');
  });
});

import * as os from 'os';
import * as path from 'path';

/**
 * Turns a path the user typed into a prompt into an absolute path: `~` and
 * `~/x` mean the home directory, and a relative path is taken from `baseDir`
 * (the directory on screen), not from wherever xtree was started.
 */
export function resolveUserPath(input: string, baseDir: string, home: string = os.homedir()): string {
  const trimmed = input.trim();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/')) return path.join(home, trimmed.slice(2));
  return path.resolve(baseDir, trimmed);
}

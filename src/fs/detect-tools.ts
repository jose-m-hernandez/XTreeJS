import { $ } from 'bun';

/**
 * The optional command-line tools XTreeJS uses when they are installed. Each
 * one has a built-in fallback except `trash`: without it, delete and prune
 * refuse to run rather than fall back to a permanent delete.
 */
export interface AvailableTools {
  /** Syntax-highlighted text in the viewer. Fallback: plain text. */
  bat: boolean;
  /** Delete and prune go to the system trash. No fallback, by design. */
  trash: boolean;
  /** Copy (and cross-device move). Fallback: `cp -R` / fs.copyFile. */
  rsync: boolean;
  /** Disk size and free space. Fallback: `df -h`. */
  duf: boolean;
  /** Image preview in the viewer. Fallback: a file-info page. */
  chafa: boolean;
}

export type ToolName = keyof AvailableTools;

// Some distributions ship a tool under another name: Debian and Ubuntu
// install bat as `batcat`.
const CANDIDATES: Record<ToolName, string[]> = {
  bat: ['bat', 'batcat'],
  trash: ['trash'],
  rsync: ['rsync'],
  duf: ['duf'],
  chafa: ['chafa'],
};

async function commandExists(cmd: string): Promise<boolean> {
  if (Bun.which(cmd)) return true;
  try {
    const result = await $`command -v ${cmd}`.quiet().nothrow();
    return result.exitCode === 0;
  } catch {
    return false;
  }
}

let cachedTools: AvailableTools | null = null;
const resolvedCommands: Partial<Record<ToolName, string>> = {};

export async function detectTools(): Promise<AvailableTools> {
  if (cachedTools) return cachedTools;

  const names = Object.keys(CANDIDATES) as ToolName[];
  const found = await Promise.all(
    names.map(async (name) => {
      for (const candidate of CANDIDATES[name]) {
        if (await commandExists(candidate)) return candidate;
      }
      return null;
    })
  );

  const tools = {} as AvailableTools;
  names.forEach((name, i) => {
    tools[name] = found[i] !== null;
    if (found[i]) resolvedCommands[name] = found[i]!;
  });
  cachedTools = tools;
  return cachedTools;
}

/** The command to run for `tool`: its own name, or the alias that was found (`batcat`). */
export function toolCommand(tool: ToolName): string {
  return resolvedCommands[tool] ?? tool;
}

export function getCachedTools(): AvailableTools | null {
  return cachedTools;
}

export function setCachedToolsForTesting(
  tools: AvailableTools | null
): void {
  cachedTools = tools;
}

#!/usr/bin/env bun
// Builds the invented demo tree that the README screenshots and examples use:
// a small game project, "pixel-garden", plus two backup copies of it for the
// dedupe example. Every name, file and date here is made up, and every run
// produces the same tree, so the screenshots can be rebuilt byte for byte.
//
//   bun run demo            # (re)build it in /tmp/xtreejs-demo
//   bun run demo <dir>      # somewhere else
//
// Then try it: `bun run src/index.ts /tmp/xtreejs-demo/projects/pixel-garden`.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const DEFAULT_DEMO_ROOT = '/tmp/xtreejs-demo';

// Noon UTC keeps the date the same in every time zone from UTC-11 to UTC+11.
const BASE_DATE = Date.UTC(2026, 2, 14, 12, 0, 0); // 14 Mar 2026
const DAY = 24 * 60 * 60 * 1000;

/** Deterministic filler text of exactly `bytes` bytes. */
function filler(seed: string, bytes: number): string {
  const words = ['seed', 'sprout', 'bloom', 'petal', 'stem', 'root', 'leaf', 'rain', 'sun', 'soil'];
  let out = `// ${seed}\n`;
  let i = seed.length;
  while (out.length < bytes) {
    out += words[i % words.length] + (i % 9 === 0 ? '\n' : ' ');
    i += 7;
  }
  return out.slice(0, bytes);
}

const GARDEN_TS = `// The garden: a grid of plots, each growing one plant.
import { Plant, Stage } from './plant';

export const STAGES: Stage[] = ['seed', 'sprout', 'bud', 'bloom'];

export class Garden {
  private plots: (Plant | null)[][];

  constructor(public width: number, public height: number) {
    this.plots = Array.from({ length: height }, () => Array(width).fill(null));
  }

  plant(x: number, y: number, kind: string): boolean {
    if (this.plots[y][x]) return false; // plot taken
    this.plots[y][x] = { kind, stage: 0, water: 3 };
    return true;
  }

  /** One day passes: watered plants grow, dry ones wait. */
  tick(): void {
    for (const row of this.plots) {
      for (const p of row) {
        if (!p) continue;
        if (p.water > 0 && p.stage < STAGES.length - 1) p.stage++;
        p.water = Math.max(0, p.water - 1);
      }
    }
  }

  water(x: number, y: number): void {
    const p = this.plots[y][x];
    if (p) p.water = 3;
  }

  blooms(): number {
    return this.plots.flat().filter((p) => p?.stage === STAGES.length - 1).length;
  }
}
`;

/** path -> content, relative to the project root. */
function projectFiles(): Record<string, string> {
  return {
    'README.md': '# Pixel Garden\n\nA tiny cozy farming game for the terminal.\n\n' + filler('readme', 1400),
    'package.json': '{\n  "name": "pixel-garden",\n  "version": "0.3.0",\n  "type": "module"\n}\n',
    'LICENSE': 'MIT License\n\n' + filler('license', 1050),
    'build.sh': '#!/bin/sh\nbun build src/main.ts --outdir dist\n',
    '.gitignore': 'dist/\nnode_modules/\n',
    '.env.example': 'GARDEN_SEED=42\n',
    'src/main.ts': filler('main', 2300),
    'src/garden.ts': GARDEN_TS,
    'src/plant.ts': filler('plant', 900),
    'src/player.ts': filler('player', 3100),
    'src/input.ts': filler('input', 1700),
    'src/render.ts': filler('render', 5200),
    'src/weather.ts': filler('weather', 2600),
    'tests/garden.test.ts': filler('garden tests', 4100),
    'tests/weather.test.ts': filler('weather tests', 1900),
    'docs/design.md': filler('design', 6400),
    'docs/controls.md': filler('controls', 1200),
    'levels/meadow.json': filler('meadow', 3300),
    'levels/orchard.json': filler('orchard', 4700),
    'levels/greenhouse.json': filler('greenhouse', 5900),
    'assets/sprites/gardener.png': filler('gardener sprite', 8200),
    'assets/sprites/tulip.png': filler('tulip sprite', 2600),
    'assets/sprites/sunflower.png': filler('sunflower sprite', 3900),
    'assets/sounds/rain.ogg': filler('rain sound', 41000),
    'assets/sounds/chime.ogg': filler('chime sound', 12000),
  };
}

function writeTree(root: string, files: Record<string, string>, dayOffset: number): void {
  let n = 0;
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    if (rel.endsWith('.sh')) fs.chmodSync(full, 0o755);
    const t = new Date(BASE_DATE - (dayOffset + (n++ % 11)) * DAY);
    fs.utimesSync(full, t, t);
  }
}

/** Gives every directory under `root` (and root) a fixed mtime too. */
function stampDirs(root: string, when: Date): void {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) stampDirs(path.join(root, entry.name), when);
  }
  fs.utimesSync(root, when, when);
}

/** Paths under `dir` that a fresh build (`fresh`) does not have. */
function addedPaths(dir: string, fresh: string, prefix = ''): string[] {
  const added: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' && entry.isFile()) continue; // Finder writes these on its own
    const rel = path.join(prefix, entry.name);
    const twin = path.join(fresh, entry.name);
    const twinStat = fs.lstatSync(twin, { throwIfNoEntry: false });
    if (!twinStat || entry.isSymbolicLink() || entry.isDirectory() !== twinStat.isDirectory()) {
      added.push(rel);
    } else if (entry.isDirectory()) {
      added.push(...addedPaths(path.join(dir, entry.name), twin, rel));
    }
  }
  return added;
}

/**
 * Builds the demo under `base` and returns its main paths. An earlier demo at
 * `base` is rebuilt, but not one that holds anything the demo didn't create.
 */
export function buildDemo(base: string = DEFAULT_DEMO_ROOT): { projects: string; game: string; backups: string } {
  if (fs.existsSync(base)) {
    if (!fs.existsSync(path.join(base, '.xtreejs-demo'))) {
      throw new Error(`${base} exists and is not an XTreeJS demo directory; refusing to replace it`);
    }
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'xtreejs-demo-check-'));
    let added: string[];
    try {
      writeDemo(fresh);
      added = addedPaths(base, fresh);
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
    if (added.length > 0) {
      const more = added.length > 5 ? `, and ${added.length - 5} more` : '';
      throw new Error(
        `${base} holds items the demo did not create (${added.slice(0, 5).join(', ')}${more}). ` +
          'Nothing was changed: move them elsewhere, then run this again.'
      );
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
  return writeDemo(base);
}

function writeDemo(base: string): { projects: string; game: string; backups: string } {
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, '.xtreejs-demo'), 'Created by scripts/demo-data.ts. Safe to delete.\n');

  const projects = path.join(base, 'projects');
  const game = path.join(projects, 'pixel-garden');
  writeTree(game, projectFiles(), 0);

  // Two more projects, so the tree has some shape.
  writeTree(path.join(projects, 'weather-cli'), {
    'README.md': filler('weather cli', 900),
    'src/forecast.ts': filler('forecast', 2100),
    'src/units.ts': filler('units', 700),
  }, 20);
  writeTree(path.join(projects, 'recipe-box'), {
    'README.md': filler('recipes', 600),
    'recipes/pancakes.md': filler('pancakes', 800),
    'recipes/soup.md': filler('soup', 650),
  }, 40);

  // Two old backups of the game for `xtree dedupe compare`: the June copy is
  // fully contained in the September one (September only adds a level), and
  // both hold an older render.ts than today's project.
  const backups = path.join(base, 'backups');
  const all = projectFiles();
  const june: Record<string, string> = {};
  for (const [rel, content] of Object.entries(all)) {
    if (rel.startsWith('assets/sounds') || rel === 'levels/greenhouse.json' || rel.startsWith('tests/weather')) continue;
    june[rel] = content;
  }
  june['.DS_Store'] = 'finder noise';
  const september: Record<string, string> = { ...june, 'levels/greenhouse.json': all['levels/greenhouse.json'] };
  writeTree(path.join(backups, 'pixel-garden-2025-06'), june, 200);
  writeTree(path.join(backups, 'pixel-garden-2025-09'), september, 120);
  // A file that changed between the backups and today's project.
  for (const b of ['pixel-garden-2025-06', 'pixel-garden-2025-09']) {
    fs.writeFileSync(path.join(backups, b, 'src/render.ts'), filler('render, older', 4800));
  }

  stampDirs(base, new Date(BASE_DATE));
  return { projects, game, backups };
}

if (import.meta.main) {
  const base = path.resolve(process.argv[2] ?? DEFAULT_DEMO_ROOT);
  const { game, backups } = buildDemo(base);
  console.log(`Demo tree built in ${base}`);
  console.log(`  browse it:  bun run src/index.ts ${game}`);
  console.log(`  dedupe it:  bun run src/index.ts dedupe compare ${backups}/pixel-garden-2025-06 ${backups}/pixel-garden-2025-09`);
}

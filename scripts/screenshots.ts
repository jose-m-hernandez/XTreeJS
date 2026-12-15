#!/usr/bin/env bun
// Renders the README screenshots from the invented demo tree, so anyone can
// rebuild them and nothing from a real machine ends up in the repo:
//
//   bun run screenshots
//
// It runs the real app (the same createApp/setupInput wiring as
// src/index.ts) on an in-memory terminal, presses keys, and turns the
// screen's character grid into SVG. Two things are pinned so the output is
// the same everywhere: the optional tools are switched off (no bat or chafa
// colouring that only some machines have), and the free-space figure is a
// fixed made-up value.

import { PassThrough } from 'stream';
import * as fs from 'fs';
import * as path from 'path';
import blessed from 'neo-blessed';
import { buildDemo, DEFAULT_DEMO_ROOT } from './demo-data';
import { createApp } from '../src/app/app';
import { createCommands } from '../src/app/commands';
import { setupInput } from '../src/tui/input';
import { setCachedToolsForTesting } from '../src/fs/detect-tools';

const COLS = 110;
const ROWS = 28;
const OUT_DIR = path.join(import.meta.dir, '..', 'docs');

// ---------------------------------------------------------------- terminal

function createTerminal(cols: number, rows: number): blessed.Widgets.Screen {
  const input = new PassThrough() as any;
  input.isTTY = true;
  input.setRawMode = () => {};
  const output = new PassThrough() as any;
  output.isTTY = true;
  output.columns = cols;
  output.rows = rows;
  output.on('data', () => {});
  return blessed.screen({ input, output, terminal: 'xterm-256color', warnings: false } as any);
}

function press(screen: blessed.Widgets.Screen, name: string): void {
  const isLetter = /^[a-z]$/.test(name);
  const isPunct = name.length === 1 && !isLetter;
  const named: Record<string, string> = { tab: '\t', enter: '\r', escape: '\x1b', space: ' ' };
  const ch = isPunct || isLetter ? name : named[name];
  const key = { sequence: ch ?? '', name: isPunct ? undefined : name, ctrl: false, meta: false, shift: false, full: name };
  (screen.program as any).emit('keypress', ch, key);
}

const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- SVG

const CELL_W = 9;
const CELL_H = 18;
const PAD = 14;
const TITLE_H = 28;

// neo-blessed packs a cell's style as (flags << 18) | (fg << 9) | bg, with
// 0x1ff meaning "terminal default".
function decodeAttr(attr: number): { fg: number; bg: number; bold: boolean; inverse: boolean } {
  const flags = attr >> 18;
  return { fg: (attr >> 9) & 0x1ff, bg: attr & 0x1ff, bold: (flags & 1) !== 0, inverse: (flags & 8) !== 0 };
}

const vcolors: number[][] = (blessed as any).colors.vcolors;
function color(index: number, fallback: string): string {
  if (index === 0x1ff || index >= vcolors.length) return fallback;
  const [r, g, b] = vcolors[index];
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function toSvg(screen: blessed.Widgets.Screen, title: string): string {
  const lines: [number, string][][] = (screen as any).lines;
  const width = COLS * CELL_W + PAD * 2;
  const height = ROWS * CELL_H + PAD * 2 + TITLE_H;
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">`,
    `<title>${escapeXml(title)}</title>`,
    `<rect width="${width}" height="${height}" rx="10" fill="#1e1e1e"/>`,
    `<circle cx="20" cy="15" r="6" fill="#ff5f56"/><circle cx="40" cy="15" r="6" fill="#ffbd2e"/><circle cx="60" cy="15" r="6" fill="#27c93f"/>`,
    `<text x="${width / 2}" y="19" fill="#9a9a9a" font-family="-apple-system, Segoe UI, sans-serif" font-size="12" text-anchor="middle">${escapeXml(title)}</text>`,
    `<g transform="translate(${PAD} ${PAD + TITLE_H - 6})" font-family="Menlo, Consolas, 'DejaVu Sans Mono', monospace" font-size="15">`
  );

  for (let y = 0; y < ROWS; y++) {
    const row = lines[y] ?? [];
    // Backgrounds, merged into runs.
    let x = 0;
    while (x < COLS) {
      const a = decodeAttr(row[x]?.[0] ?? 0x1ff);
      const bgIdx = a.inverse ? a.fg : a.bg;
      let end = x + 1;
      while (end < COLS) {
        const b = decodeAttr(row[end]?.[0] ?? 0x1ff);
        if ((b.inverse ? b.fg : b.bg) !== bgIdx) break;
        end++;
      }
      const bg = color(bgIdx, '#1e1e1e');
      if (bg !== '#1e1e1e') {
        out.push(`<rect x="${x * CELL_W}" y="${y * CELL_H}" width="${(end - x) * CELL_W + 0.5}" height="${CELL_H + 0.5}" fill="${bg}"/>`);
      }
      x = end;
    }
    // Text, merged into runs of one style. Each run is placed at its own
    // column and stretched to its exact cell width, so the grid holds
    // whatever monospace font the viewer has.
    x = 0;
    while (x < COLS) {
      const attr = row[x]?.[0] ?? 0x1ff;
      let end = x + 1;
      while (end < COLS && (row[end]?.[0] ?? 0x1ff) === attr) end++;
      const a = decodeAttr(attr);
      const fg = color(a.inverse ? a.bg : a.fg, '#d0d0d0');
      const weight = a.bold ? ' font-weight="bold"' : '';
      // One <text> per word: renderers disagree on runs of spaces, so only
      // non-space text is drawn, each word at its own column.
      let col = x;
      while (col < end) {
        if ((row[col]?.[1] ?? ' ') === ' ') {
          col++;
          continue;
        }
        let wEnd = col;
        while (wEnd < end && (row[wEnd]?.[1] ?? ' ') !== ' ') wEnd++;
        const word = row.slice(col, wEnd).map((c) => c[1]).join('');
        out.push(
          `<text x="${col * CELL_W}" y="${y * CELL_H + 14}" fill="${fg}"${weight} textLength="${(wEnd - col) * CELL_W}" lengthAdjust="spacingAndGlyphs">${escapeXml(word)}</text>`
        );
        col = wEnd;
      }
      x = end;
    }
  }
  out.push('</g></svg>');
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------- shots

async function main(): Promise<void> {
  const { projects, game } = buildDemo(DEFAULT_DEMO_ROOT);
  setCachedToolsForTesting({ bat: false, trash: false, rsync: false, duf: false, chafa: false });

  const screen = createTerminal(COLS, ROWS);
  const app = await createApp(screen, game, { treeRoot: projects });
  const p = app.activePanel();
  p.updateDiskInfo = async () => {
    p.diskInfo = 'Avail: 412.6G';
    p.currentDiskStats = {
      device: '/dev/disk3s1', mountpoint: '/', total: '994.7G', used: '582.1G', available: '412.6G', percentUsed: '59%',
    };
  };
  setupInput(screen, p.state, p.treeState, createCommands(app));
  await p.loadDirectory(game);
  await p.updateDiskInfo(game);
  p.state.focusPane = 'tree';
  p.treePane.widget.focus();
  await p.computeTreeStats();
  app.refreshUI();
  await settle();

  const shots: { file: string; title: string }[] = [];
  const save = (file: string, title: string) => {
    screen.render();
    fs.writeFileSync(path.join(OUT_DIR, file), toSvg(screen, title));
    shots.push({ file, title });
  };

  // 1. The tree and file list, as it opens.
  save('screen-tree.svg', 'XTreeJS on the demo project: directory tree, file list, statistics');

  // 2. Into src/, file list focused, three files tagged.
  const src = path.join(game, 'src');
  await (createCommands(app).onNavigate as (p: string) => Promise<void>)(src);
  press(screen, 'tab');
  await settle();
  for (const key of ['t', 't', 'down', 't']) {
    press(screen, key);
    await settle(40);
  }
  app.refreshUI();
  save('screen-tagged.svg', 'Tagging files in src/ (t), ready for F5 copy or F6 move');

  // 3. The viewer on garden.ts, with a search.
  const idx = p.state.entries.findIndex((e) => e.name === 'garden.ts');
  p.state.selectedIndex = idx;
  app.refreshUI();
  press(screen, 'v');
  await settle(300);
  save('screen-viewer.svg', 'F3 / v: the built-in viewer');

  screen.destroy();
  for (const s of shots) console.log(`docs/${s.file}  ${s.title}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

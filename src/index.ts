#!/usr/bin/env bun
import { createScreen } from './tui/screen.js';
import { detectTools } from './fs/detect-tools.js';
import { setupInput } from './tui/input.js';
import { runDedupeCommand } from './cli/dedupe-cli.js';
import { createApp } from './app/app.js';
import { createCommands } from './app/commands.js';
import { HELP_TEXT, parseCliArgs } from './cli/args.js';
import pkg from '../package.json';

async function main() {
  // Everything but browsing runs without the TUI.
  const action = parseCliArgs(process.argv.slice(2));
  switch (action.kind) {
    case 'help':
      console.log(HELP_TEXT);
      return;
    case 'version':
      console.log(`xtree ${pkg.version}`);
      return;
    case 'error':
      console.error(action.message);
      process.exit(2);
    case 'dedupe':
      process.exit(await runDedupeCommand(action.args));
  }
  const { startPath } = action;

  // Detect available tools first
  await detectTools();

  const screen = createScreen();
  const app = await createApp(screen, startPath);
  const p = app.activePanel();

  // Set up input handling
  setupInput(screen, p.state, p.treeState, createCommands(app), (message) => {
    // A handler that rejected: show why on the bottom bar; the next refresh restores the hints.
    app.statusBar.updateBottomHints(`Error: ${message}`);
    screen.render();
  });

  // Initial load
  await p.loadDirectory(startPath);
  await p.updateDiskInfo(startPath);

  // Start in dir mode with tree focused (matching original XTree)
  p.state.focusPane = 'tree';
  p.treePane.widget.focus();
  p.treePane.setFocused(true);
  p.filePane.setFocused(false);

  screen.render();

  // Compute directory stats before first render so they appear immediately
  await p.computeTreeStats();
  app.refreshUI();
}

main().catch((err) => {
  console.error('XTreeJS fatal error:', err);
  process.exit(1);
});

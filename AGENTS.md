# AGENTS.md

Guidance for Claude Code, Codex and other coding agents working in this repository. `CLAUDE.md` imports this file. Humans should start with [README.md](README.md).

## What this is

XTreeJS is a terminal file manager in the style of the DOS-era XTree: a directory tree on the left, files on the right, single-key commands. Bun + TypeScript, with [neo-blessed](https://github.com/embarklabs/neo-blessed) as the only runtime dependency.

## Commands

```bash
bun install             # dependencies
bun run start [dir]     # launch (same as bun run src/index.ts)
bun test                # full suite; must pass before any commit
bun run typecheck       # tsc --noEmit; must be clean
bun run demo            # build the invented demo tree in /tmp/xtreejs-demo
bun run screenshots     # re-render docs/screen-*.svg from the demo
bun run release:check vX.Y.Z   # release gate, see CONTRIBUTING.md
```

`src/index.ts` is the binary (`xtree`). `xtree --help` shows the command-line forms, including `xtree dedupe compare|merge`.

## Where things are

Full map and reasoning: [ARCHITECTURE.md](ARCHITECTURE.md). The short version:

| You want to | Look in |
|---|---|
| Add or change a key binding | `src/tui/keymap.ts` (the table), `src/app/commands.ts` (the action), `src/tui/help-pane.ts` (the help text), `tests/tui/key-parity.test.ts` |
| Change what a command does | `src/app/commands.ts` |
| Change how the screen is drawn | `src/app/app.ts` (`refreshUI`) and the pane in `src/tui/` |
| Add a modal (dialog, overlay) | push a layer on `src/tui/key-router.ts`; see `prompt.ts` or `dedupe-pane.ts` |
| Change the viewer | logic in `src/tui/viewer-model.ts` (no blessed), drawing in `viewer-renderer.ts`, keys in `viewer-pane.ts` |
| Touch the filesystem | `src/fs/`; optional tools go through `detect-tools.ts` and `toolCommand()` |
| Change command-line parsing | `src/cli/args.ts` |

## Rules that are easy to break

- **Only `key-router.ts` listens for keys.** Never call `screen.key(...)` or `screen.on('keypress')` elsewhere; a second listener brings back "one key did two things" bugs.
- **Escape anything from the filesystem before it reaches a widget.** File names and content may contain blessed tag syntax (`{bold}`).
- **Delete and prune go through `trash` only.** Never add an `rm` fallback.
- **Never overwrite silently.** Copy reports conflicts and the caller asks; rename, move and pattern rename refuse taken names. Keep these behaviors and their tests.
- **External tools are optional.** Run them by `toolCommand(name)`, check `getCachedTools()` first, and keep a native fallback. In tests, set tools with `setCachedToolsForTesting`.
- **Every command ends in `refreshUI()`**, which renders once. Don't call `screen.render()` from commands.
- **Bug fixes come with a test** that fails without the fix.

## Optional tools

`trash` (required for delete and prune), `bat` or `batcat`, `rsync`, `duf`, `chafa`. Install with `brew install trash bat rsync duf chafa` on macOS. What each does without its tool is in the README's Optional tools table.

## Design principles

- Single-key commands; frequent actions are one key press.
- Fixed layout: tree pane, file list, statistics pane, status bars. No floating windows, no mouse.
- Safe by default (see the rules above).
- Fast with large directories: tens of thousands of entries should stay responsive.
- DOS-era look: cyan directories, box-drawn tree lines, dense information.

## Docs to keep in step

When behavior changes, update `CHANGELOG.md` under `[Unreleased]`, the key list in `help-pane.ts` and the README's Keys table, and `TODO.md` if it tracks the feature. Screenshots change only through `bun run screenshots`, never by hand.

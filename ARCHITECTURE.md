# Architecture

XTreeJS has two halves: **how it looks and responds** (a terminal widget library plus a small key router) and **how it touches the filesystem** (Node's `fs` for anything fast and in-process, optional CLI tools for the jobs they do far better). The app in between is plain TypeScript objects and functions, with no framework and no store.

This page is the map. Read it before changing `src/tui` or `src/fs`.

## Module map

```
src/
├── index.ts          entry: parse the command line, then start the app or the dedupe CLI
├── cli/              args.ts (--help, --version, errors) and dedupe-cli.ts (compare, merge)
├── app/              App (one screen, one panel, refreshUI), Panel (a tree plus its file list),
│                     commands.ts (every on* action the keymap can call),
│                     copy-flow.ts (copy's ask-before-replacing step, testable without a screen)
├── tui/              neo-blessed widgets and the input path:
│                     key-router.ts  the one keypress listener and the modal layer stack
│                     keymap.ts      normal-mode bindings as a data table
│                     input.ts       turns keymap rows into calls on InputCallbacks
│                     tree-pane, file-pane, stats-pane, status-bar, prompt, help-pane, dedupe-pane
│                     viewer-model (no blessed), viewer-renderer, viewer-pane (the modal shell)
├── state/            app-state.ts (cursor, tags, sort, filespec, viewer) and tree-state.ts
├── fs/               list, operations, view, dedupe, dir-stats, disk-stats, detect-tools
├── util/             format, map-limit (bounded concurrency), user-path (~ and relative paths)
├── config/           defaults.ts (palette and defaults; mostly read by tests today)
└── types.ts          SortOrder, SortDirection
```

The direction of imports is `index → app → tui, state, fs → util`. `fs` imports nothing from `state` or `tui`, so the filesystem layer is testable without a screen.

## What happens on a key press

1. `key-router.ts` holds the only `keypress` listener on the screen. If a modal layer is open (viewer, Help, quick reference, confirm, attributes, prompt, dedupe report), the top layer gets the key and **consumes** it. That is why `q` closes the viewer without also quitting the app.
2. With no modal open, the key is looked up in `keymap.ts`, a table of `{ keys, scope, action }` rows. `scope` is `tree`, `files` or `any`, so `+` expands a directory in the tree and tags by pattern in the file list.
3. `input.ts` calls the matching `InputCallbacks` method, implemented in `app/commands.ts`. Callbacks may be async; a rejection is shown on the bottom bar instead of being lost.
4. The command changes state (`state/`) and calls into `fs/` as needed.
5. `App.refreshUI()` reads state into every widget and renders the screen once.

To add a key: add a row to `keymap.ts`, implement the action in `commands.ts` (and `InputCallbacks` in `input.ts` if it is new), document it in `help-pane.ts`, and extend `tests/tui/key-parity.test.ts`, which presses every bound key in each pane and checks exactly what happened.

## Layer 1: TUI on neo-blessed

**Choice:** [neo-blessed](https://github.com/embarklabs/neo-blessed), a maintained fork of `blessed`, draws every widget. It is the project's only runtime dependency.

| | |
|---|---|
| **Pros** | Handles the hard, boring parts of a terminal program: cursor control, resize, wide characters, box drawing, colors. Its box-and-list vocabulary maps straight onto XTree's bordered 1985 layout. |
| **Cons** | Low-velocity, callback-style API. Suspending for a child process needs internals the types don't expose (`(screen as any).leave?.()` around `$EDITOR` in `app/commands.ts`). Its own key handling sends one key to every listener, which caused a family of "one key did two things" bugs. |
| **How the cons are contained** | Only `key-router.ts` listens for keys, so blessed's fan-out never reaches the app. Text from the filesystem (names, paths, file content) is escaped before it reaches a widget, so a file called `{bold}x.txt` is never read as markup. The viewer's logic lives in `viewer-model.ts`, which has no blessed import and is tested on its own. |
| **Why not a React-style framework** | The layout is fixed: two panes, no floating windows, no mouse. A component model would add indirection to a deliberately static UI. |

## Layer 2: the filesystem

**Choice:** in-process `fs` for listing, stats, rename and hashing; external CLI tools where they are much better at the job; every tool optional except `trash` for deletion.

| Job | How | Without the tool |
|---|---|---|
| List a directory | `readdir` + `lstat` with 32 in flight (`fs/list.ts`) | (no tool) |
| Build the tree | `readdir` with file types, stat only symlinks (`state/tree-state.ts`) | (no tool) |
| Copy | `rsync -a --ignore-times` (merging into an existing folder uses the built-in copy) | built-in recursive copy that replaces symlinks instead of following them and renames each new file into place |
| Move | `fs.rename`; across disks, copy then remove | same, with the built-in copy |
| Delete, prune | `trash` | **Refuses.** No fallback to `rm`. |
| View | `bat` for highlighting, `chafa` for images | plain text, a file-info page |
| Disk space | `duf` | `df -h` |
| Dedupe | SHA-256 in process (`fs/dedupe.ts`) | (no tool) |

`fs/detect-tools.ts` finds each tool once at startup and caches it. It knows alternate names (`batcat` on Debian), and every caller runs the resolved name through `toolCommand()`. Tests stub it with `setCachedToolsForTesting`.

Earlier versions listed directories with `fd`. That was dropped: `fd` hides dotfiles, gitignored files and symlinks by default, so the file list silently missed `.env`, `.git` and friends, and plain `readdir` with bounded concurrency was about three times faster on a 20,000-file directory.

## Safety invariants

These are the promises a file manager has to keep. Each has tests in `tests/fs/operations.test.ts`, `tests/fs/dedupe.test.ts` or `tests/app/data-loss.test.ts`.

- **Nothing destructive without the trash.** Delete and prune require `trash`; prune also asks twice.
- **Nothing is silently replaced.** `copyFiles` checks the destination first and returns the conflicts, and the app asks before retrying with `replace` set to exactly those paths and the files then inside those folders, saying when a folder will be merged rather than replaced (`app/copy-flow.ts`). A merge into an existing folder never goes through rsync, which cannot be held to that list; the built-in copy gives a new file its name with `link()`, which refuses a taken one. Copy and move look again right before writing each item. They also refuse two sources whose names are one file on a case-insensitive disk (equal after Unicode normalization and case folding) and copying an item onto or into itself (comparing real paths, so a symlinked folder can't hide it), and a symlink at the destination is replaced, never written through to its target. The built-in copy writes a file beside its destination and renames it into place, so other hard links keep their content. `renameFile` refuses a name taken by another file (a case-only rename on macOS is allowed, because it is the same inode; a rename onto a hard link of the same file is refused, because it would change nothing). `patternRename` plans every new name before touching anything and skips names that collide with each other or with existing files, or that contain a path separator. `executeMergePlan` copies with `COPYFILE_EXCL`, writes nothing past a symlink in the destination, and makes every source directory, empty or not. `compareManifests` never calls a tree redundant while it holds symlinks or special files, which `scanTree` records but does not read; only a regular file is ever skipped as noise. Compare and merge first call `overlapRefusal`, which tells folders apart by device and inode and refuses two that are one folder or where one holds the other. `planMerge` returns the symlinks and special files it will not copy, and the CLI lists them and exits 1.
- **Names are data**, both on screen (escaped) and in shell commands (Bun's `$` passes arguments without a shell).

## State

`app-state.ts` and `tree-state.ts` are plain mutable objects. Every change already happens inside one command, so a store or pub/sub would add nothing; the cost is that each command must end in `refreshUI()`, and `App` makes that the only way to draw.

The tree starts at the volume root (or the root you pass to `createTreeState` and `createApp`, which the screenshot script uses) and expands down to the start directory. Each `Panel` stamps its directory loads with a generation number and drops a load that a newer one overtook.

## Testing

- **Unit tests** for `fs/`, `state/` and the viewer model run against real temporary directories.
- **UI tests** build the real app on an in-memory blessed screen (`tests/helpers/headless-screen.ts`) and press keys through the real router. `key-parity.test.ts` and `viewer-parity.test.ts` cover every binding.
- **Screenshots** come from the same headless screen: `bun run demo` builds an invented project tree with fixed dates, and `bun run screenshots` renders it to `docs/screen-*.svg`. Two runs produce identical files.

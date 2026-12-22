# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog and follows semantic versioning.

## [Unreleased]

### Added

- `xtree --help` (or `-h`) and `xtree --version`. A bare `help` is a directory name like any other. A start directory that doesn't exist, or isn't a directory, now prints an error and exits with status 2.
- `bun run demo` builds an invented project tree with fixed dates in `/tmp/xtreejs-demo`, and `bun run screenshots` renders the README screenshots from it on a headless screen (`docs/screen-*.svg`, identical on every run). `bun run typecheck` runs `tsc --noEmit`.
- `CLAUDE.md`, the one-line `@AGENTS.md` bridge the 0.1.1 notes described but the repository didn't have.

### Changed

- The copy tests that use the real `rsync` are skipped on machines without it.
- Directory listing no longer uses `fd`: it reads entries with `readdir` and stats them 32 at a time. It is about three times faster on a 20,000-file directory, and `fd` and `dust` are no longer probed for.
- Optional tools are found under alternate names (`batcat` on Debian and Ubuntu), and every tool is run by the name that was found.
- `$VISUAL` is used before `$EDITOR`, and an editor setting with arguments (`code -w`) works.
- Copy and move destinations and the dedupe compare path accept `~` and paths relative to the current directory.
- README, ARCHITECTURE.md and AGENTS.md rewritten for the current code. The README screenshot of a real home directory is replaced by reproducible screenshots of the demo tree.
- Building the tree no longer stats every child serially: `expandNode` reads entries with `withFileTypes`, stats only symlinks and unknown types, builds child nodes with bounded concurrency (32), and sorts names with one shared `Intl.Collator` (same order as `localeCompare` with base sensitivity). On a directory of 5,000 subdirectories the tree build went from 372 ms to 74 ms. The existing symlink asymmetry (the tree follows symlinked directories; the "has subdirectories" test does not) is unchanged and now documented in the code.
- `setupInput` no longer takes the unused `treePane` argument.
- TypeScript is pinned in `devDependencies` at 7.0.2, so `bunx tsc --noEmit` no longer resolves whatever is latest.
- Single key router: `src/tui/key-router.ts` holds the only screen `keypress` listener and a stack of modal layers (viewer, Help, quick reference, confirm, attributes, prompt, dedupe report); the normal-mode bindings are a data table in `src/tui/keymap.ts` instead of dozens of separate `screen.key` registrations. A modal now consumes the key it receives. `setupInput` takes an optional `onError` argument, and the `InputCallbacks` methods may return promises.
- The app is now an `App` with a `Panel` (`src/app/`) instead of one closure in `main()`. The tree cursor is `TreeState.selectedIndex`, and one `refreshUI` renders the screen once instead of 16 to 17 times.
- The two identical byte-size formatters are one `formatSize` in `src/util/format.ts`, and `SortOrder`/`SortDirection` moved to `src/types.ts` so `src/fs` no longer imports from `src/state`.
- The viewer is split into a model (`src/tui/viewer-model.ts`, no blessed in it), a renderer (`src/tui/viewer-renderer.ts`) and the modal shell (`src/tui/viewer-pane.ts`). The model works on the app's `viewerState` directly, so the duplicate scroll position and line list that the viewer kept beside it are gone. Tab expansion and wrapping are computed once and cached until the tab size, wrap, width or lines change, instead of over every line on every keystroke, so a scroll costs the height of the window rather than the length of the file. Hex mode builds a 16-byte line only when it is on screen.

### Removed

- The unused `onInvertAllTags` and `onPrevSibling` callbacks and the `invertTags` helper.

### Fixed

- Copy no longer replaces a link to a folder with a real folder: it returns an error and leaves the link. `dedupe merge` gives two conflicting sources with the same folder name distinct names (`-2`, `-3`). A viewer mode switch whose file read finishes after you have switched again no longer overwrites the newer mode. The README's Limits now says copy and move do not carry extended attributes.
- Copying or moving two items whose names differ only in letter case or accent form (`Image`, `image`) into one folder left one file on a case-insensitive disk, and a move lost the other. Both are now refused, on every disk.
- A yes to the copy question also replaced files that appeared at the destination while it was open. It now covers only what the question was about, and copy and move look again right before writing each item.
- Without `rsync`, replacing a file that had other hard links changed those files too. The new content is now written beside it and renamed over it.
- The confirm box cut off long questions along with their `y`/`n` instructions. It now grows to fit, keeps the instructions visible, and the copy question names five items and counts the rest.
- `dedupe compare` could call a folder safe to discard when it held symlinks or special files, which are not compared. It now lists them, does not say so, and exits 1.
- `dedupe compare` (and `Ctrl+D` in the app) called a folder safe to discard when compared with itself, with a symlink to itself, or with a folder holding it. Folders that are the same one, or where one holds the other, are now refused, by `dedupe merge` too.
- `dedupe merge` skipped symlinks and special files without saying so and exited 0. It now lists them and exits 1.
- `bun run demo` and `bun run screenshots` deleted files a person had added to the demo folder. They now refuse and name them.
- Copy silently replaced files of the same name at the destination. It now lists them and asks before replacing; it refuses two tagged items with the same name and a copy onto itself. With `rsync`, a replaced file of the same size and modification second was skipped; without `rsync`, copying a directory into one that already had it nested it one level deeper instead of merging.
- Without `rsync`, replacing a destination item that was a symlink (or merging into a directory that held symlinks) wrote through the link to its target, which could be outside the destination. The fallback copy is now built in and replaces links instead of following them.
- Rename replaced an existing file of the new name. It now refuses (a case-only rename on macOS still works). Renaming a file onto a hard link of itself reported success and changed nothing; it is now refused too.
- Copying an item onto itself through a symlinked folder, or a folder into itself, was not caught; both are refused now.
- The copy question said "Replace them?" even when a same-named folder would be merged and keep its other files; it now says so.
- A move to another disk removed the sources without comparing them with what had arrived. It now compares every source with its destination, file contents included, before removing anything; if one does not match, all sources are kept and the error names the destination path. A change made after an item was compared and before the sources are removed is not seen. A copy made by `rsync` is not checked. The built-in copy looks at each file it wrote once more at the end and reports one it finds replaced or changed.
- Pattern rename could rename two files to the same name, losing one, could replace existing files, and accepted names with `/`. It now plans every name first and skips each of those with a reason.
- `dedupe merge` could overwrite a file already in the destination; it now copies with no-overwrite.
- A yes to merging into a folder also replaced files that appeared inside it afterwards. It now covers only the files that were there when asked. Such merges use the built-in copy, not `rsync`, and are refused if the folder holds a FIFO or another special file.
- `dedupe compare` and `merge` ignored a directory or symlink whose name looked like noise (`._work`, `._link`), so a folder holding one could be called safe to discard. Only regular files are ignored now.
- `dedupe merge` wrote through a symlink in the destination, which could put files inside a source. It now lists it, writes nothing there and exits 1.
- `dedupe merge` dropped empty directories. It now copies them.
- Rebuilding the demo tree deleted a directory or symlink named `.DS_Store` along with its contents. Only a `.DS_Store` file is passed over now.
- The file list hid dotfiles, gitignored files and symlinks whenever `fd` was installed.
- In the file list, names and the `<DIR>` marker were padded by length including color markup, so the size and date columns did not line up.
- `bat` warnings were written over the screen.
- File content and the file name shown in the viewer were drawn as markup: a line such as `{bold}x` lost its braces, and a file named `{bold}n.txt` was drawn as `n.txt`. Both (and the path in the top bar, and the hex text column) now show literally.
- A file name or path containing blessed tag text (for example `{bold}x.txt`) was drawn as markup; the file pane, tree, status bar, statistics pane and confirm/prompt text now show it literally.
- Moving the tree cursor and then refreshing (for example when directory stats finished computing) snapped the cursor back to the current directory.
- When two directory loads overlapped, the slower one could finish last and replace the listing with the wrong directory's files; a load that was overtaken is now dropped.
- `q` in the viewer closed the viewer and also quit the app, because the same keystroke then reached the global quit binding.
- `q` (or `?`/Esc) closing Help also quit the app, and `j`/`k` scrolling Help also moved the file cursor.
- Answering `n` to a Delete, Prune or Copy confirm also opened Rename.
- `c` in the attributes dialog also opened Copy, and `q` there also quit the app.
- The key that closed the quick reference card also ran its normal action.
- Prompt history keys (Up/Down, F3 paste, Ctrl+Backspace) never fired, because the textbox grabs the keyboard and the screen never saw them; they are now bound on the textbox.
- `Ctrl+i` (invert all tags) never fired, since a terminal sends it as Tab; it is no longer listed in Help or the quick reference. `i` (invert current) is unchanged.
- A callback that rejected (most are async) was dropped as an unhandled rejection; the failure now shows on the bottom bar.
- The dedupe compare report: `q` closing it also quit the app, and `j`/`k` scrolling it also moved the file cursor.

## [0.1.1] - 2026-10-16

### Added

- Content-hash folder dedupe: core logic, tests and a CLI, plus a dry-run, read-only compare pane in the TUI. It replaces the earlier standalone dedup/merge scripts, which were dropped before release.
- `ARCHITECTURE.md` documenting the rationale for an off-the-shelf TUI framework and a shell-heavy filesystem layer, including the deliberate no-fallback exception for delete/prune.
- README screenshot, family-legacy motivation section, and CI/license badges.
- CI now runs `bunx tsc --noEmit` before the test step.
- Registered an `xtree` binary (`package.json` `bin` field, `#!/usr/bin/env bun` shebang on `src/index.ts`) so installing the package exposes a directly runnable `xtree` command. README documents `bun link` as the no-publish-required way to get it from a local clone.

### Changed

- Updated the terminal palette from generic ANSI yellow/blue to explicit gold on royal blue hex colors.
- Bumped the `bun`/`bun-types` devDependency pin from `^1.2.0` to `^1.3.8` to match the `engines`/CI requirement.
- Release workflow now also runs the typecheck step, matching CI.
- Downsized the README screenshot from a 3424px-wide Retina capture to 1440px (1.5M -> 512K) with no visible quality loss at its displayed width.
- DRY pass across `src/`: extracted shared helpers for FileEntry construction (`fs/list.ts`), viewFile* error handling (`fs/view.ts`), directory re-listing and the copy/move/delete result-handling tail (`index.ts`), and branch/showall mode toggling (`index.ts`). No behavior change.
- `AGENTS.md` is the contributor contract; `CLAUDE.md` is a one-line `@AGENTS.md` bridge. README opens with its purpose sentence.
- `setupInput` now takes `TreePane` directly instead of `index.ts` smuggling the raw widget through `(screen as any)._treeWidget`; the 7 call sites that re-derived the selected tree index now call `TreePane.getSelectedIndex()`.

### Fixed

- `tsc --noEmit` now typechecks `tests/` and `scripts/` too, not just `src/` — the `tsconfig.json` `include` list and CI's typecheck step previously left both directories unchecked (they're clean; this only closes the coverage gap).
- `scripts/release.ts` (validates every tag/version/changelog release gate) had no test coverage at all; added 7 subprocess-driven tests covering the `check`/`notes` commands' success and failure paths.
- Shift+J (toggle junk mode) in the viewer was unreachable dead code — blessed reports it as `key.name: 'j', key.shift: true`, not `'J'`, so it was always intercepted by the plain `j` scroll-down case before reaching the branch that handled it.
- `i` (invert tag) could skip an extra entry when untagging the current item in tagged-only view, because it advanced the cursor by comparing against the unfiltered entry count instead of the filtered one that `t`/`u` already used correctly. Extracted the shared, correct logic into `advanceSelectionAfterTagChange()` so the three call sites can't drift again.
- Tree pane no longer steals keyboard focus back from the file pane on every UI refresh (`setFocused(false)` was unconditionally calling `.focus()`).
- Viewer tab-size toggle (`t`) now actually re-expands tab characters instead of only updating the hint label.
- Tree node expand/collapse (`*`) no longer double-refreshes with stale data while an async expand is still in flight.
- Statistics pane now formats byte counts with compact units (K/M/G) instead of raw byte counts.
- `\` (and any other jump that skips intermediate directories, e.g. exiting branch/showall mode) no longer leaves the tree pane's highlighted row out of sync with the file pane's current directory.
- `tsc --noEmit` now passes cleanly (added a typed shim for neo-blessed's missing declarations).
- Corrected stale tool-fallback claims, a stale test count, and lingering `dust` references in `CLAUDE.md`/`README.md`/`ARCHITECTURE.md`/`TODO.md` that no longer matched the code.

## [0.1.0] - 2026-05-15

### Added

- Initial public pre-release of XTreeJS core functionality.
- Two-pane terminal UI with tree and file panes.
- Viewer mode with search/hex/wrap/follow support.
- Tagging, filespec filtering, recursive listing modes, and pattern rename.
- GitHub Actions CI and tag-driven release workflow.
- `ROADMAP.md` for outcome-based planning.
- `CONTRIBUTING.md`, `SECURITY.md`, and GitHub issue templates.
- Local release metadata checks and changelog-driven release note generation.

### Changed

- External editor flow now resumes the TUI instead of exiting the app process.
- CI pins Bun to `1.3.8` and uses `bun install --frozen-lockfile`.
- Release workflow runs tests, validates tag/version/changelog consistency, and uses the matching `CHANGELOG.md` entry as the GitHub Release body.
- GitHub Releases for `v0.x` tags are marked as prereleases.
- README reflects a Bun-first workflow and explicit release contract.

### Fixed

- Tagged-only view selection now targets the visible filtered entry instead of the same index in the unfiltered file list.
- Multi-file move now preflights destination conflicts before mutating sources.
- Rename now rejects path-like names so it cannot move files outside the current directory.

### Security

- `delete` and `prune` now require the `trash` CLI and do not fall back to destructive removal.

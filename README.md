# XTreeJS

[![CI](https://github.com/jose-m-hernandez/XTreeJS/actions/workflows/ci.yml/badge.svg)](https://github.com/jose-m-hernandez/XTreeJS/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**The classic DOS file manager XTree, rebuilt for today's terminal.** A directory tree on the left, the files on the right, one key per command, and a delete that always goes to the trash. Written in TypeScript on Bun.

<p align="center">
  <img src="docs/screen-tree.svg" alt="XTreeJS in a terminal: the demo project's directory tree with file counts and sizes on the left, its files with sizes and dates below, and a statistics pane on the right" width="820">
</p>

```bash
git clone https://github.com/jose-m-hernandez/XTreeJS.git && cd XTreeJS
bun install
bun run demo                                              # builds a made-up project in /tmp/xtreejs-demo
bun run src/index.ts /tmp/xtreejs-demo/projects/pixel-garden
```

Press `?` for help and `q` to quit. Every screenshot on this page is that demo, rendered by `bun run screenshots`.

## Why XTree

In 1985, XTree made a whole disk visible on one screen: you could see where everything was, tag files from anywhere in the tree, and act on all of them with a single key. Nothing since has been quite as direct.

This project is also personal. My father, Henry Hernandez, co-founded Executive Systems Inc., the company that built the original XTree. XTreeJS is a working tribute to it, built for daily use and for the joy of programming.

<p align="center">
  <img src="https://upload.wikimedia.org/wikipedia/en/thumb/4/4c/Xtreegold-3.0.png/330px-Xtreegold-3.0.png" alt="XTreeGold 3.0, the original, running under DOS" width="360"><br>
  <em>The original: XTreeGold 3.0, via <a href="https://en.wikipedia.org/wiki/XTree">Wikipedia</a>.</em>
</p>

## What it does

**Browse with one hand on the keyboard.** Arrow keys or `h` `j` `k` `l` move, `Enter` opens, `Tab` switches between tree and files. The tree shows each directory's file count and size. In the file list `s` cycles the sort (name, extension, date, size); in the tree `s` is Showall, which lists every matching file below the root. `f` filters by filespec (`*.ts *.md`), and `Shift`+letter jumps to the next name that starts with it.

**Tag files, then act on them at once.** `t` tags, `T` tags everything shown, `+` tags by pattern, `Ctrl+T` tags across the whole tree, and `b` lists every file below the current directory so you can tag across folders. Then one key copies (`F5`), moves (`F6`) or deletes (`F7`) the tagged files in the list you are looking at, so use `b` to act across folders. `Ctrl+N` renames every tagged file by pattern (`*.txt` to `*.md`), wherever it is.

<p align="center">
  <img src="docs/screen-tagged.svg" alt="The src directory's files with three of them tagged with an asterisk, and the statistics pane counting 3 tagged files" width="820">
</p>

**Look inside without leaving.** `F3` or `v` opens the viewer: search (`s`), hex (`h`), wrap (`w`), follow a growing log (`f`), and gather lines to the clipboard (`g`, macOS). With [bat](https://github.com/sharkdp/bat) installed you get syntax highlighting, and with [chafa](https://hpjansson.org/chafa/) images render as terminal art. `e` opens the file in your `$EDITOR` and comes back when you close it.

<p align="center">
  <img src="docs/screen-viewer.svg" alt="The viewer showing garden.ts with line numbers, and the viewer's key hints along the bottom" width="820">
</p>

**Find out whether an old copy is safe to delete.** `xtree dedupe compare` hashes two trees and tells you whether the first is a redundant subset of the second, ignoring `.DS_Store`, `._*` and `Thumbs.db` noise files (a folder or symlink with such a name is not ignored). On the demo's two backups:

```text
$ xtree dedupe compare pixel-garden-2025-06 pixel-garden-2025-09
pixel-garden-2025-06  vs  pixel-garden-2025-09
  identical: 21
  only in pixel-garden-2025-06: 0
  only in pixel-garden-2025-09: 1
    levels/greenhouse.json
  conflicts (same path, different content): 0

pixel-garden-2025-06 is a redundant subset of pixel-garden-2025-09 -- safe to discard pixel-garden-2025-06.
```

It exits 0 when the first tree is safe to discard and 1 when it is not, so it works in scripts. Symlinks and special files are not compared, so a first tree that holds any is listed with them and never called safe. Two folders that are the same one (also through a symlink), or where one holds the other, are refused with status 2. `xtree dedupe merge <dest> <src> <src>...` merges trees, keeping one copy of each identical file and every version of a file that differs; it refuses overlapping folders the same way, copies empty folders, and lists any symlinks and special files it did not copy and exits 1. It never writes through a symlink already in the destination: it lists that and exits 1. In the app, `Ctrl+D` on a directory runs the same comparison, read-only.

## Safe by default

A file manager earns trust by never surprising you. These hold everywhere, and each one has tests:

- **Delete and prune use your system trash.** With no `trash` command installed they refuse to run; there is no fallback to a permanent delete. Prune asks twice.
- **Nothing is silently replaced.** Copy asks before replacing anything at the destination, and says when a folder of the same name will be merged into rather than replaced. A yes covers only what was there when it asked, including what was inside a folder to be merged. Copy and move refuse two items whose names differ only in letter case. Move, rename and pattern rename refuse to land on a name that exists, and a pattern rename that would give two files the same name renames neither. `dedupe merge` never overwrites a file already in the destination.
- **Names are data.** A file called `{bold}x.txt` is shown as exactly that, never read as screen markup.

## Keys

The most used ones. Press `?` in the app for the full list for the pane you are in, or `F10` for a one-screen card.

| Key | Action | Key | Action |
|---|---|---|---|
| `Tab` | Switch tree / files | `F3` `v` | View file |
| `Enter` | Open directory | `F4` `e` | Edit in `$EDITOR` |
| `+` `-` `*` | Expand, collapse, toggle (tree) | `F5` `c` | Copy |
| `\` | Jump to the tree's root | `F6` `m` | Move (`m` in the file list) |
| `t` `u` | Tag, untag | `F7` `d` | Delete to trash |
| `T` `U` | Tag all, untag all | `F8` | Prune a directory to trash |
| `+` `-` | Tag, untag by pattern (file list) | `n` `r` | Rename |
| `Ctrl+T` | Tag every file in the tree | `Ctrl+N` | Rename tagged files by pattern |
| `Ctrl+G` | Show only tagged files | `a` | Attributes and `chmod` |
| `s` `S` | Sort order (in the tree, `s` is Showall), sort direction | `m` | New directory (in the tree) |
| `f` | Filespec filter | `b` | Branch: every file below here |
| `Shift`+letter | Jump to a name | `?` `F1` | Help |
| `Ctrl+D` | Compare two directories | `q` | Quit |

## Install

You need [Bun](https://bun.sh) 1.3.8 or newer and a UTF-8 terminal. XTreeJS is checked by hand on macOS; the test suite runs on Linux in CI.

```bash
git clone https://github.com/jose-m-hernandez/XTreeJS.git
cd XTreeJS
bun install
bun link            # puts an `xtree` command in ~/.bun/bin
xtree ~/Documents   # or plain `xtree` for the current directory
```

If your shell can't find `xtree`, add `export PATH="$HOME/.bun/bin:$PATH"` to your shell profile. `bun unlink` removes it. `xtree --help` lists the command-line forms.

### Optional tools

XTreeJS uses these when they are on your `PATH` and works without them. On macOS: `brew install trash bat rsync duf chafa`. On Debian or Ubuntu: `apt install trash-cli bat rsync duf chafa` (Debian's `batcat` name is found automatically).

| Tool | Used for | Without it |
|---|---|---|
| `trash` | Delete and prune | Delete and prune refuse to run |
| `bat` | Syntax highlighting in the viewer | Plain text |
| `rsync` | Copy, and moves across disks | A built-in copy |
| `duf` | Disk size and free space | `df -h` |
| `chafa` | Image preview in the viewer | A file-info page |

## How it's built

About 5,500 lines of TypeScript, with one runtime dependency: [neo-blessed](https://github.com/embarklabs/neo-blessed), the terminal widget library. A few choices worth knowing about:

- **One key router.** Every keystroke goes through a single listener with a stack of modal layers (viewer, prompts, help) and then a keymap that is a data table. A modal consumes the key that closes it, so `q` closes the viewer without also quitting the app.
- **The viewer is a model plus a renderer.** Tab expansion and wrapping are cached, and hex lines are built only when on screen, so a scroll costs the height of the window, not the length of the file.
- **Stale work is dropped.** Each directory load carries a generation number, and a slow load that was overtaken never replaces the newer listing.
- **Tests drive the real UI.** Most of the 500-plus tests run the real key handling on an in-memory terminal, including a parity test that presses every bound key in each pane and checks exactly what happened.

[ARCHITECTURE.md](ARCHITECTURE.md) walks through the layers and the reasons behind them.

## Develop

```bash
bun test              # the test suite
bun run typecheck     # tsc --noEmit
bun run demo          # rebuild the demo tree in /tmp/xtreejs-demo
bun run screenshots   # re-render docs/screen-*.svg from the demo
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the workflow and release steps, [AGENTS.md](AGENTS.md) is the guide for coding agents, [CHANGELOG.md](CHANGELOG.md) lists what changed, and [TODO.md](TODO.md) tracks the XTree features still to build. Contributions are welcome, especially testing on real systems.

## Limits

- Pre-1.0 (current release `v0.1.1`), so expect rough edges.
- macOS and Linux only; Windows is not built or tested.
- No mouse, by design.
- Copy and move do not carry extended attributes (macOS Finder tags and comments, Linux `user.*` attributes); Bun has no built-in way to read them. A move to another disk copies first and then deletes the source, so those attributes are lost with it.
- The tree starts at the volume root and probes every subdirectory it shows, so opening a directory with tens of thousands of subdirectories is slow. [TODO.md](TODO.md) lists the other known limitations.

## License

MIT. See [LICENSE](LICENSE).

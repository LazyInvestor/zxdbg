# Changelog

Notable changes to **zxdbg**. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
versions follow [Semantic Versioning](https://semver.org/). The Russian version is [CHANGELOG.ru.md](CHANGELOG.ru.md).

* `MAJOR` — incompatible changes of the UI, project format (`*.zxdbg.json`) or the server API;
* `MINOR` — new views, formats, machine models, console commands;
* `PATCH` — fixes.

The version is stored in three places and checked by `bash test/run.sh`:
the `VERSION` file, `js/version.js` (shown in the toolbar and the Help window) and the `## [X.Y.Z]` heading below.

## [1.0.1] — 2026-12-19

### Fixed

- **The PC button** of the disassembler window with the machine stopped silently switched following off and did not go
  anywhere — and after that breakpoints stopped moving the listing. Now: stopped — the listing goes to the PC (the
  row a third from the top, it flashes; works in the Source mode too); running — the button turns following on and off
  as before, `Shift+click` toggles following in any state.
- **Where the listing stops.** When the machine stops after free running (a breakpoint, a pause, a watchpoint), the
  PC row is always placed on the same line — a third from the top — and flashes, instead of staying wherever it
  happened to be visible. While stepping the listing does not move until the PC comes within 2–3 rows of the edge
  (it was 1–2).

## [1.0.0] — 2026-12-19

First public release. Before it the whole code base went through a review; the fixes are listed here.

### Added

- **English interface.** A RU/EN button in the toolbar switches the language on the fly (windows keep their
  position and mode); the choice is stored in the settings. Translated: toolbar, status bar, window titles,
  menus, context menus, tooltips, console help and replies of the worker, the help window, the AI system prompt.
  Strings in the code stay Russian inside `T('…')`, the dictionary is `js/lang/en.js`;
  `node tools/i18n.mjs scan | wrap | gen | merge | check` maintains it (`check` is part of the tests and CI).
- **Versions.** `VERSION`, `js/version.js`, the version label next to the logo and in the Help window, this changelog
  and `CHANGELOG.ru.md`. The test runner fails if the three sources disagree.
- **Test suite without external dependencies.** `bash test/run.sh` runs 15 Node test files, the server test
  (`test/server_test.py`), the i18n check, `node --check` of every module and the version check. Everything is
  based on the repository's own fixture `test/fixtures/zxtest.asm` (128K program with IM 2, bank switching,
  AY music and data tables; assembled binaries are committed). ROM images are not needed: tests that want a real
  ROM (`rom/48.rom`, `rom/128.rom`, `$ZXDBG_ROM48`/`$ZXDBG_ROM128`) are skipped without them; `ZXDBG_NO_ROM=1`
  forces the synthetic ROM.
- **Model is chosen by the snapshot**, as Fuse and ZEsarUX do: a 48K `.sna` switches to Spectrum 48K,
  a 128K `.sna` loaded on a 48K model switches to 128K, `.z80` — by its header. The model stops following
  snapshots as soon as you pick one yourself (toolbar or the `machine` console command).
- **Console:** `bpc` (delete all breakpoints) — it was listed in the help but not implemented.
- **Listing:** a data line ending with `...` in a sjasmplus listing (`ds 257, 0`, long `db` lists) marks the whole
  run as data up to the next line with bytes, not only the first three bytes.
- Repository files: README in English and Russian with screenshots, `examples/rainbow`, LICENSE (MIT),
  CI workflow (GitHub Actions), `package.json` scripts (`npm test`, `npm run check`).

### Fixed

**Z80 core**

- IM 2: the high byte of the vector was read inside the same 256-byte page. It must come from `vec + 1` with the
  carry into the next page — that is why a 257-byte vector table is needed on real hardware.

**Disassembler and analysis**

- Lines of a sjasmplus listing written as `LABEL   mnemonic` (the label in its own column, no colon) were taken for
  data: the entry point of a program turned into `db $F3, $31…`. The mnemonic is now looked for in the first or
  the second word.
- `jp (ix)` / `jp (iy)` without a displacement do not exist (`DDCB d E9` is `set 5,(ix+d),c`): the built-in
  assembler rejects them with a message.
- Register effects: `ld hl,nn`, `ld ix,nn`, `ld bc,(nn)` and the like define the register pair (HL was listed as
  an *input* of every function that starts with `ld hl,nn`); `(hl)` as an 8-bit operand reads H and L; `add`,
  `adc`, `sbc` with an 8-bit operand read A; a register that a function only pushes and pops is not an input
  unless it is also read.
- The list of functions used physical addresses instead of the addresses in the current window map.
- Bank inference for listing lines: the last page that matched in a window is tried first (zeros and short lines
  match in many banks); one-byte lines from `DUP` are matched together with the following bytes; a comment after a
  label is not part of the line.
- The last ~20 rows of the listing could not be scrolled to (the scroll spacer subtracted the window height).

**Debugger and worker**

- `bpc` in the console answered «unknown command».
- `debug`, `session` and other tests used the author's private files; now everything runs on the fixture.

**Server**

- Errors of `POST /api/*` are answered with JSON instead of a 500 page (the page crashed on non-ASCII text).
- Requests with a foreign `Host` header are refused (403): the server is local-only and serves the project folder.
- `/api/ai/models` does not accept the API key from the query string (only from the POST body or environment);
  keys never get into the log.
- `/api/write` without `--writable` answers 404/JSON instead of 500. ROM images inside the project root are served
  through `/files/`, outside it — through `/abs/` (`.rom` only).

**Interface**

- Switching the language crashed on a missing import (`hideTip`) and stopped half-way; window titles kept the
  startup language (class fields are evaluated once) — now they are re-evaluated; the disassembler window keeps
  its position when windows are re-created (the selected row is stored in the layout).
- Layout at 1440 px wide: the page had a horizontal strip, toolbar buttons were clipped. Now the toolbar hides
  labels step by step and scrolls as a last resort; the «go to» list is positioned relative to the field.
- Registers: the ASCII card and the «PC is here» mark at the end of a page; `&` and `<` in the character card are
  escaped. Memory search: a broken inline style with a selected AY register. Files: escaping of file names.
- The toolbar adapts after web fonts load (the label widths change).

**Example**

- `examples/rainbow/build/rainbow.sna` was built with a wrong 27-byte header and without PC on the stack
  (a 48K `.sna` has no PC field: the program counter must be pushed at SP). «Run» started from `$0000` in ROM.
  `mksna.py` is fixed, the snapshot is rebuilt, and the tape test now checks that the example really runs
  both from the tape and from the snapshot.

[1.0.1]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.0.1
[1.0.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.0.0

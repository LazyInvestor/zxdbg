# zxdbg — ZX Spectrum disassembler and debugger in the browser

[![CI](https://github.com/LazyInvestor/zxdbg/actions/workflows/ci.yml/badge.svg)](https://github.com/LazyInvestor/zxdbg/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-1.17.0-blue)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**[Русская версия этого файла](README.ru.md)**

zxdbg is a disassembler, an emulator and a debugger of the Z80 with **reverse debugging** (time travel),
a window system, an annotation project and an AI assistant — for the **ZX Spectrum 48K, 128K, +2,
Pentagon 128/512/1024, Scorpion ZS-256, +2A/+3**. Everything is computed locally in your browser:
the Z80 core, the machine and the debugger engine run in a Web Worker, the interface is a plain page.
No build step and no dependencies: the only thing you need is Python 3 for the static server.

![zxdbg: the rainbow example stopped at a breakpoint in `delay`](docs/img/main-en.png)

## Contents

* [Quick start](#quick-start)
* [Opening a file: the preparation wizard](#opening-a-file-the-preparation-wizard)
* [What is loaded, the entry point and the session](#what-is-loaded-the-entry-point-and-the-session)
* [Interface language](#interface-language)
* [Windows and layouts](#windows-and-layouts)
* [Disassembler](#disassembler)
* [Debugging](#debugging)
* [Machine screen and keyboard](#machine-screen-and-keyboard)
* [Booting from a disk](#booting-from-a-disk)
* [Formats](#formats)
* [Working with SkoolKit](#working-with-skoolkit)
* [Annotation project](#annotation-project)
* [AI assistant](#ai-assistant)
* [Machine models](#machine-models)
* [Examples](#examples)
* [Tests](#tests)
* [Project layout](#project-layout)
* [Versions](#versions)
* [Limitations](#limitations)
* [License and credits](#license-and-credits)

## Quick start

Requirements: **Python 3.8+** and a browser. Node.js is needed only for the tests.

```sh
git clone https://github.com/LazyInvestor/zxdbg.git
cd zxdbg
./run.sh path/to/program.sna            # the snapshot + same-named .sym/.lst, opens the browser
./run.sh                                # without a snapshot: just open the page and drop files on it
./run.sh stop                           # stop the background server
```

Options of `run.sh`:

```sh
./run.sh [file.sna|file.z80] [--sym f.sym] [--lst f.lst] [--root DIR] [--port N]
                           [--rom [ID:]file.rom] [--fg] [--no-browser]
```

* `--root DIR` — the working folder whose files the «Files and media» window shows (default: the current
  directory). The server serves it read-only and listens on `127.0.0.1` only.
* `.sym`/`.lst` are picked up by the name of the snapshot: `demo.sna` → `demo.sym`, `demo.lst`; for
  `name_part.sna` the shared `name.sym`/`name.lst` are tried as well.
* `--rom [ID:]file.rom` — add a ROM image (can be repeated), see [Machine models](#machine-models).
* The port can also be set with `ZXDBG_PORT`. The log is `/tmp/zxdbg-<port>.log`.
* `Ctrl+O` or drag-and-drop opens files; `?sna=path&sym=path&lst=path` in the URL loads them at start.
  A snapshot, tape, disk, ROM image or binary first opens the [preparation wizard](#opening-a-file-the-preparation-wizard);
  a snapshot given to `run.sh` or loaded by a link opens directly.
* When the snapshot on disk is rebuilt, it reloads by itself.
* Updated zxdbg (a pull, a new release) — reload the open tab (⌘R): the server sends its files without caching, but the
  tab keeps running the code it loaded before. When the server already serves another version, zxdbg offers the reload
  itself — a toast with the *Reload* button.

Or start the server directly:

```sh
python3 server.py --port 8765 --root . --sna build/demo.sna --sym build/demo.sym --lst build/demo.lst \
                  --rom 48:rom/48.rom --rom trdos:rom/trdos.rom --writable
```

`--writable` enables `POST /api/write` (saving snapshots and exports into the project folder);
without it nothing is ever written to disk.

### ROM images

ROM images are not part of the repository. zxdbg looks for them in the `rom/` folder of the project, next to
`server.py`, one level above, and in the usual ZEsarUX folders (`~/.zesarux/roms`, `/usr/share/zesarux/roms`,
`/Applications/ZEsarUX.app/…`), or takes them from `--rom`:

| file            | size | used by                              |
|-----------------|------|--------------------------------------|
| `rom/48.rom`    | 16K  | Spectrum 48K; ROM 0 of Pentagon and Scorpion; ROM 0 and 2 of +2A/+3 |
| `rom/128.rom`   | 32K  | Spectrum 128K and +2: two 16K halves — page 0 is the 128K editor, page 1 is 48K BASIC; ROM 1 of Pentagon and Scorpion |
| `rom/trdos.rom` | 16K  | TR-DOS 5.03: switched on by the `$3D00` window and by a disk boot |
| `rom/pentagon.rom` | 32K | Pentagon: its own 128K editor and 48K BASIC (the ZEsarUX file name) |
| `rom/p2a40.rom` (also `plus3.rom`, `p2a41.rom`, `p2f.rom`, `p2s.rom`) | 64K or 32K | Spectrum +2A/+3: +3 BASIC, +3DOS and its own 48K BASIC |
| `rom/3dos.rom`, `rom/3basic.rom` | 16K each | Spectrum +2A/+3: separate files instead of the whole image |
| `rom/scorp-svc.rom` | 16K | Scorpion ZS-256 service ROM       |

Images that are not found are replaced: 48K BASIC is the second half of `128.rom`, for +3 and Scorpion the
128K editor is used; the status bar reports it. Whole images are split into ROM pages the way the hardware
sees them, so the +2A/+3 and Pentagon models run their own ROMs as soon as ZEsarUX is installed.

ROM pages have built-in labels: for 48K BASIC the traditional names from *The Complete Spectrum ROM
Disassembly* (SkoolKit spelling), for the 128K editor page the names from Matthew Wilson's *Spectrum 128 ROM 0
Disassembly*, including the editor's workspace variables at `$5B00–$5BFF`. A label is shown only where the first
bytes of the page are the same as in the reference ROM, so no foreign names appear on TR-DOS, +3DOS or a custom
ROM. The NMI request pages in TR-DOS on the Pentagon (its `$0066` handler shows the TR-DOS menu) and the service
ROM on the Scorpion, where the request waits for the first opcode fetch from RAM, as on the real machine.

## Opening a file: the preparation wizard

A snapshot, a tape, a disk, a ROM image or a binary file have choices to make — which machine, load or only
insert, where in memory — and work to do right after loading. Instead of deciding silently, zxdbg asks: dropping
a file on the window, `Ctrl+O` or a click in the file tree opens the **preparation wizard** in three steps.
Labels, listings, code maps and projects have nothing to choose, they open as before.

![Preparation wizard, step 1: the file, what to do with it and the machine model](docs/img/wizard-en.png)

**1. File and machine.** The file card tells what is known about the file: PC and the model for a snapshot, blocks
and headers for a tape, the catalogue for a disk, the slot for a ROM. Next to it — what to do with it: load the
tape (`LOAD ""` is typed for you) or only insert it; boot from the disk or put one CODE file into memory; which
neighbouring `.sym`/`.lst` go with the snapshot; the ROM slot and whether to restart the machine; the address and
the bank for a binary (`$8000`, `2:$c000`, a label name) and whether to treat it as code. On the right — the
machine model as a list of cards: RAM size, the state of its ROMs («ROM ok», a stand-in, «missing: …»), the disk
controller. The model that suits the file is selected by default; a model that can't handle the file says so
under its name.

**2. Preparation** — what to do after loading; the plan on the right is rebuilt as you tick the boxes.

![Step 2: what to do after loading, and the plan](docs/img/wizard-prep-en.png)

* **Disassembly** — code and data, cross-references, functions across all banks, heuristic names (on by default);
* **Run N frames and stop** — execution gets into the code map, so the analysis sees what really runs; for a tape
  that loads it is «wait for the end of the tape and stop the machine» instead;
* **AI** — analyse the functions (the start bank of the program or all banks, with a limit on the number of
  requests); off by default and disabled until a model is chosen in the «AI» window; what is already analysed is skipped;
* **Open windows** — «Functions» by default, plus the screen, BASIC, the pseudocode of the function at PC, hot spots.

**3. Run.** The plan is executed step by step with the result of each step (PC after the load, the number of
functions, AI progress); an error stops the rest, «Stop» interrupts a long step, and `Esc` doesn't close the
window while it runs. When the AI step does not start (no model chosen, nothing to analyse in the bank, everything
already analysed), its row turns red and names the reason — the other steps still run; the analysis log is shown
under the rows.

![Step 3: the plan executed](docs/img/wizard-run-en.png)

`Enter` goes to the next step, `Esc` cancels. «Don't ask again for» remembers the answer per file kind (snapshots,
tapes, disks, ROMs, binaries) — such files then open in one go, as before; **File → Open with options…** (also in
the command palette and in the context menu of the file tree) shows the wizard regardless, and the Settings have
the wizard switch and the reset of the remembered answers.

When the plan stops the machine (the end of a tape, a run of N frames), the result gets **«Run the machine»**: it
starts the machine and focuses the screen, so the keyboard goes to it — see [Machine screen and keyboard](#machine-screen-and-keyboard).

**Tapes: what was loaded where.** zxdbg follows the machine reading the tape. Every block that the ROM's `LOAD` has
written to memory is marked in the «Files and media → Tape» panel with the bank and the address it went to
(`→ 2:$8000` — a click shows it in the disassembler); headers get a «read» mark. When the tape has run to the end,
the wizard reports what was read and where the machine is — running the program's code, at the BASIC prompt, or the
BASIC error the program ended with — and opens the disassembler at the program's entry point: the PC when it is in
the code, otherwise the first `USR` address, otherwise the first code block.

![Step 3 for a tape: what was read, where the machine is, the entry point](docs/img/wizard-tape-en.png)

Many demos are **multi-part tapes**: a BASIC loader brings in the first part, it returns to BASIC, and the next
parts are loaded from their own headers. If a tape has more than one header, step 1 gets the «load from block»
list — choose the part. Later, the ▶ button next to a header in the Tape panel resets the machine, types `LOAD ""`
and starts the tape from that block.

## What is loaded, the entry point and the session

**Is anything loaded?** The status bar always says so. «Nothing loaded» — the memory is empty, no file has been
opened yet; a click on the pill opens a file. «loaded: rainbow.sna» — the program is in the memory; the tooltip
tells what exactly (a snapshot, a tape with the blocks it has read, a disk, a binary) and where its entry point
is. The same chip «nothing loaded — open a file» sits in the corner of the *Screen* window, and the disassembler,
instead of bare zeros, shows the note «The machine's memory is empty — nothing is loaded» with the *Open file…*
button. A reset of the machine does not unload the program.

![Nothing loaded: the pill in the status bar, the chip on the screen and the note in the disassembler](docs/img/loaded-en.png)

**The entry point.** After a file is loaded the disassembler opens where the program starts, not at `$0000`:
the PC of a snapshot — or the first instruction the machine executes in RAM, when the PC is in ROM; for a tape
the address of the first `USR`, otherwise the first code block; for a boot from a disk the `boot` file, otherwise
the first instruction in RAM; for a file loaded from a disk the place it was written to; for a binary the address
it was loaded at. The pill «loaded: …» shows the entry point in its tooltip; a click on it returns the
disassembler there.

**The session survives a page reload.** The machine lives in a Web Worker and used to begin from scratch with
every reload of the page. Now, after every stop — and every 1.5 seconds while the machine runs — the state of the
machine (memory, registers, ports), what is loaded and the entry point, the bytes of the tape and of the disk
image (as they are now, with what the program has written), breakpoints, watchpoints, port breakpoints and the
symbols of the snapshot are stored in the IndexedDB storage of the browser (one record: `zxdbg` → `session` →
`last`). The next time the page opens, the session returns as it was — «session restored: rainbow.sna · entry
point 2:8000» — and the disassembler opens at the entry point. A link with `?sna=` or `run.sh file.sna` opens
that file instead of the saved session. *Settings → Restore the session after a page reload* turns it off (the
saved session is deleted at once); in the private mode of a browser, or when the storage is unavailable, nothing
is stored and zxdbg starts with an empty machine. **File → New session (clear memory)…** starts from scratch:
the RAM is cleared, the tape and the disk are ejected, breakpoints are removed; labels and comments stay in the
project.

## Interface language

The interface is **Russian or English**. The `RU`/`EN` button at the right end of the toolbar (or
*Settings → Interface language*) switches it on the fly: windows are re-created in the new language and keep
their position, the machine and the debugger are not interrupted. The choice is stored in the browser.
Console replies, tooltips, window titles, the help window and the AI prompt are translated as well.

![Disassembler layout: block graph and the function list (Russian interface)](docs/img/analysis-ru.png)

All strings in the code are written in Russian inside `T('…')`; the English dictionary is `js/lang/en.js`.
`node tools/i18n.mjs check` (part of the tests and CI) fails if a string is not wrapped or not translated.

## Windows and layouts

A window manager with a dockable area (a tree of splits) and floating windows.

* Tabs are dragged between panes and out of them (onto the toolbar or the status bar — the window becomes
  floating), splitters are resizable, *Window →* opens any view, right-click on a tab gives *Floating window*,
  *Close*, *Close others*.
* Layouts: **Debug** (default: disassembler and console on the left, screen, registers and stack on the right),
  **Disassembler** (listing, functions, pseudocode, AI assistant, source), **Audit** (hot spots, memory map,
  trace, dump, search, journal) — and any of your own; they are remembered.
* Opacity of the active window and of floating windows: the contrast button in the toolbar; dragging a window
  by its tab makes it semi-transparent.
* `Ctrl+K` — the command palette (windows, layouts, themes, export, run/pause, steps…).
* Right-click opens the context menu of the area (disassembler rows, the screen, a window tab, a file…).
  The browser menu is disabled everywhere except input fields, text selections and `Alt`+right-click.
* The toolbar adapts to the window width: labels are hidden step by step, then the toolbar scrolls.

Views: Disassembler (several windows, each with its own bank pages), Screen, Registers, Stack, Dump, Journal,
Watches, Breakpoints, Hot spots, Trace, Memory search, Console, Memory map, AY-3-8910, Files and media,
Functions, Pseudocode, Source, AI assistant, BASIC.

![Audit layout: hot spots, memory map, dump and search (English interface)](docs/img/audit-en.png)

## Disassembler

* Go to an address — the field to the right of the window selectors in the disassembler toolbar (and the shared
  «go to» box on the main toolbar): `$8000`, `2:$9500`, `R0:$0D6B`, `T:3D2F` (the TR-DOS ROM), the name of a project
  label, a symbol or a ROM routine (`CLS`, `KEY-SCAN`), an expression (`CLS+3`). While you type, suggestions come
  as a list: `↑`/`↓`, `Enter`. An address without a prefix opens in the bank this window shows now. When not being
  edited, the field shows the address of the selected line. `G` or `Ctrl+G` in the listing go to this field,
  `Ctrl+G` outside the disassembler — to the shared box. A click in the field selects the whole address and typing
  replaces it; an address typed in the Russian keyboard layout is understood (`к0:3ф42` → `R0:3A42`). An address
  inside a collapsed fill expands the fill around the target, so the line is really shown.
* Labels are a separate column before the instruction (its width is the longest label; can be turned off in ⚙,
  then the label stands before the instruction).
* Labels from sjasmplus `.sym`, automatic labels `sub_XXXX`/`loc_XXXX`, user labels (`:`), comments (`;`),
  code/data marks (`C`/`D`/`U`), editing of bytes (`Ctrl+E`), assembling in place (`A`).
* What the analysis did not recognise as code is shown as data: `db` rows of up to 4 bytes (dimmed when the bytes
  are not known to be data either), 4 or more printable characters as text, 16 or more identical bytes as one
  line (`db $00 × 8192`; double-click expands). A data row ends at the start of the nearest known instruction,
  so a table of odd length before a routine does not hide its first commands (in the 128K ROM the three bytes
  on `$3A3F` are followed by the keyboard routine `ld e,$80; ld a,(FRAMES)…` on `$3A42`).
* Modes **Asm / Source / Graph / Pseudocode**: the listing, the source from the sjasmplus listing (click on a
  line → the disassembler goes there and follows the PC), the block graph of a function, pseudocode.
  A `.lst` listing also gives exact code/data: lines with `db`/`dw`/`ds` are data, with mnemonics — code.
* Automatic comments with live values (`[HL=$5C3B] = $1D`, decoding of the `#7FFD`, AY and ULA ports),
  the target of `ret`, the IM 2 vector; xrefs with tooltips; a tooltip with a code preview.
* Jump arrows as in IDA, in the gutter left of the addresses: an unconditional jump is a solid line, a
  conditional one is dashed, the arrowhead stands at the target row; short jumps run closer to the code, long
  ones further away. A target outside the screen leaves a line going up or down. The arrow of a conditional
  jump at the PC is green when it will be taken and pale when not; hovering a row highlights its arrows.
* **Graph mode** («Graph» in the window toolbar or `Shift+G`) — the basic-block graph of a function as in IDA:
  the entry on top, blocks are cards with instructions (the same highlighting, comments, breakpoints, the PC
  and ✓/✗ of the condition), edges are green (the condition is true with the current flags), red (false) and
  blue (an unconditional jump); back edges go along the left margin, a self-loop sits on the right, a jump
  outside the function is a tag with the target address under the block. An overview in the lower right corner,
  zoom with `Ctrl+wheel` / buttons / *fit*, dragging the background scrolls. Double-click on a target goes
  there (into another function — its graph), on a block header opens the block in the listing; `↑/↓` move over
  the graph rows; `;`, `:`, `F9` and the right-click menu work as in the listing. The worker builds the blocks
  from the window map of the disassembler; where the analysis found no function (in ROM, for example), the graph
  is built by following the flow from the nearest suitable label.
* **Functions** — static analysis: the list of functions, prototype, size, calls/callees, registers and ports
  used (`IN`, `OUT`, `MOD`, *preserves*), the map; **Pseudocode** — a lifted representation of the function.
  A click on a list row selects the function (the card below) and takes the disassembler to its start at once.

![Pseudocode of the example's `start` function](docs/img/pseudocode-en.png)

* The **PC** button of the window: with the machine stopped it brings the listing to the PC (the row a third from the
  top, it flashes); while the machine is running it turns following the PC on and off (`Shift+click` — toggle only).
  When the machine stops after free running (a breakpoint, a pause, a watchpoint), the PC row always lands on that
  same line; while stepping the listing stays until the PC comes within 2–3 rows of the edge.
* T-state profiler (XREFS/% TIME, «heat» of rows, top functions), an address minimap.
* `G` — go to: an address (`$80d6`, `2:80d6`), a label, with suggestions; `Alt+←/→` — history; `Enter` —
  follow the jump; `Shift+F10` — run to the line; `Ctrl+P` — pseudocode; `Shift+G` — graph / listing.

## Debugging

| action | keys |
|---|---|
| run / pause | `F5` |
| step into / over / out | `F11` / `F10` / `Shift+F11` (also `F7` / `F8` / `Shift+F8`) |
| to the end of the frame / to the interrupt | `Ctrl+F11` / `Ctrl+F10` |
| step back / back over / back to the previous stop | `Ctrl+B` / `Ctrl+Shift+B` / `Ctrl+R` |
| breakpoint on the line | `F9` (or `B`) |
| run to the line | `Shift+F10` |
| comment / label / bytes / assemble | `;` / `:` / `Ctrl+E` / `A` |
| go to / command palette / AI | `Ctrl+G` / `Ctrl+K` / `Ctrl+I` |
| save SNA / Z80, open files | `Ctrl+S` / `Ctrl+Shift+S`, `Ctrl+O` |
| reset the machine / NMI (the MAGIC button) | `Ctrl+Shift+R` / `Ctrl+Shift+M` |

The journal of executed instructions (the last 131072) and snapshots every 4096 instructions give reverse
debugging: the slider and a click in the **Journal** rewind the machine into the past (the state, memory, screen
and profile are restored deterministically). Breakpoints: by address, with a condition (`a == 3`, `hl > $8000`),
by hit count, logging without stopping; watchpoints on read/write; port breakpoints; run to a raster line
(a click on the screen) with marks on the raster; a trace of memory accesses. Watches are arbitrary expressions
(`(ix+2)`, `peek($bf85)`, `bank`). Speed 10…100 % and MAX (~1900 frames/s).

The **Console** speaks the same commands as the keys (`bp`, `wp`, `watch`, `poke`, `fill`, `find`, `trace`,
`machine`, `slots`…); `help` lists them, `Tab` completes.

**Registers.** On top of the window are the **A** and **F** cards. A: hex, dec, signed, binary and what the
symbol is — `'A'` (ASCII), `©`, 2×2 blocks (128–143), `UDG A…U` (144–164), a BASIC token (`PRINT`, `<=`…,
165–255) or a control code (`ENTER`, `INK`…), next to it the real 8×8 glyph: the font and UDG are taken from the
memory of the machine (`CHARS`, `UDG`), blocks are computed by the ROM formula; if the program has overwritten
the system variables — the standard font of the machine's ROM. F: hex, binary, the eight flags `S Z 5 H 3 P/V N C`
(bits 5 and 3 are not flags but copies of the result), a hint for each and a line that decodes the set ones
(`sign · zero · carry`); a click on a flag toggles it, the hex of A and F is editable. In a narrow window the
fields of the cards wrap by themselves. The **Stack** shows push and pop with an animation while stepping
(into/over/out/back): on `call`/`push` a new row slides in under the header and flashes, the old ones go down;
on `ret`/`pop` the top rows are removed and fade, the rest move up.

## Machine screen and keyboard

The screen is 320×240 with the border and the beam position, scale *fit*/1×/2×/3×, PNG export.

**Keyboard.** Click the screen and type — as in any emulator: while the *Screen* window (or the on-screen keyboard
window) is the focused one, the physical keys go to the machine (a letter = Caps+letter, Shift+letter = a keyword,
digits and signs as on the PC: `+` → SS+K, `"` → SS+P…, arrows = Caps+5…8, `Esc` = BREAK, `Alt` = Symbol Shift;
Ctrl/⌘ stay with the debugger); click another window and they return to the debugger. The chip «keyboard →
machine» in the corner of the screen and the button in the toolbar show the current state; the button keeps the
keyboard on the machine regardless of focus, or turns it off.

**On-screen keyboard.** The key-icon button opens a separate floating window, *Keyboard* — the ZX Spectrum
keyboard as on the case of the Spectrum+. The window can be dragged anywhere in the zxdbg window, its position and
size are remembered, and the size of the window sets the scale of the whole keyboard (by default it
is compact, 485 × 334). These are grey keys with the real legends (taken from the ROM and checked against
ZEsarUX): red Symbol Shift signs on the keys, yellow Extended-mode functions above the letters (`SIN`, `CODE`,
`PEEK`…), red keywords of the K mode below them (`PLOT`, `PRINT`…); above the digits — the colours (`PAPER n`) and
the Caps Shift functions (`EDIT`, `CAPS LOCK`, the arrows ← ↓ ↑ →, `GRAPHICS`, `DELETE`), below — the 128K BASIC
words (`DEF FN`… `FORMAT`). All of it is clickable: hold a key with the mouse, or just click a Symbol Shift sign or
a graphics square on a key, a yellow legend, a colour or an arrow — the machine receives the right combination by
itself (Extended mode and graphics get their preparatory `Caps Shift` + `Symbol Shift` / `Caps Shift` + 9, and
graphics mode is left after the block). `CS` and `SS` latch with a click and stay until the next key; the word
`BREAK` on the `SPACE` key is BREAK. Pressed physical keys light up the same buttons. The window is also in the
*Window* menu, and by its tab it can be docked into a pane. This is how `LOAD ""`, `RUN` and the 128K menu are
typed.

![The on-screen ZX Spectrum keyboard in its own window under the screen: PRINT SIN(3) typed with the mouse — the yellow legend SIN switches Extended mode on by itself](docs/img/keyboard-en.png)

When the machine is stopped, the screen shows the chip «machine stopped · ▶ F5» — a stopped machine doesn't read
the keyboard; the chip's button (or `F5`) starts it. The [preparation wizard](#opening-a-file-the-preparation-wizard)
leaves the machine stopped after a tape or a disk has loaded and offers «Run the machine» at the end. A click on
the picture only focuses the screen; to run until a scanline use Shift+click, Ctrl+click, a double click or the
right-click menu.

When nothing is loaded, the screen also shows the chip «nothing loaded — open a file»: a click opens a file —
see [What is loaded, the entry point and the session](#what-is-loaded-the-entry-point-and-the-session).

## Booting from a disk

Demos and games on a disk start the way they do on a machine with the Beta 128 controller: «Files and media» →
the **Disk** tab → **Boot from disk**. The machine is reset with the TR-DOS ROM paged in, and from there the
real TR-DOS does the work: it reads the catalogue and runs the `boot` file, or shows the catalogue and its `R`
prompt if there is none. The load takes a couple of seconds at full speed; the keys reach the program through
the keyboard-icon button (see «Machine screen and keyboard»). The same choice — «boot from the disk» — is one of
the options of the [preparation wizard](#opening-a-file-the-preparation-wizard) when the disk is opened.

What it needs:

* `trdos.rom` next to the other ROMs (in ZEsarUX: `Contents/Resources/trdos.rom`);
* a model with the controller: Spectrum 48K, 128K, +2, Pentagon or Scorpion — the +2A/+3 has none;
* the 48K BASIC ROM: TR-DOS calls its routines from its window.

If something is missing, the button is disabled and its tooltip (and the toast shown when the disk is inserted)
says what exactly. A `.trd` is inserted as is, a `.scl` is expanded into a 640K TR-DOS image with a catalogue —
the files and their parameters in the list are the same. The disk stays in the drive when the model changes.

Not like the hardware yet: one drive, sector writes stay in memory (the file is not changed), formatting does
nothing, `.fdi` is not opened. A disk is a convenient entry point for debugging: set a breakpoint on an address
from the `boot` file and press «Boot from disk». The TR-DOS code is in the disassembler on its own ROM page
(an address with the `trdos:` prefix, e.g. `trdos:3D8D`): the $3D00–$3DFF window switches this ROM on, and the
first opcode fetched from RAM switches back to whatever port #7FFD has selected.

## Formats

Opens: `.sna` (48/128K), `.z80` (v1/v2/v3), `.szx` (Fuse, Spectaculator, SkoolKit; zlib-compressed RAM pages too), `.tap`, `.tzx`,
`.pzx`, `.trd`, `.scl`, `.pok`, `.rom`, `.bin` (into memory at an address), `.sym`, `.lst` (sjasmplus, with
banks), `.sld`, `.skool` and `.ctl` (SkoolKit), `.ref` (skool2html settings — the pokes are taken from it),
`.map` (code map), `.zxdbg.json` — the annotation project. Everything can be dropped on the window or taken from
the file tree («Files and media»: insert a tape or a disk, play, rewind to a block, load from a tape, boot from a disk). Export: assembler (`.asm`,
everything or one bank), `.skool`, `.ctl`, an HTML disassembly (one self-contained file with a table of contents
and cross-references), the code map `.map`, `.sym`, the whole project. The tape is read by the stock ROM loader
through the EAR bit (pilot, sync pulses, pauses, `BREAK`); a `.pzx` written in the standard way is recognised as
ordinary header and data blocks, so «show listing» works for it too. A `.pzx` recorded at pulse level (how Fuse
writes a tape) is decoded by the shape of the signal into the same blocks, and the archive info (`PZXT`, TZX
`0x32`) is shown in the block list.

**Opening a tape loads it.** On a fresh machine — no snapshot yet, nothing has run — a `.tap`/`.tzx`/`.pzx` that was
dropped on the window or opened through the menu starts loading by itself: the machine is reset, `LOAD ""` is typed on
the emulated keyboard (`J`, `SS+P`, `SS+P`, `Enter` on 48K; on 128K the boot menu already highlights «Tape Loader»,
so `Enter` is enough) and the tape plays from the start. A program saved with a start line runs by itself, as the ROM
does it. While the tape plays the emulation ignores the speed setting: a 17-minute tape takes about twenty seconds;
the status bar shows `⏩` by the tape and «MAX», the tape view counts blocks. When the tape ends or is stopped, the
chosen speed returns. On a machine that has already run, opening a tape only inserts it — the «`LOAD ""`» button in
the tape view does the same from any state (with a reset). Loading needs a real BASIC ROM; if the model has none, the
button says so. To interrupt: «Stop» in the tape view or `BREAK`. What has been read and where it went is tracked
and shown both in the tape view and in the wizard's report — see [Tapes: what was loaded where](#opening-a-file-the-preparation-wizard);
the ▶ button next to a header loads the tape from that block, which is how the next part of a multi-part demo is loaded.

The **BASIC** window lists the program (`PROG…VARS`) and the variables of the snapshot — numbers, strings,
numeric and string arrays, `FOR` loop counters — as `snapinfo --basic` does; «show listing» in the tape and disk
views shows the text of a Program header, of an array or of a TR-DOS BASIC file. A click on a line or a variable
opens it in the disassembler.

![BASIC window: the variables of the snapshot and the same area in the disassembler (English interface)](docs/img/basic-en.png)

## Working with SkoolKit

[SkoolKit](https://skoolkid.github.io/skoolkit/) is a disassembler and a documentation generator for the ZX
Spectrum. zxdbg does not include its code (SkoolKit is GPL-3, zxdbg is MIT): it reads and writes the *formats*,
so the two tools complement each other.

| direction | what | how |
|---|---|---|
| import | `.skool`: blocks, labels, comments, titles, descriptions, register effects `I:`/`O:` | «Files and media», drag-and-drop or `Ctrl+O`. The labels become the labels of the project, comments and code/data marks go to the disassembler, the block descriptions become function cards |
| import | `.ctl`: the control file (`c/b/t/w/s/g…`, sub-blocks `B/C/S/T/W`, `R`, `D`, `N`, `E`, `M`, `@ label=`, `@equ=`, `org`, `bank`) | the same; the lengths of the instructions missing in the file are taken from the memory |
| import | `.ref`: the settings of `skool2html` | only the `[Poke:…]` sections (as POK) |
| import | `.map`: the code map of an emulator | the addresses become code entry points for the analysis: `rzxplay.py`, Fuse, Spud, SpecEmu, Zero (text), Z80 and SpecEmu (binary); ROM addresses are skipped |
| export | `.skool` | *File → Export skool*: all RAM banks (or one) as a valid file for `skool2asm.py` and `skool2html.py` |
| export | `.ctl` | *File → Export ctl*: the current 64K window in the `skool2ctl` format |
| export | `.map` | *File → Export code map* or the *Hot spots* window: the addresses visited by the PC in the `rzxplay.py --map` format — for `sna2ctl.py --map` |

Typical round trips:

```sh
skool2asm.py game.skool > game.asm            # check a file exported from zxdbg
skool2html.py -d game_html game.skool         # the SkoolKit web documentation from the same file
sna2skool.py game.sna > game.skool            # a draft .skool from a snapshot — then import it into zxdbg
sna2ctl.py game.sna --map game.map > game.ctl # a ctl file with the code map exported from zxdbg after a run
```

`.skool` files of other authors are copyrighted works: zxdbg reads them, but they must not be put into this
repository.

## Annotation project

Comments, labels, code/data marks, function and variable names, AI suggestions are stored in **its own
program's project**. A snapshot, tape or disk opened from the server tree gets a `<program file>.zxdbg.json`
next to it (format `zxdbg-annotations/1`, through `POST /api/annotations`); a file dropped on the window, or
work without a server — a record in the browser's localStorage by the program name. What loaded into the
machine gets its own project too: a tape (`LOAD ""`), a disk boot, a binary on an empty machine — edits no
longer go into the previous program's project, and after a page reload the project reopens with the session.
A disk file or a binary written over an already loaded program does not change its project. The status bar
shows which project is open and its state (saved / ● changed / saving… / not saved; «no edits» — there is no
project file on the server yet, it appears after the first edit). The project can be exported and imported.

## AI assistant

The **AI assistant** window (`Ctrl+I`): providers — Ollama or LM Studio (local, by default
`http://127.0.0.1:11434`), OpenAI, Anthropic, OpenRouter, z.ai. Requests go through `/api/ai` of the server;
the key is taken from the settings field (stored only in the browser's localStorage) or from the environment
variables of the server (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `ZAI_API_KEY`) — keys are
never written to disk and never get into the log.

![AI assistant: a program analysed by a local model and the program overview](docs/img/ai-en.png)

* *Analyze the function under the cursor* — the listing, the pseudocode and the call information go to the
  model, the answer (name, purpose, prototype, comments per line, variables) is shown as a card. The cursor may
  stand on any address inside the function; when there is no recognised code at the address — the button
  *Mark as code and analyze*. A function longer than 200 lines is analysed in parts — at the starts of basic
  blocks.
* *PC bank* / *Whole program* — analysis of all found code in every bank: subroutines and the code outside
  subroutines (program start, main loop, handlers), with no hidden limit. Callees are analysed first — by the
  time a caller is analysed its callees are already named, and the model sees those names. Units already
  analysed are skipped, so after *Stop* a new run continues from the same place; *Stop* really stops the
  model — the server closes its connection to Ollama. System code (the 128K editor routines in bank 5) is
  skipped.
* **The progress of the analysis is visible from everywhere**, not only in the *AI assistant* window. The
  indicators light up right after the click: the *AI* button in the toolbar fills with the share done and shows
  “AI 12/87”; the status bar has a chip with the same and with what is being analysed now (click — the AI window
  opens); in the *Functions* window, where the analysis is usually started from, there is a line with *Stop*, the
  current function, the live state of the model (“answering: 214 tokens”, “thinking: 20 s”) and the time left
  estimate, and the function being analysed is highlighted in the list. When it finishes — a result toast with
  *Accept all*; after *Stop* — with *Continue*: the analysis goes on from the unanalysed ones.

![Analysis progress: the AI button in the toolbar, the status bar and the Functions window show how much is done, what is being analysed and how much is left; the log is under the progress line](docs/img/ai-progress-en.png)

* **The analysis log** — line by line, what is going on: which function went to the model, what it answered and
  how long it took, errors in full (“✗ sub_4f: HTTP 404 from the provider: model … not found”). In the *Functions*
  window the log unfolds when the analysis starts (the *Log* button folds and unfolds it); a model error or a
  refusal — “the analysis was not started: no code to analyse in bank 7 — …” — unfold it even when folded, and the
  result toast gets the *Log* button. The same lines are in the *AI assistant* window.

* **What the AI recognised is visible in the *Functions* list.** The suggested name stands in the name column in
  the AI colour, the purpose column shows what the model recognised (hover for the full description); until the
  suggestion is accepted it has the ◌ mark. The list grows as the analysis goes and changes after *Accept*/*Reject*;
  the *AI only* button leaves only what is recognised — in a bank with a thousand functions it is otherwise hard
  to find.

![The Functions list: names and purposes suggested by the AI; ◌ — the suggestion is not accepted yet](docs/img/functions-ai-en.png)

* **Program overview** — when the whole-program analysis finishes, the model writes a continuous overview of
  what the program is and how it is built: start-up, banks, main loop, interrupts, music, graphics. The
  *Program overview* tab in the window, the *Save .md* button; the overview is stored in the project.
* *Accept* / *Reject* / *Ask again* — suggestions are kept in the project until accepted; *Accept all* applies
  them to the disassembler, the function list and the pseudocode.
* Together with the function the model names **entries into the middle of the code and jump targets**: on accept they
  become project labels — `FILL_LOOP` instead of `loc_0129`. A short entry (2–3 instructions) that is really called
  is analysed too, after the ordinary functions.
* Every request carries the facts about the program (what is loaded where, the entry point, the names of the
  functions already analysed in the bank) and a cheat sheet of ZX Spectrum idioms (`out ($fe),a` — border,
  `halt` and a frame, `#7ffd`, AY, `rst $10`). Ollama answers follow a JSON schema; comments that merely
  restate the instruction and “variables” named after registers are filtered out.

The quality depends on the model. A general-purpose local model (llama3.1:8b, 5 GB) is enough for subroutine
names, short descriptions and an overview of a small program; a large local model (Qwen3.8 27B, 19 GB)
recognises the border behind `out ($fe),a`, counters modulo 8 and the purpose of calls. For dense code both a
coder model — e.g. `ollama pull qwen2.5-coder:7b` (the AI window suggests it) — and a large cloud provider do.
An error of one function (a broken answer, a too long request) does not stop the analysis; three errors in a
row do.

Models with reasoning (Qwen3, DeepSeek-R1…) do not answer at once by themselves — they reason for a long
time first. For them the window has the **“Thinking”** switch: off (default) — the answer comes at once; on —
the model reasons before answering. Measured on Qwen3.8 27B (M4 Max), thinking makes a request two to three
times slower; on a simple linear block it adds nothing, on real subroutines — decompression, the main loop
waiting for a frame, bank switching — the descriptions are more accurate and detailed, so it is worth turning
on for a final pass. While a request is running, the status line shows what the model is doing: “thinking:
1 min 20 s” or “answering: 214 tokens”.

## Machine models

| profile | memory | paging | notes |
|---|---|---|---|
| Spectrum 48K | 48K | — | ROM `48.rom` |
| Spectrum 128K / +2 | 128K | #7FFD | ROM `128.rom` (two halves) |
| Pentagon 128/512/1024 | 128K–1M | #7FFD (+extensions) | no contention; `.z80` 512/1024 — only the first 16 banks without `full` |
| Scorpion ZS-256 | 256K | #7FFD + #1FFD | the service ROM is a substitute |
| Spectrum +2A/+3 | 128K | #7FFD + #1FFD | needs `3dos`/`3basic` (+3.rom), otherwise substitutes |

The model is chosen by the snapshot, as Fuse and ZEsarUX do it: a 48K `.sna` opens on the Spectrum 48K, a 128K
`.sna` on a 48K model switches to 128K, `.z80` and `.szx` — by their headers. As soon as you pick a model yourself (the
toolbar or the console command `machine`), snapshots stop changing it.

TR-DOS: every model except the +2A/+3 has the Beta 128 controller — the ROM `trdos.rom` is switched on by the
`$3D00` window (on the 48K the window is wider, `$3C00`), and a disk can be booted from
(see [«Booting from a disk»](#booting-from-a-disk)). Files from `.trd`/`.scl` can also simply be copied into memory.

## Examples

* [`examples/rainbow`](examples/rainbow) — a small self-contained program (no ROM calls): a checkerboard in the
  bitmap, a rainbow of attribute rows, a cycling border. A loop, a subroutine, `HALT`, a port write and a memory
  variable — enough for breakpoints, the stack view, the trace and the block graph. Open
  `examples/rainbow/build/rainbow.sna` in zxdbg, or type `LOAD ""` on a 48K model with a real ROM to load
  `rainbow.tap`. To rebuild: `examples/rainbow/build.sh` (needs sjasmplus and Python 3).
* `test/fixtures/zxtest.asm` — the test fixture: a 128K program with IM 2, bank switching through `FAR_CALL`,
  AY music and data tables. It is what the tests and the Russian screenshots run on.

## Tests

```sh
bash test/run.sh                 # everything: 24 Node test files (incl. fuzzing of the parsers), the server test, i18n check, syntax, version
bash test/run.sh debug z80       # selected test files
```

Without ROM images the suite still passes: the tests that need a real ROM (keyboard, `LOAD ""`, ROM functions,
a disk boot) take it from `rom/48.rom`, `rom/128.rom`, `rom/trdos.rom` (or `$ZXDBG_ROM48`/`$ZXDBG_ROM128`/
`$ZXDBG_ROMTRDOS`, a ZEsarUX installation), otherwise they are skipped. `ZXDBG_NO_ROM=1` forces the synthetic ROM. The fixture binaries are committed, sjasmplus
is needed only to rebuild them (`test/fixtures/build.sh`).

The format readers are also checked against the files written by the tools themselves, when those are available:
with SkoolKit installed (`pip install skoolkit`) its `skool2asm`/`skool2html` must accept the export and its
`write_pzx` and `tap2sna.py` files must read back correctly; with `$ZXDBG_LIBSPECTRUM_TESTS=<dir>` pointing to the
`test/` directory of a [libspectrum](https://github.com/fuse-emulator/libspectrum) clone, the reader of `.szx` is
checked against the snapshots Fuse wrote and against every kind of SZX chunk, and the reader of `.pzx` against
its recordings. Without them these checks are skipped; CI installs both.

Optional, if you have the test vectors:

```sh
node test/fuse_tests.mjs <dir with tests.in / tests.expected>    # Fuse Z80 test vectors
node test/zexall.mjs <zexall.com>                                # ZEXALL
```

The Z80 core passes all **1356 Fuse tests** (`tests.in`/`tests.expected`, including undocumented opcodes,
MEMPTR, the Q flags and interrupts between block iterations) and ZEXALL. The machine was compared with ZEsarUX
13.0 (headless, ZRCP): after loading the 48K ROM and after typing `PRINT 1+2 ⏎` the memory matches ZEsarUX
completely, except the frame counter, the key debounce and the stack.

## Project layout

| file | role |
|---|---|
| `js/z80.js` | Z80 core |
| `js/machine.js` | the machine: memory, ports, screen, AY, tape, SNA/Z80 |
| `js/fdc.js` | the Beta 128 disk controller (WD1793) |
| `js/szx.js` | SZX snapshots |
| `js/profiles.js` | machine models |
| `js/disasm.js` | disassembler / assembler |
| `js/analyze.js`, `js/funcs.js`, `js/lift.js` | static analysis, functions and registers, pseudocode |
| `js/symbols.js` | `.sym` / `.lst` |
| `js/formats.js` | TAP/TZX/PZX tapes, TR-DOS disks, POK, format detection |
| `js/skool.js`, `js/htmlexport.js` | SkoolKit formats (`.skool`, `.ctl`), HTML disassembly |
| `js/basic.js` | the BASIC listing (program and variables) |
| `js/codemap.js` | the code map |
| `js/romfx.js` | register effects of the standard ROM routines |
| `js/expr.js` | expressions (console, assembler, breakpoint conditions) |
| `js/debug.js` | debugger engine |
| `js/openplan.js` | the preparation wizard without DOM: file kinds, the default model, the plan of actions |
| `js/session.js` | all the worker logic (tested in Node) |
| `js/worker.js` | the protocol |
| `js/i18n.js`, `js/lang/en.js` | interface languages |
| `js/ui/` | `wm.js` window manager, `icons.js` Lucide icons, `views/*` the views, `ai.js`, `wizard.js` the preparation wizard, `app.js` the entry point |
| `server.py` | static server + `/api/*` |
| `tools/i18n.mjs` | the translation dictionary tool |
| `test/` | tests and the fixture |
| `examples/rainbow` | the example |

Tooling for translations: `node tools/i18n.mjs scan` (report), `wrap` (wrap new strings in `T()`), `gen`
(rewrite the dictionary by the current strings), `merge f1.json f2.json` (merge translations),
`check` (non-zero exit code for CI).

## Versions

The version is in the `VERSION` file, in `js/version.js` (shown next to the logo and in the Help window) and in
the heading of [CHANGELOG.md](CHANGELOG.md) ([Russian](CHANGELOG.ru.md)); `bash test/run.sh` checks that the
three agree. Versions follow semantic versioning: `MAJOR` for incompatible changes of the interface, the
project format or the server API, `MINOR` for new views, formats, models and commands, `PATCH` for fixes.
Each release gets a `vX.Y.Z` tag.

## Limitations

* The disk controller is a functional model: one drive, writes are not saved to the file, formatting does
  nothing, `.fdi` is not opened. +3 and Scorpion work on substitute ROMs without the native images.
* The AI assistant gives suggestions, not guarantees: check what you accept. A large bank takes long to
  analyse — one request to the model per function.
* Timings of Pentagon/Scorpion follow the Fuse/ZEsarUX documentation but were not verified against hardware.
* SkoolKit is not called from the interface: the commands above are run by hand. SkoolKit macros in `.skool`
  (`#UDG`, `#FONT`, `#MACRO`) turn into plain text.
* Of an `.szx` only the machine is read (registers, ports, AY, RAM); ROM, disk and interface blocks are ignored.
  A `.pzx` with a non-standard turbo loader plays as is, without block names.

## License and credits

The code is licensed under the [MIT License](LICENSE). The bundled [JetBrains Mono](https://www.jetbrains.com/lp/mono/)
font is distributed under the SIL Open Font License 1.1 (`fonts/OFL.txt`); the interface icons are
[Lucide](https://lucide.dev) (ISC), embedded in `js/ui/icons.js`. ROM images of the ZX Spectrum are not included.

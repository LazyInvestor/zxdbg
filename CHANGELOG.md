# Changelog

Notable changes to **zxdbg**. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
versions follow [Semantic Versioning](https://semver.org/). The Russian version is [CHANGELOG.ru.md](CHANGELOG.ru.md).

* `MAJOR` — incompatible changes of the UI, project format (`*.zxdbg.json`) or the server API;
* `MINOR` — new views, formats, machine models, console commands;
* `PATCH` — fixes.

The version is stored in three places and checked by `bash test/run.sh`:
the `VERSION` file, `js/version.js` (shown in the toolbar and the Help window) and the `## [X.Y.Z]` heading below.

## [1.17.1] — 2026-12-27

### Fixed

- **The label column fits the names.** Its width was computed from the user's labels and the symbols only, while the
  column also shows the names proposed by the AI before they are accepted — `INIT_GAME_LOOP_2` was cut to
  `INIT_GAME_LOOP…`. The width is now measured with the real font for every name the column can show: labels, function
  names, symbols, ROM labels, automatic labels.
- **A long comment is shown in full in the tooltip.** The tooltip was a single line up to 520 px wide and the rest went
  off-screen; now the text wraps.

## [1.17.0] — 2026-12-27

Automatic labels (`sub_XXXX`, `loc_XXXX`) disappeared and came back with every new analysis, and in a program that
switches banks the calls from the bank that is not in the windows vanished from the listing of the other banks. The
AI named functions only: jump targets and short entries into shared code stayed `sub_`/`loc_`.

### Fixed

- **Automatic labels no longer alternate.** The label list was built against the previous one and took the old
  automatic labels for names already given — every second analysis dropped them all.
- **Calls from a bank that is not in the windows are remembered.** The core keeps the cross-references of every bank
  from its last analysis (a bank that is not mapped cannot change) and feeds the call and jump targets back as entry
  points: the function list and the labels of a bank no longer depend on which bank is currently at $C000. An outside
  write (a poke, a load) starts that memory afresh.
- Callers from other banks are counted, and code entered by `call` is described to the model as a subroutine.

### Added

- **The AI names entries into the middle of code and jump targets.** The listing given to the model marks them with
  automatic labels; the `labels` of the answer become project labels when the function is accepted — `FILL_LOOP`
  instead of `loc_0129`. The function card shows them.
- A short entry (2–3 instructions) that is really called is analysed too, after the ordinary functions; the prompt
  tells the model about callers from other banks.

## [1.16.1] — 2026-12-26

The annotations of a program loaded from a tape, a disk or a binary file were not saved: the project was tied to
snapshots only. After a tape load the edits kept going into the project of the previous snapshot, and after a page
reload the project of the loaded program was not opened at all — labels, comments and the AI results were gone.

### Fixed

- **A project of its own for every program.** A tape (`LOAD ""`), a disk boot and a binary on an empty machine open
  their own project: a file next to the tape or disk when they are opened from the server tree, otherwise a record in
  the browser storage by the program name. The file appears after the first edit; the status bar shows which project
  is open. A disk file or a binary written over an already loaded program does not change its project.
- **The project returns with the session.** The session record stores which project was open, and after a page reload
  exactly that project opens — including when a tape was loaded after a snapshot or a disk file lies over it.
- **A pending save is not lost when the program changes.** An edit made right before another program loads is saved
  into the project it belongs to; before, the delayed save was cancelled and never scheduled again.
- The project read from the server no longer discards an edit made while it was being read.
- The old shared storage record (where everything without a snapshot went before) is taken by the first program that
  gets its own project and is removed after saving.
- “New session” closes the project: edits in the empty machine no longer go into the project of the previous program.

### Added

- When the browser storage is full, a message says so and how to get a project file on the server; before, the save
  failed silently.

## [1.16.0] — 2026-12-26

The function list in a bank with a thousand “functions” (the screen bank, where the analysis takes data for code)
did not scroll: the table had no scroll container of its own, went under the bottom of the window and was cut off,
the wheel did nothing, and the function card was squeezed to zero.

### Fixed

- **The function list scrolls.** The table sits in its own container with a scrollbar; the header stays on top, the
  function card stays in place. The selected row (selected from the disassembler, from the progress line, from the
  log) comes into view by itself.
- The name of a function in the list is the same the disassembler shows: besides labels and the names suggested by
  the AI — the automatic labels (`loc_…`, `sub_…`); before, there was the anonymous `sub_XXXX` instead.

### Added

- **A notice about a new version.** When the server already serves another version and the tab runs the old code, a
  toast with the *Reload* button appears once a minute. Without it the changes stay invisible: the tab keeps the old
  code until it is reloaded by hand.

## [1.15.0] — 2026-12-26

A file opened through the wizard with the AI step started the analysis on a project that was not loaded yet: the
project file is read from the server in the background, and the wizard did not wait for it. The AI step did not
see the saved results and analysed the same functions again on every opening of the file. And when the analysis
did not start at all (nothing to analyse in the bank, everything already analysed), the wizard showed “✓ 0
analysed”, and the reason was visible only in a toast that flashed by. Now the reason is always in sight, and the
analysis goes line by line.

### Fixed

- **The project is loaded before anything works with it.** Opening a file waits for the project to be read from the
  server: the wizard starts the AI step with the saved results (what is already analysed is skipped), the listing
  has its labels at once. Before, an edit made during the read — for example, a model answer that had time to
  arrive — discarded the loaded project entirely.
- **The AI step of the wizard is honest.** When the analysis is not started, the row is red and names the reason
  (“no code to analyse in bank 7 — …”, “all functions are already analysed in bank 2”), the other steps still run;
  the result is “done, but the AI step was not performed”. The row shows the live progress: “2 of 13 ·
  SET_BORDER_COLOR · errors: 1”.
- The bank for the wizard's AI step is the bank of the program's start, not the one where PC is: after a load PC is
  often in the ROM.

### Added

- **The analysis log** — line by line, what is going on: which function went to the model, what it answered and how
  long it took, errors in full. In the Functions window it unfolds when the analysis starts (the “Log” button folds
  and unfolds it), and a model error or a refusal unfold it even when folded; the last error is also shown in the
  progress line. The result toast after errors or “Stop” gets the “Log” button. In the wizard the log goes under the
  step rows.
- The reasons of a refusal are precise: “no code to analyse in bank 7”, “all 1127 functions are shorter than 4
  instructions”, “already analysed 40, shorter than 4 instructions 900, fragments inside other functions 12, system
  code 3”.

## [1.14.0] — 2026-12-26

In the Functions window a click on a row only selected it — to jump to the function in the disassembler a double
click was needed — and the list did not show what the AI had already recognised: the suggested name was not shown
until accepted, and the purpose came from the list snapshot and lagged behind the project.

### Added

- **A click on a row jumps to the function.** A single click selects the function (the card below) and takes the
  disassembler to its start at once; a double click does the same.
- **What the AI recognised — in the list.** The suggested name stands in the name column in the AI colour, the
  purpose column shows what the model recognised (hover for the full description); until the suggestion is
  accepted it has the ◌ mark. The list reads the data from the project and updates as the analysis goes, right
  after *Accept*/*Reject* and after renaming — without *Refresh*. The filter searches the suggested names and the
  full descriptions too. The footer counts how many functions are recognised and how many of them are not accepted
  yet.
- **The “AI only” button** in the list toolbar: leave only what the AI has already recognised — in a bank with a
  thousand functions it is otherwise hard to find.

### Fixed

- The labels and the listing of the previous program stayed in the core when the new one was loaded without
  `.sym`/`.lst`: the functions of the new program had names from the old symbols in the list and in the listing.
  Now without `.sym`/`.lst` only the built-in (system) labels remain — as in the interface.
- The “loaded …” toast did not report the number of labels and listing lines on the first load and showed the
  previous number on the next one: the `load` reply counted them before they were loaded.

## [1.13.0] — 2026-12-26

The analysis started from the Functions window (“AI: analyze bank”, “AI: all”) ran for minutes without a single
sign: the progress was visible only in the AI assistant window, and only when it was open. Now the progress is
visible from everywhere and from the first second.

### Added

- **Indicators of the analysis progress.** Right after the click the *AI* button in the toolbar fills with the
  share done and shows “AI 12/87”, its icon pulses; a chip appears in the status bar with the same and with what
  is being analysed now (click — the AI window opens).
- **The progress line in the Functions window**: *Stop*, how much is done, which function is being analysed (it is
  highlighted in the list; a click on its name selects it, even when the list is filtered to another bank), what
  the model is doing right now (“answering: 214 tokens”, “thinking: 20 s”) and how much is left. While the
  analysis runs, the start buttons are disabled.
- **Start and finish toasts.** At the start — “analysis started, N code units”. At the end — the result with the
  buttons *Accept all* and *AI window*; after *Stop* — with *Continue* (the analysis goes on from the unanalysed
  ones). The result lives for ten minutes: the analysis takes minutes, and nobody may be watching.

### Fixed

- The time left estimate counted the function being analysed as finished: while the first one was running, it
  showed “1 of 1” and a full bar. Now only the finished ones are counted, and the estimate appears after the first.

## [1.12.0] — 2026-12-26

The on-screen keyboard opened under the screen and stretched to the full width of the window — on a wide screen
it took its lower half. Now it is a separate compact window that can be dragged anywhere.

### Changed

- **The on-screen keyboard is a separate floating window, “Keyboard”.** The key-icon button in the screen toolbar
  opens it next to the screen (below it when it fits, otherwise to the right) and closes it with a second click;
  the button is lit while the window is open. The window can be dragged anywhere; its position and size are remembered. The keyboard no longer takes the space of the screen. The size of the
  window sets the scale of the whole keyboard: by default it is compact (485 × 334), the window can be maximised
  or shrunk. The window is in the *Window* menu too, and by its tab it can be docked into a pane — as before,
  under the screen.
- The pressed keys of the machine are stored apart from the windows (`js/ui/zxkeys.js`): the on-screen keyboard
  can be closed without releasing a held physical key, and vice versa. Building the key matrix is covered by a
  test.
- The keyboard that was open under the screen in the previous version opens by itself as a separate window under
  the screen after the update.

### Added

- Pressed physical keys light up the buttons of the on-screen keyboard.
- While the keyboard window is focused, the physical keyboard goes to the machine — as with the screen focused.
- The title and the footer of the keyboard window say that the machine is stopped and does not read the keyboard
  (F5 to run); a toast says the same on a key click with the machine stopped. The window menu has “Stop the
  machine” and “Run the machine”.

### Fixed

- A latched `Caps Shift` / `Symbol Shift` stayed latched but stopped working when the screen window lost focus;
  now the latch holds until the next key of the on-screen keyboard.
- On the digit keys the red Symbol Shift sign overlapped the digit: a click on the digit could give the sign.

## [1.11.0] — 2026-12-26

Models with reasoning (Qwen3, DeepSeek-R1…) think before answering — minutes without a single line in the
window, and the analysis looked hung. For them there are now a switch and live progress of the answer.

### Added

- **The “Thinking” switch** — for Ollama models that support it (the model list learns them from
  `/api/show`). Off by default: the model answers at once, `think: false` goes to Ollama. On — the model
  reasons before answering. Measured on Qwen3.8 27B: a request takes two to three times longer; on a simple
  linear block the answer does not get more accurate, on real subroutines (decompression, the main loop
  waiting for a frame, bank switching) the descriptions are more accurate and detailed — good for a final pass.
- **Live progress of the answer.** While a request is running, the status line shows what the model is doing:
  “thinking: 1 min 20 s” or “answering: 214 tokens”. Counted by the server while it reads the Ollama stream
  (`GET /api/ai/progress`); the interface asks once a second.
- The model tip: a small general-purpose model is still offered a coder one; a large one (from 12 GB) is
  not — it is already stronger than a small coder model; thinking models are offered to turn on “Thinking”.

### Fixed

- “Analyse whole program”, when there is nothing left to analyse, builds the missing program overview (it was
  deleted, or the loaded project never had one) — before it only said that everything was analysed.
- The AI card starts from the top when its content changes (another function, a rebuilt overview, another
  tab) instead of staying scrolled to the old place.

## [1.10.0] — 2026-12-25

“Analyse whole program” took at most 60 functions, cut the list silently and, on “Stop”, let the model finish
answering the abandoned request; the “ResizeObserver loop…” toast looked like a program error. The analysis is now
one process over all the code — with a plan, continuation after a stop and an overview of the program at the end.

### Added

- **Whole-program analysis as one process.** The plan is built from all functions and the code outside
  subroutines (program start, main loop, handlers): fragments lying entirely inside another unit are not analysed
  twice, system code (the 128K editor routines in bank 5) is skipped, there is no hidden limit any more. Callees
  are analysed first — by the time a caller is analysed its callees are already named, and the model sees those
  names in the listing. Units already analysed are skipped; after “Stop” a new run continues from the same place.
- **Large functions — in parts.** A listing longer than 200 lines is cut at the starts of basic blocks; the first
  part gives the name, purpose and prototype, the others — a note on their role and comments.
- **Program overview.** When the whole-program analysis finishes, the model writes a continuous overview — what
  the program is and how it is built: start-up, banks, main loop, interrupts, music, graphics. The “Program
  overview” tab in the AI window, a “Save .md” button; the overview is stored in the project.
- **Program context in every request**: what is loaded where (tape blocks), the entry point, the names of the
  functions already analysed in the bank, whether the code was executed; code outside subroutines is named by its
  role in the program. A cheat sheet of ZX Spectrum idioms (`out ($fe),a` for the border, `halt` and a frame,
  `#7ffd`, AY, `rst $10`) — a general-purpose local model recognises them far more often with it.
- **Real cancellation.** “Stop” closes the server's connection to Ollama (`POST /api/ai/cancel`) and the model
  stops generating — the next request does not wait for the abandoned answer. Ollama's answer is read as a stream.
- **Ollama answers follow a JSON schema** (a strict output format): no “corrupted JSON” and no answers in prose.
- **Progress in the AI window**: share done, time left estimate, tokens per second; a click on a log line shows
  the function; after a stop — a hint that a new run continues.
- **“Analyse function under cursor” from any address.** The cursor may stand anywhere inside a function; when
  there is no recognised code at the address — the button “Mark as code and analyse”.
- **Model tip.** For a local model that is not from a “coder” family the AI window suggests a coder one
  (`ollama pull qwen2.5-coder:7b`); dismissing the tip is remembered.

### Changed

- Cleaner suggestions: comments that merely restate the instruction (“load A into HL”, “increment HL”, “function
  start”) do not reach the project; variables named after registers (`HL`, `A`), shorter than three characters or
  with addresses in the name are dropped; repeated names get a suffix (`FILL_SCREEN_2`).
- The analysis core moved to `js/aicore.js` (plan, prompts, answer parsing — no DOM), the test `test/ai_test.mjs`.
- The marker `/* i18n:ignore */ … /* i18n:end */` in `tools/i18n.mjs`: service strings between the markers are
  not UI texts.

### Fixed

- **Static analysis of 128K.** The built-in names `$5B00–$5CB5` (the 128K editor routines in RAM and the system
  variables) were treated as “probable function starts” after `ret`/`jp`, and the traversal ran through the screen
  and the system variables as if they were code: in a 128K demo 31 “functions” out of 49 were such garbage. Now
  only user labels and labels from `.sym` can be code candidates.
- `out ($fe),a` and `in a,($fe)` are recognised as the ULA port regardless of the high byte of A — “#FE write” and
  “#FE read” get into the function's features.
- The browser warning “ResizeObserver loop completed with undelivered notifications” is no longer shown as a red
  toast.

## [1.9.0] — 2026-12-25

The on-screen keyboard was a grid of small buttons with bare letters, while on a real Spectrum every key carries
a keyword, a Symbol Shift sign and an Extended-mode function. Now it looks and works like the keyboard of the
Spectrum+ case — and every legend can be clicked.

### Added

- **The on-screen keyboard in the style of the ZX Spectrum.** Grey keys with the real legends: red Symbol Shift
  signs on the keys, yellow Extended-mode functions above the letters (`SIN`, `CODE`, `PEEK`…), red keywords of
  the K mode below them (`PLOT`, `PRINT`…); above the digits — the colours (`PAPER n`) and the Caps Shift
  functions (`EDIT`, `CAPS LOCK`, `TRUE VIDEO`, `INV. VIDEO`, ← ↓ ↑ →, `GRAPHICS`, `DELETE`), below — the 128K
  BASIC words (`DEF FN`… `FORMAT`); `ENTER`, `CAPS SHIFT`, `SYMBOL SHIFT` and `BREAK SPACE` as on the case.
- **The legends are clickable.** A yellow legend, a colour, an arrow, a Symbol Shift sign or a block-graphics
  square on a key sends the machine the very combination: Extended mode and graphics get their preparatory
  press (`Caps Shift` + `Symbol Shift`, `Caps Shift` + 9) by themselves, and graphics mode is left after the
  block. `CS`/`SS` still latch with a click; the word `BREAK` on the `SPACE` key is BREAK. The floating window
  and the docked pane grow when the keyboard is opened, so that the screen stays visible.
- **`js/keys.js`** — the matrix, the legends and the key sequences without DOM. `test/keys_test.mjs` checks
  every layer of all 40 keys against the real 48K ROM (K, Symbol Shift, Caps Shift, Extended mode, Extended +
  Caps Shift, graphics) and the pixels of the block characters.

### Fixed

- The physical keyboard sent `(`, `)` and `£` as Symbol Shift + 9, 0 and 3 — that is `)`, `_` and `#`. Now
  `(` = SS+8, `)` = SS+9, `£` = SS+X, as on the real keyboard.

## [1.8.0] — 2026-12-25

A fresh page always opened at `$0000` over a black screen, and it was impossible to tell whether a program was in
the memory or not; after a reload of the page everything was gone, and an address typed by hand did not take the
listing anywhere. Now «loaded / nothing loaded» is always in sight, the disassembler opens at the entry point of
the program, the session survives the reload, and the go-to field works.

### Added

- **The indicator «loaded / nothing loaded».** The status bar has a new pill: «nothing loaded» while the memory
  is empty (a click opens a file) and «loaded: rainbow.sna» once a program is in the memory — the tooltip tells
  what exactly (a snapshot, a tape with the blocks it has read, a disk or a binary) and where its entry point is;
  a click shows the entry point in the disassembler. The *Screen* window gets the chip «nothing loaded — open a
  file», and the disassembler, instead of bare zeros, shows a note «The machine's memory is empty — nothing is
  loaded» with the *Open file…* button. A reset of the machine does not unload the program: the pill stays.
- **The entry point of the program.** After a file is loaded the disassembler opens where the program starts,
  not at `$0000`: the PC of a snapshot — or the first instruction the machine executes in RAM, when the PC is in
  ROM; for a tape the address of the first `USR`, otherwise the first code block; for a boot from a disk the
  `boot` file, otherwise the first instruction in RAM; for a file loaded from a disk the place it was written to;
  for a binary the address it was loaded at. The system area `$5B00–$5FFF` is skipped — the 128K editor hooks
  and the TR-DOS stubs that run right after the boot are not the program. The entry point is shown in the tooltip
  of the pill, and the wizard opens the windows at it («shown: 2:$8000»).
- **The session survives a page reload.** The machine lives in a Web Worker and used to begin from scratch with
  every reload. Now after every stop — and every 1.5 seconds while it runs — the state of the machine (memory,
  registers, ports), what is loaded, the entry point, the bytes of the tape and of the disk image (as they are
  now, with what the program has written), breakpoints, watchpoints, port breakpoints and the symbols of the
  snapshot are put into the IndexedDB storage of the browser — one record, `zxdbg` → `session` → `last`. The
  next time the page opens, the session returns as it was («session restored: rainbow.sna · entry point
  2:8000») and the disassembler opens at the entry point. A link with `?sna=` or `run.sh file.sna` opens that
  file instead of the saved session. *Settings → Restore the session after a page reload* turns it off — the
  saved session is deleted at once; in the private mode of a browser, or when the storage is unavailable,
  nothing is stored and zxdbg starts with an empty machine, as before.
- **File → New session (clear memory)….** Starts from scratch: the RAM is cleared, the tape and the disk are
  ejected, breakpoints, watchpoints and port breakpoints are removed, the pill returns to «nothing loaded».
  Labels and comments stay in the project.

### Fixed

- **The go-to field takes an address typed by hand.** A click in the field left the old address unselected, so
  the typed text was appended to it and «nothing happened». Now a click selects the whole address and typing
  replaces it. An address typed in the Russian keyboard layout is understood (`к0:3ф42` → `R0:3A42`,
  `;8000` → `$8000`). An address inside a collapsed fill — a whole empty bank is one line `db $00 × 16162` —
  expands the fill around the target, so the line is really shown; when the *Disassembler* window is hidden
  behind another tab, the jump is done as soon as the window is shown. An unknown name is reported with
  «not found: …» instead of silence.
- The tab and the menu item of the *Watches* window are translated in the Russian interface («Вотчпоинты»).

## [1.7.1] — 2026-12-24

In the listing of the 128K ROM the code after a table began with `and $01`: the rows of unknown bytes hid the
first two commands of the routine.

### Fixed

- **A data row no longer runs past the start of a known instruction.** Bytes that the analysis did not recognise
  as code were laid out in `db` rows of four from the first unknown byte — and such a row swallowed the
  instructions that began inside it. In the 128K ROM (`R1`) the three bytes of a table on `$3A3F` are followed
  by the keyboard routine `ld e,$80; ld a,(FRAMES); and $01…` on `$3A42`: two rows of `db` covered its first two
  commands, and the listing showed the code starting from `and $01`, although the analysis knew about all of it.
  Text strings and collapsed fills behaved the same way. The layout of a window is now a separate function
  (`layoutRows` in `js/disasm.js`) with tests on the real ROM and on synthetic pages.
- **The listing stays at its address when it is rebuilt.** When the analysis result arrived after a jump to an
  address (`Ctrl+G` to a page not analysed yet), the rows inserted above carried the view a hundred bytes away
  from the selected line. Now the first visible row is the anchor.

## [1.7.0] — 2026-12-24

A demo loaded, its menu was on the screen — and the keys did nothing: the wizard had left the machine stopped,
the keyboard wasn't given to it (that needed an icon button, off by default), and the on-screen ZX keyboard has no
arrows. Now the screen works as in an emulator: click it and type.

### Added

- **The keyboard follows the focus.** While the *Screen* window is the focused one, the physical keys go to the
  machine; click another window — they return to the debugger. The chip «keyboard → machine» in the corner of the
  screen and the toolbar button (with a text now instead of a bare icon) show the state; the button keeps the
  keyboard on the machine regardless of focus or turns it off until the screen is focused again.
- **The chip «machine stopped».** A stopped machine doesn't read the keyboard: the chip in the corner of the screen
  says so and has the `F5` button to start; a key pressed on a stopped machine gets a hint.
- **Arrows and BRK on the on-screen keyboard** (`Caps Shift` + 5–8 and BREAK); `CS` and `SS` latch with a click
  and stay until the next key, so combinations like `SS+P` or `CS+Space` no longer need two hands. An on-screen key
  is held for at least two frames — a quick click isn't lost.
- **«Run the machine»** in the wizard's result when the plan has left the machine stopped (the end of a tape, a run
  of N frames): it starts the machine and focuses the screen, so the keyboard goes to it at once.

### Changed

- **A click on the picture only focuses the screen** (and gives it the keyboard), as in any emulator. It used to
  stop the machine at the clicked scanline — which got in the way of «click and play». Run-to-scanline is now
  Shift+click, Ctrl+click, a double click or the right-click menu.

## [1.6.0] — 2026-12-24

A tape loaded, the wizard said «done» — and it stayed unclear what had been written where and where the program
began; a multi-part demo ended in the BASIC editor with an error, and the disassembler showed the editor loop of the
ROM. Now zxdbg follows what the machine reads off the tape, tells what went where, opens the disassembler at the
program's entry point and loads the next part from its own header.

### Added

- **Tape load tracking.** Debugger *probes* (`dbg.probes` — functions called before the instruction at a given
  address, they don't stop the machine) stand at the entry and at the return of the ROM's `LD-BYTES` and at the
  `USR` jump. Every block the machine has written to memory is recorded with its name, length, the address and the
  bank it went to (`tapeInfo.loaded`); the console gets `tape: «name» → bank:address, N bytes` and
  `USR → bank:address`. In the «Files and media → Tape» panel a data block gets the green mark `→ 2:$9c40` (a click
  shows it in the disassembler), a header — the «read» mark; the status line of the panel counts the loaded blocks.
- **The wizard reports a tape.** When the tape has run to the end (the last block gets some more frames to be
  written and the program to start), the step tells what was read and where the machine is: running the program's
  code, at the BASIC prompt, or the BASIC error the program ended with (`BASIC: error 4 Out of memory` — the texts
  as the ROM prints them). Under the steps — the list *Loaded from tape*: block, name, bank:address, size, kind and
  the «entry point» mark. The disassembler opens at the program's entry — the PC when it is in the code, otherwise
  the first `USR` address, otherwise the first code block — not at the editor loop of the ROM. The blocks with `USR`
  entries are marked as code for the analysis. When the program has returned to BASIC with an error, a hint tells how
  to load the next part.
- **Multi-part tapes.** Such a demo is a BASIC loader that brings in the first part, which returns to BASIC; the
  next parts load from their own headers. If a tape has more than one header, step 1 of the wizard gets the
  **«load from block»** list (headers with names and kinds; `planActions` passes `tapeFrom` to the `tape-load`
  action), and every header in the Tape panel gets a **▶** button: reset, `LOAD ""` typed and the tape from that
  block. The worker's `tape {op: 'load'}` takes the block number `i`. `tapeReport` in `js/openplan.js` (what was
  loaded, what to show, the state of BASIC) is pure logic and is covered by tests.

### Fixed

- **The hint «Drag a snapshot file here…» was drawn over the screen of a program loaded from a tape.** It is meant
  for an empty workspace, but was switched by a flag that only a snapshot sets; now a tape, a disk or a binary
  count as loaded too, and the hint needs the workspace to have no windows at all. Its text goes through the
  translation table — before, it was Russian in the English interface.

## [1.5.1] — 2026-12-21

A file chosen in the open dialog was thrown away before it was read.

### Fixed

- **Nothing happened on `Ctrl+O`, «Open files…» and «open files» on the start page.** The handler took the list
  `input.files`, then reset the field to allow choosing the same file again — and in current Chromium that list is
  live: after the reset it is empty, so loading never started. Drag-and-drop and the file tree were not affected,
  which is why the 1.5.0 check missed it. Now the list is copied before the field is reset (the same for
  drag-and-drop).

## [1.5.0] — 2026-12-21

Opening a file used to work instantly and silently: the snapshot went into a model chosen automatically, the tape
was inserted and loaded at once, a binary only asked for an address. Now the machine files open through the
**preparation wizard** — the file, the machine, what to do after loading, and the plan is executed in front of you.

### Added

- **Preparation wizard** (`js/ui/wizard.js`; the logic without DOM — `js/openplan.js`). A snapshot, tape, disk, ROM
  image or binary dropped on the window, opened with `Ctrl+O` or clicked in the file tree asks three questions.
  *File and machine*: what is known about the file (PC and the model of a snapshot, blocks and headers of a tape,
  the catalogue of a disk, the slot of a ROM), what to do with it — load the tape or only insert it, boot from the
  disk or put a CODE file into memory, which neighbouring `.sym`/`.lst` go with the snapshot, the address and the
  bank for a binary and whether to treat it as code — and the machine model as a list of cards with its RAM and
  the state of its ROMs. *Preparation*: disassembly, running N frames (or waiting for the end of the tape), the AI
  analysis of functions with a limit on the number of requests — off by default and disabled until a model is
  chosen — and which windows to open. *Run*: the plan step by step with the result of each step. The plan is shown
  before it runs and is rebuilt as the boxes are ticked.
- **«Don't ask again for»** per file kind; **File → Open with options…** (also in the command palette and in the
  context menu of the file tree) shows the wizard regardless of the remembered answers; the Settings have the wizard
  switch and the reset of the remembered answers.
- The worker learned **`peek`** (what is in a file without loading it), the list of models reports **missing and
  stand-in ROMs** for every model, `load` takes an explicit **`model`**, `tapeLoad` and `boot`, and **`runfor`** runs
  a given number of frames and stops.

### Fixed

- **A `.lst` file was taken for a skool file**: listings with comment-only lines (` 5    0000   ; comment`) match
  the skool heuristic. Now the `.lst` extension wins, and the listing goes with the snapshot as it should.
- **Import of `.skool`/`.ctl`/`.ref` by drag-and-drop and from the file tree** failed with a `ReferenceError`: the
  importer read an undeclared `kind`. The kind is passed again, so a `.ref` file gives its POKEs.

## [1.4.0] — 2026-12-21

Opening a `.tap` used to only insert the tape — a toast, the tape view and nothing else. Now the tape loads.

### Added

- **Opening a tape loads it.** On a fresh machine a `.tap`/`.tzx`/`.pzx` that was dropped on the window or opened
  through the menu starts loading by itself: the machine is reset, `LOAD ""` is typed on the emulated keyboard (on
  128K the boot menu already highlights «Tape Loader» — `Enter` is enough), the tape plays from the start. A program
  saved with a start line runs by itself, as the ROM does it.
- **The `LOAD ""` button** in the tape view — for a machine that has already run: the same from any state, with a
  reset. The toast after inserting a tape says what to press, or why it can't be done (the model has no BASIC ROM).
- **Loading at maximum speed.** While the tape plays, the emulation ignores the speed setting: a 17-minute tape
  takes about twenty seconds. The status bar shows `⏩` by the tape and «MAX»; when the tape ends or is stopped, the
  chosen speed returns (a line in the console). Breakpoints keep working during the load.

### Fixed

- **Jump arrows in the disassembler**: with PC on a `DJNZ` the arrows took a condition from a table that has no
  `djnz` entry — an «Uncaught TypeError» toast on every such frame. Now `DJNZ` is skipped there, as in the listing
  line itself.
- **Tape position** in the tape view is counted from the start of the tape. It used to include the machine time at
  which the tape was started, so after a load the position was greater than the length (1058 of 1053 s).

## [1.3.0] — 2026-12-20

The disassembler toolbar got a «go to address» field — next to the window selectors, right where the memory map is
already visible.

### Added

- **The address field in the disassembler toolbar** (to the right of `$0000/$4000/$8000/$C000`): `$8000`,
  `2:$9500`, `R0:$0D6B`, `T:3D2F`, a label name, an expression — `Enter`, and the window goes there. While you
  type, suggestions come as a list (`↑`/`↓`, `Enter`); an address without a prefix opens in the bank this window
  shows now. When not being edited, the field shows the address of the selected line. `G` and `Ctrl+G` in the
  listing go to this field; the shared «go to» box on the main toolbar stays (`Ctrl+G` outside the disassembler)
  and runs on the same code.
- **Names of ROM routines** are understood as addresses — in both boxes: `CLS`, `KEY-SCAN`, `PRINT-A`… and
  expressions with them (`CLS+3`); in the suggestions they come together with the project labels.

### Fixed

- **A fresh start without a snapshot**: after the page loaded, the core never sent a state — the disassembler
  showed zeros instead of the ROM, and there were no built-in ROM labels or registers until a snapshot was loaded
  or the machine was run. Now the first state is requested right after the start.
- The `T:` prefix (the TR-DOS ROM) was not resolved in the «go to» box, although the suggestion offered it.

## [1.2.0] — 2026-12-20

Demos on a disk can be run now: the Beta 128 disk controller is emulated, and the machine can boot from a
disk under TR-DOS — the TR-DOS ROM itself reads the catalogue and starts the `boot` file.

### Added

- **Booting from a disk.** In the «Files and media» window, on the «Disk» tab: the «Boot from disk» button —
  a reset with the TR-DOS ROM paged in, then run. From there the real TR-DOS does the work: reads the
  catalogue, loads and starts the `boot` file (or shows the catalogue and its prompt if there is none).
  It needs `trdos.rom` and the 48K BASIC ROM; the model is Spectrum 48K, 128K, +2, Pentagon or Scorpion.
  If something is missing, the button is disabled, and its tooltip and the toast shown after inserting the disk
  say what exactly.
- **The Beta 128 controller (WD1793)** — `js/fdc.js`: ports `$1F/$3F/$5F/$7F/$FF`, commands of all four types,
  the status register with DRQ/INTRQ and the index pulse (once in 10 frames — TR-DOS waits for it), sector
  read and write, side and drive selection. The disk image is a chain of 256-byte sectors as in `.trd`;
  a TR-DOS logical track unfolds into a cylinder and a side.
- **A `.scl` is expanded into a 640K TR-DOS image** — with a catalogue, an information sector and the files
  laid out in sectors: this is what the controller reads. In the file list the names and parameters are the same.
- The Spectrum 48K, 128K and +2 models got the controller (Pentagon and Scorpion already declared it in the
  profile). The disk stays in the drive when the model changes.

### Fixed

- **The TR-DOS ROM window**: the ROM is paged in by an opcode fetch (the M1 cycle), not by any read from
  $3D00–$3DFF — a data read by `LD A,(NN)` from that range no longer swaps the ROM. The window works with any
  selected ROM, not only with the «128K editor» — as Fuse does it.
- TR-DOS calls the 48K BASIC ROM through `RST $20`/DW: on a jump into RAM or the 48K ROM, TR-DOS is unpaged
  and the call lands on an address in the 48K BASIC. Before, the TR-DOS ROM stayed paged in, and such code went
  into a recursion with corrupted registers. The slot with the 48K BASIC ROM is selected under TR-DOS (the second
  one on Pentagon and 128K).

## [1.1.3] — 2026-12-20

Opening a real `.trd` in the browser surfaced three old bugs at once: the media window did not open, and files were read
from the wrong place on the disk.

### Fixed

- **TR-DOS: every file's data was read one sector early.** The first sector number in the catalogue counts from zero,
  but the reader assumed it counted from one, so any file not stored in sector 0 came out shifted by 256 bytes: BASIC
  listings were empty and "to memory" wrote someone else's bytes. Checked against real TR-DOS disks.
- **BASIC listing** (the BASIC window, disk files, tape blocks):
  - "protected" loaders whose line length is `$FFFF` or whose header is broken are read up to the first `$0D` and
    marked with an asterisk (the declared length is in the tooltip); such a program used to show no lines;
  - after a `REM` that holds only printable characters, keywords are expanded — `REM: LOAD "x" CODE 25000` — as the
  ROM's `LIST` does; once a control byte appears, the rest is shown as machine code, as before;
  - a `$0D` inside a line is shown as the statement separator `:` — that is how the ROM reads it;
  - the first line may have any number (some files are patched by tools); the rest are as typed.
  The number format after `$0E` is pinned by a test: the number is typed on the real ROM and read back.
- **The "Files and media" window**: after a tape or disk is chosen in the dialog, dropped or opened from the console,
  the window opens on the "Tape"/"Disk" tab — before there was only a short toast, and it looked as if nothing
  happened. In the disk table the file buttons are labelled ("listing" / "to memory"; it was `undefined`), a BASIC
  file shows its autostart line in decimal in the "start" column, and if a file starts under the ROM the toast says how
  many bytes were not written.

## [1.1.2] — 2026-12-20

A check of the new readers against the files written by other tools — Fuse itself and SkoolKit — found a bug in
the SZX reader and a blind spot in the PZX reader. The reference files are now part of the tests.

### Fixed

- **SZX: `A`/`F` and `A'`/`F'` were read swapped** — in every `.szx`. In the `Z80R` block `AF` is a word, so `F`
  goes first; only libspectrum up to 0.5.0 (recognized by the creator line) wrote them the other way round, and
  the reader had it backwards. Checked against the real files from the Fuse test suite (`empty.szx`, `random.szx`,
  every kind of chunk) and against a snapshot written by SkoolKit's `tap2sna.py`, which must give the same state as
  the `.z80` written by the same run.
- `.szx` is written by Fuse, Spectaculator and SkoolKit; ZEsarUX does not support it (the 1.1.0 notes were wrong).

### Added

- **A `.pzx` recorded at pulse level** (how Fuse writes a tape: everything in `PULS`, no `DATA` blocks) is decoded
  by the shape of the signal — pilot, two sync pulses, pairs of pulses per bit — into the usual header and data
  blocks; a block is accepted only when the flag is `$00` or `$FF` and the checksum adds up. Such a recording from
  the Fuse test suite gives exactly the blocks of its `.tap` twin, and a recording of the example loads with the
  stock ROM. Very long pulses are shown as pauses.
- The archive info strings of `PZXT` (the title and «tag: value» pairs) and of the TZX block `0x32` are shown in
  the block list as a caption instead of «блок TZX 0x32».
- The `STOP` block of PZX stops the tape, as `0x2A` does in TZX.
- Tests: with SkoolKit installed and `$ZXDBG_LIBSPECTRUM_TESTS` pointing to the `test/` directory of a
  [libspectrum](https://github.com/fuse-emulator/libspectrum) clone, the readers are checked against the reference
  files; CI installs both. Without them these checks are skipped.

## [1.1.1] — 2026-12-20

### Fixed

- The server: a NUL byte in the `path` parameter of `/api/tree` closed the connection instead of answering a JSON
  error on Python 3.12 and newer (`os.path.realpath` raises `ValueError` there). This was the red CI of the last
  releases; the server test is green again on the Python of the runner.
- The SkoolKit test runs the tools with the interpreter where `skoolkit` is installed (with several Pythons in the
  system the default `python3` may not have it).

## [1.1.0] — 2026-12-20

Integration with [SkoolKit](https://skoolkid.github.io/skoolkit/) — its file formats, not its GPL code — plus new
snapshot and tape formats, the BASIC listing and the code map.

### Added

- **SkoolKit formats.** Import of `.skool` and `.ctl` files (SkoolKit 10.1 grammar: entry headers with titles,
  descriptions and `I:`/`O:` registers, `@label`, `*` entry points, `{…}` comments, `@bank`, `@equ`; blocks,
  sub-blocks, `R`, `D`, `N`, `E`, `M`, `@` directives) and of `.ref` settings (their pokes). Export of a valid
  `.skool` for `skool2asm.py`/`skool2html.py` and of a `.ctl` in the `skool2ctl` format; every RAM byte gets into
  the file. Before, the «skool» export was a listing with `;` comments that SkoolKit could not read, and real
  `.skool` files were not recognised.
- **HTML disassembly** (*File → Export HTML*): one self-contained file with a table of contents and a filter,
  entries with titles, descriptions and registers, listing lines, links to `CALL`/`JP`/`RST` targets,
  «calls / called by» lists, light and dark theme.
- **Register effects of the ROM routines** (`js/romfx.js`): `{in, out, keep}` for 148 routines of the 48K BASIC and
  73 of the 128K editor, obtained by static analysis of the ROM code and checked against execution in the
  emulator; applied only when the bytes of the page match the reference ROM. A call into the ROM no longer
  «spoils everything»: the function cards, the pseudocode and the listing hint (`; CLS: MOD AF BC DE HL`) are exact.
- **Exact register analysis** of the program: mutual recursion is resolved to a fixed point instead of «all
  registers»; tail calls and a fall-through into another entry count as the callee's effect; jumps into the middle
  of a function give «part» functions; indirect jumps can use the targets seen at run time; `EXX` and
  `EX AF,AF'` are tracked for the alternate registers; `PUSH`/`POP` keep a value only when it is really kept.
  The literals of the calculator after `RST $28` are shown as data when the 48K BASIC ROM is in slot 0.
- **BASIC window** — the analogue of `snapinfo --basic`: the program (`PROG…VARS`) and the variables of the
  snapshot (numbers, strings, numeric and string arrays, `FOR` loop counters); «show listing» for a Program or
  array block of a tape and for a TR-DOS BASIC file; a click opens the line in the disassembler; the listing can
  be copied and exported.
- **SZX snapshots** (Fuse, Spectaculator, SkoolKit): registers, ports, AY, RAM pages including zlib-compressed ones, `HALT`,
  `EI` and `memptr` state; machines 48K, 128K, +2, +2A/+3, Pentagon 128/512/1024, Scorpion.
- **PZX tapes**: standard blocks (pilot, two sync pulses, two equal pulses per bit) are recognised as header and
  data, so the BASIC listing works; anything else plays as is.
- **Code map**: import of the maps of `rzxplay.py`, Fuse, Spud, SpecEmu and Zero and of the binary Z80 and SpecEmu
  maps — the addresses become code entry points; export of the executed addresses in the `rzxplay.py --map`
  format for `sna2ctl.py --map` (*File → Export code map* and the *Hot spots* window).

### Fixed

- A view that used `pane` for its own container broke the window manager (the new BASIC window opened with
  `TypeError: pane.items is not iterable`).
- The tape status line showed `NaN s` as the total length after the first state update.
- «Go to» from another window (the function list, hot spots, memory search, registers…) did nothing while the
  disassembler was hidden behind another tab of its pane: now the tab is shown and the line is selected;
  following the PC does not take the tab away.

## [1.0.3] — 2026-12-20

Everything that was left after the second review.

### Added

- **Labels of the 128K editor ROM.** ROM 0 of the 128K/+2 (ROM 1 on the Pentagon and Scorpion) is a different
  program, not the 48K BASIC: it has its own table now — 371 names from Matthew Wilson's *Spectrum 128 ROM 0
  Disassembly* (MAIN-EXEC, KEY-PRESS, the editor menus, PLAY, the RAM disk…) and the workspace variables of the
  editor in bank 5 (`$5B00–$5BFF`: BANK_M, FLAGS3, TSTACK…). The names of the 48K BASIC are no longer shown at
  foreign addresses on this page.
- Built-in labels are verified against the ROM bytes: a label appears only if the first 4 bytes at its address are
  the same as in a reference ROM (`48.rom`, `128.rom`, `pentagon.rom`, the 48K BASIC of the +2A/+3). TR-DOS,
  +3DOS, the Scorpion service ROM and empty slots get no foreign names; on other ROM variants only the labels
  whose code is really the same remain.
- **The NMI button** (MAGIC on the clones): the menu item, `Ctrl+Shift+M` and the console command `nmi`. With
  TR-DOS on the Pentagon the ROM is paged in before the vector is fetched (its `$0066` handler shows the TR-DOS
  menu); on the Scorpion the service ROM (the monitor) is paged in, and the request waits for the first opcode
  fetch from RAM, as on the real machine (the model of ZEsarUX). Before, the NMI could not be called from the
  interface at all and never paged anything.
- Saving `.sna` on the Pentagon 512/1024 and the Scorpion opens a dialog: only 128K fit into the file, the other
  banks will be lost — with a choice to save `.z80` with all banks instead.

### Fixed

- Reading the AY registers 14/15 (the I/O ports) depends on the port direction as on the chip (the model of Fuse):
  port A in output mode reads as value & $BF, in input mode as $BF; port B of the 8912 in input mode reads as $FF.
- File names in TR-DOS, SCL and TAP are decoded in the ZX Spectrum character set (↑ £ ©, UDG, the 2×2 blocks)
  instead of Latin-1.

### Removed

- `test/rainbow_tmp.mjs` — a temporary debugging script that got into the repository by accident.

## [1.0.2] — 2026-12-19

Second full review of the code base — seven parallel passes (the Z80 core and machine models, the debugger engine
and the worker, the disassembler and analysis, the file formats, the UI core, the windows, the server and the tests)
plus a walk-through of every window, menu and console command. A regression test was added for every fix.

### Fixed

**Critical**

- **The expression parser could hang the worker forever.** Any `?` in an expression and an identifier starting with
  `$` followed by a letter (`bp $start`, `watch $pc`) made the lexer emit an empty token that never advanced — it
  ate all memory, and the debugger stopped answering every command until the page was reloaded. The same text in the
  «go to» field froze the page.

**Z80 core and machine models**

- The displacement fetch of `JR cc` / `DJNZ` without a jump and the repeated HALT cycle ignored memory contention and
  ran up to 3 T-states per instruction faster than a real Z80; timing-sensitive code (ULA synchronisation, interrupt
  timing) drifted in contended memory.
- NMI did not increment R and did not reset the internal Q flags (as Fuse does), so `LD A,R` after an NMI returned a
  wrong value.
- Reading the AY ports was inverted: `IN #FFFD` returned the register *number* instead of its value — AY detectors
  and code that reads registers back broke; `IN #BFFD` returned a value on the 128K/+2, where this port is not
  connected (floating bus). As in Fuse now: the register port `#FFFD` returns the value, the data port `#BFFD`
  returns it only on the +2A/+3.
- ROM pages are now filled the way the hardware sees them: in `128.rom` page 0 is the 128K editor and page 1 is 48K
  BASIC (the names were swapped); ROM 1 of Pentagon and Scorpion is the 128K editor, not 48K BASIC; the stand-in for a
  missing `48.rom` comes from the *second* half of `128.rom` (the first half is the editor).
- **The +2A/+3 and Pentagon models run on their own ROMs** as soon as ZEsarUX is installed: the server finds the whole
  images (`p2a40.rom`, `p2a41.rom`, `p2f.rom`, `p2s.rom`, `plus3.rom`, `pentagon.rom`) and the application splits them
  into pages. The Linux ZEsarUX folders are searched for every image now, not only for `128.rom`.

**Debugger engine**

- A dropped «step over» kept its temporary breakpoint and intercepted the following runs: the machine stopped with
  «step» instead of the requested raster line or frame. Pause and every step mode remove it now.
- Switching the machine model mapped breakpoints of RAM banks that the new model lacks into foreign pages (they fired
  on unrelated code) and kept the stale address in the breakpoint object; watchpoints lost their «disabled» state and
  their ids, so the Breakpoints window could no longer toggle or delete them.
- `portbp` on a 16-bit port (`portbp $fffd w` — the documented example) never fired: the mask cut the port to a byte.
  8-bit ports still match by the low byte (ULA `#FE` with any high byte); the console prints the port in full.
- An error in the condition of a port breakpoint was lost — the stop looked like an ordinary port hit.
- `in(port)` in expressions always threw a TypeError; it now reads the port without side effects (ULA, AY; other
  ports read as $FF) — no hooks, no «reading #7FFD writes the value» quirk, no disk controller.
- `<(expression)` / `>(expression)` returned the whole value instead of the low / high byte.
- The breakpoint mode «every N-th hit» with N = 0 never fired.
- `machine list` and a typo in `machine <id>` switched off the automatic model choice by snapshot.
- `resume()` left the text of the previous stop in the status.

**Console**

- Conditions of `bp`, `wp`, `portbp` and `watch` expressions are checked when they are created: a clear error at once
  instead of «error in condition» on the first hit or an eternal «error» in the watch list (the windows check too).
- `find` without a value and `sym` without matches say so; `fill` with a negative length and `peek`/`dump` with a
  non-numeric count give a message instead of a V8 error.

**Disassembler and assembler**

- The built-in assembler silently produced another instruction for `add hl,ix` / `add ix,hl`, for
  `set 0,(ix+5),b` (the register was lost), for `rlc b,(ix+5)` (`(ix+5)` was lost) and for `ld (hl),(hl)` (it became
  `halt`); they are rejected or assembled correctly.
- `rrd` / `rld` were printed as `rrd (hl)` — sjasmplus does not assemble that, so an exported `.asm` with them did
  not build.
- Register effects: `add hl,rp` writes F; `cpi`/`cpd` change HL; `push hl; pop de; ret` is named `move_hl_de`
  (was `move_l_de`); pair constants in the call notes of the pseudo-code are no longer cut to a byte.
- Import of labels from an sjasmplus `.sld` (format v1) yielded nothing: the lines start with the file name and the
  value is decimal.
- `call` / `jp` into ROM were exported as `db` bytes; they are exported as instructions (`call $003d ; CHARSET`).
- Listings of sjasmplus 1.24: macro and DUP expansions are marked with `>` in the text column — the marker is
  recognised and no longer leaks into the line text.

**Files and formats**

- A truncated `.z80` v2/v3 (cut in the middle of the page list) loaded «successfully» with zeroed banks; it is an
  error now, as it always was for v1.
- A TZX block `0x23` with a jump outside the file crashed with a TypeError.
- A tiny TZX/TAP with huge pulse counters (a few kilobytes of headers that describe hundreds of millions of pulses)
  allocated gigabytes and killed the worker; the tape length is estimated before the tape is built (limit 48 million
  pulses).
- TZX `0x18` (CSW): zero sampling rate is an error, escaped lengths ≥ 2³¹ are unsigned.
- A TR-DOS catalog entry with sector 0 no longer gives a negative offset.

**Interface**

- The command palette could not be closed with Esc; Esc also did not close modal windows and menus while a text
  field or a select had the focus (Settings).
- A corrupted layout in `localStorage` (for example `children` as a string) crashed `WM.load()` before pruning:
  the application started with an empty dock and never loaded the snapshot.
- After switching the language the machine selector was empty and the opacity slider showed 100 %; the AY register
  names kept the old language; file types in the tooltips of the Files window were not translated.
- The character card of the Registers window read CHARS from `$5C06` (KSTATE) instead of `$5C36`: UDG and the
  program's own font were never shown.
- Two unescaped insertions into HTML: a label from a `.sym` file in the footer of the Graph window and a folder
  path in the footer of the Files window.
- A newly opened disassembler window started at the top of the ROM instead of the PC.
- The tooltip of the model selector kept «No ROM» after the ROMs had loaded.
- The batch AI analysis decided to stop by matching Russian error texts; it stops by an error flag now.

**Server and launch script**

- `./run.sh` without arguments crashed on the stock bash 3.2 of macOS («unbound variable»); a repeated `--rom`
  silently replaced the previous one; «already running» was reported for any foreign HTTP server on the port;
  success was reported even when the server died at once (bad port, busy port); `stop` could kill an unrelated
  process through a stale pid file.
- The server dropped the connection without a response on `%00` in a path and on a folder without read permission;
  a negative `Content-Length` read the socket until the client closed it; two simultaneous writes to one file
  shared a temporary name.
- `--rom C:\roms\48.rom` on Windows was parsed as the id `C`. `npm test` and `node tools/i18n.mjs` built wrong
  paths on Windows.

### Added

- `test/fuzz_test.mjs`: about 118 thousand random and malformed inputs per run for 20 entry points (expressions,
  assembler, symbols, listings, labels, annotations, console, tape/disk/snapshot formats, inflate) under a time
  limit and a heap limit — a hang or runaway memory fails the test.
- Whole ROM images of the +2A/+3 and Pentagon are found automatically (see above).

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
- **Test suite without external dependencies.** `bash test/run.sh` runs 16 Node test files, the server test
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

[1.17.1]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.17.1
[1.17.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.17.0
[1.16.1]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.16.1
[1.16.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.16.0
[1.15.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.15.0
[1.14.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.14.0
[1.13.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.13.0
[1.12.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.12.0
[1.11.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.11.0
[1.10.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.10.0
[1.9.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.9.0
[1.8.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.8.0
[1.7.1]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.7.1
[1.7.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.7.0
[1.6.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.6.0
[1.5.1]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.5.1
[1.5.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.5.0
[1.4.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.4.0
[1.3.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.3.0
[1.2.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.2.0
[1.1.3]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.1.3
[1.1.2]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.1.2
[1.1.1]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.1.1
[1.1.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.1.0
[1.0.3]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.0.3
[1.0.2]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.0.2
[1.0.1]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.0.1
[1.0.0]: https://github.com/LazyInvestor/zxdbg/releases/tag/v1.0.0

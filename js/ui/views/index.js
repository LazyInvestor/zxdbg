// Реестр видов окон. Импорт этого модуля регистрирует все виды в оконном менеджере.
import { registerView } from '../wm.js';
import { DisasmView } from './disasm.js';
import { ScreenView } from './screen.js';
import { RegsView, StackView, DumpView } from './regs.js';
import { HistoryView, WatchesView, BpsView, HotView, TraceView, SearchView } from './lists.js';
import { ConsoleView, MapView, AyView } from './mem.js';
import { FilesView } from './files.js';
import { FunctionsView, DecompileView, SourceView } from './code.js';
import { AiView } from './ai.js';
import { BasicView } from './basic.js';
import { KbdView } from './kbd.js';

export const VIEWS = [DisasmView, ScreenView, RegsView, StackView, DumpView, HistoryView, WatchesView, BpsView, HotView, TraceView, SearchView,
  ConsoleView, MapView, AyView, FilesView, FunctionsView, DecompileView, SourceView, AiView, BasicView, KbdView];
for (const V of VIEWS) registerView(V);

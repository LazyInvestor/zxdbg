// Эффекты регистров рутин ПЗУ Spectrum: что рутина читает на входе, что изменяет и что сохраняет.
// Таблица даёт точные IN/OUT там, где статический обход кода пользователя бессилен (вызов ПЗУ «портит всё»).
//
// Запись: адрес → 'входы|изменяет|сохраняет', атомы через пробел: a f b c d e h l ix iy i r sp, b* — альтернативный
// регистр (b'). «сохраняет» — регистр изменялся, но восстановлен (push/pop). «изменяет» — изменённые и не восстановленные.
// iy в записи — обращения к системным переменным через IY (для кода пользователя IY всегда $5C3A).
//
// Как составлена (по коду настоящих ПЗУ, без копирования чужих данных):
//  • каждая метка — отдельная функция, эффекты — статическим анализом zxdbg (js/funcs.js) до неподвижной точки,
//    с целями косвенных переходов (векторы каналов, задержка BEEPER), взятыми из исполнения в эмуляторе zxdbg;
//  • сверка с исполнением: каждая рутина запускалась в эмуляторе с набором регистров, затем каждый регистр
//    изменялся по одному: изменившиеся регистры входят в «изменяет ∪ сохраняет», влияющие на результат — в «входы»
//    (48K: 122 из 125 исполняемых рутина сошлись; 3 расхождения — артефакты запуска без контекста);
//  • BEEP, BEEPER и рутины калькулятора (STACK-BC, INT-TO-FP, FP-TO-BC, FP-TO-A, PRINT-FP) — по документированным
//    условиям входа/выхода, подтверждены тем же исполнением; routines с внутренними вызовами калькулятора (RST $28)
//    в таблицу не входят — их эффект зависит от литералов;
//  • редактор 128K: только записи, подтверждённые исполнением (статический анализ редактора неполон).
//
// Действует только при совпадении 4-байтовой подписи адреса (ROM48_SIG / ROM128_SIG), как у встроенных меток.
// 48K BASIC: доказано статическим анализом кода ПЗУ (js/funcs.js) и сверено с исполнением в эмуляторе zxdbg
export const ROM48_FX = {
  0x0008: 'iy|h l|', // ERROR-1
  0x0010: 'a a* b c d e f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // PRINT-A-1
  0x0018: '|a f h l|', // GET-CHAR
  0x0020: '|a f h l|', // NEXT-CHAR
  0x0028: 'b h* l*|a b c d d* e e* f h h* l l*|', // FP-CALC
  0x0030: 'a b c d e iy|a b c d e f h l|', // BC-SPACES
  0x0038: 'iy|iy|a b c d e f h l', // MASK-INT
  0x0053: 'iy|h l|', // ERROR-2
  0x0074: '|a h l|', // CH-ADD-1
  0x007D: 'a h l|f h l|', // SKIP-OVER
  0x028E: '|a b c d e f h l|', // KEY-SCAN
  0x02BF: 'iy|a b c d e f h iy l|', // KEYBOARD
  0x031E: 'd e|a b d f h l|', // K-TEST
  0x0333: 'b c d e iy|a b c d f h l|', // K-DECODE
  0x03B5: 'd e h l|a b c d e f ix l|', // BEEPER
  0x03F8: 'd e h l|a b b* c c* d d* e e* f h l|', // BEEP
  0x04C2: 'a a* b b* c c* d d* e e* f f* h h* ix l l*|a a* b b* c c* d d* e e* f f* h h* ix l l*|', // SA-BYTES
  0x0556: 'a a* b b* c c* d d* e e* f f* h h* ix l l*|a a* b b* c c* d d* e e* f f* h h* ix l l*|', // LD-BYTES
  0x05E3: 'b c|a b c f|', // LD-EDGE-2
  0x07CB: 'a* b b* c c* d* e* f* h h* ix iy l l*|a a* b b* c c* d d* e e* f f* h h* ix l l*|', // VR-CONTRL
  0x0802: 'a a* b b* c c* d d* e e* f f* h h* ix iy l l*|a a* b b* c c* d d* e e* f f* h h* ix l l*|', // LD-BLOCK
  0x0808: 'a* b* c* d* e* f* h h* ix iy l l*|a a* b b* c c* d d* e e* f f* h h* ix l l*|', // LD-CONTRL
  0x08B6: 'a a* b* c* d d* e e* f* h* ix iy l*|a a* b b* c c* d d* e e* f f* h h* ix l l*|', // ME-CONTRL
  0x092C: 'a d e f h iy l|a a* b c d e f f* h l|', // ME-ENTER
  0x0970: 'a* b* c* d* e* f* h h* ix iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|ix', // SA-CONTRL
  0x09F4: 'a a* b* c* d d* e e* f* h* iy l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // PRINT-OUT
  0x0A11: 'a a* b b* c* d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // CTRL-CHARS
  0x0A23: 'b c iy|a b c d e f h l|', // PO-BACK-1
  0x0A69: 'a* b b* c c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // PO-QUEST
  0x0A6D: 'a|d e h l|', // PO-TV-2
  0x0AD9: 'a a* b b* c c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // PO-ABLE
  0x0ADC: 'b c h iy l|f|', // PO-STORE
  0x0B03: 'iy|b c f h l|', // PO-FETCH
  0x0B24: 'a a* b b* c c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // PO-ANY
  0x0BDB: 'h iy l|a d e f h|', // PO-ATTR
  0x0C0A: 'a a* b* c* d d* e e* f* h h* iy l l*|a a* b b* c c* d e f f* h h* iy l l*|', // PO-MSG
  0x0C3B: 'a a* b* c* d d* e e* f* h h* iy l l*|a a* b b* c c* f f* h h* iy l l*|d d* e e*', // PO-SAVE
  0x0C41: 'a d e h l|a d e f h l|', // PO-SEARCH
  0x0C55: 'a* b b* c c* d* e* f* h* iy l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // PO-SCR
  0x0D4D: 'a iy|a f h l|', // TEMPS
  0x0D6B: 'a* b* h* iy l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // CLS
  0x0DAF: 'iy|a b c d e f h iy l|', // CL-ALL
  0x0DD9: 'b c iy|a d e f h l|b c', // CL-SET
  0x0DFE: 'e iy|a b c d e f h l|', // CL-SC-ALL
  0x0E44: 'b iy|a c d e f h l|b', // CL-LINE
  0x0E88: 'b c d e h l|a b c d e f h l|', // CL-ATTR
  0x0E9B: 'b|a d f h l|', // CL-ADDR
  0x0EAC: 'c iy|a b c d e f h iy l|', // COPY
  0x0ECD: 'c iy|a b c d e f h iy l|', // COPY-BUFF
  0x0EDF: 'a iy|a b c d e f h iy l|', // CLEAR-PRB
  0x0EF4: 'b h iy l|a b c d e f h iy l|', // COPY-LINE
  0x0F2C: 'a a* b b* c c* d d* e e* f* h* iy l*|a a* b b* c c* d d* e e* f f* h h* ix iy l l*|', // EDITOR
  0x101E: 'a a* b b* c c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // ED-IGNORE
  0x1024: 'iy|f h l|', // ED-ENTER
  0x1031: 'iy|a b c d e f h l|', // ED-EDGE
  0x1097: 'a iy|a b c d e f|h l', // CLEAR-SP
  0x10A8: 'a a* b c e* f* iy|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // KEY-INPUT
  0x111D: 'a a* b c e* f* iy|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // ED-COPY
  0x1190: 'a iy|a d e f h l|', // SET-HL
  0x11A7: 'h l|a b c d e f h l|', // REMOVE-FP
  0x15C4: 'a a* b* c* d d* e e* f* h* iy l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // REPORT-J
  0x15C6: 'a a* b* c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // STRMDATA
  0x15D4: 'a a* b b* c c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // WAIT-KEY
  0x15EF: 'a a* b c d f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // OUT-CODE
  0x1601: 'a iy|a c d e f h iy l|', // CHAN-OPEN
  0x1615: 'h iy l|a c d e f h iy l|', // CHAN-FLAG
  0x162D: 'a d e iy|a b c d e f h iy l|', // CHANCODE
  0x1634: 'a iy|a f h iy l|', // CHAN-K
  0x1642: 'a iy|a f h iy l|', // CHAN-S
  0x164D: 'iy|iy|', // CHAN-P
  0x1652: 'a d e h iy l|a b c d e f h l|', // ONE-SPACE
  0x1664: 'a b c h l|a b c d e f h l|', // POINTERS
  0x168F: 'd e h l|a d e f h l|', // LINE-ZERO
  0x169E: 'a b c d e iy|a b c d e f h l|', // RESERVE
  0x16B0: '|h l|', // SET-MIN
  0x16DB: 'c h l|a f h l|', // INDEXER-1
  0x171E: 'a* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // STR-DATA
  0x1795: 'a* f* h* iy l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // AUTO-LIST
  0x1855: 'a* e f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // OUT-LINE
  0x18B6: 'a h l|a f h l|', // NUMBER
  0x18C1: 'a a* b c d e e* f* h iy l|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // OUT-FLASH
  0x18E1: 'a a* b c d e e* f* iy|a a* b b* c c* d* e* f f* h h* iy l l*|d e', // OUT-CURS
  0x190F: 'h iy l|a b c d e f h l|', // LN-FETCH
  0x1925: 'a* b c d e f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // OUT-SP-2
  0x196E: 'h l|a b c d e f h l|', // LINE-ADDR
  0x1980: 'b c h l|a f h l|', // CP-LINES
  0x198B: 'a a* b b* c c* d d* e e* f f* h h* l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // EACH-STMT
  0x19B8: 'h l|a b c d e f h l|', // NEXT-ONE
  0x19DD: 'a d e h l|a b c d e f h l|', // DIFFER
  0x19E5: 'a d e h l|a b c d e f h l|', // RECLAIM-1
  0x1A1B: 'a a* b c d f* h* iy l*|a a* b b* c c* d* e* f f* h* iy l*|d e h l', // OUT-NUM-1
  0x1E39: 'a a* b* c c* d* e* f* h h* l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // PASS-BY
  0x1E4F: 'a* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // RANDOMIZE
  0x1E67: 'a* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // GO-TO
  0x1E7A: 'a* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // OUT-CMD
  0x1E85: 'a* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // TWO-PARAM
  0x1E94: 'a* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // FIND-INT1
  0x1EED: 'a* h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // GO-SUB
  0x1F05: 'b c d e iy|d e f h l|', // TEST-ROOM
  0x1F54: '|a f|', // BREAK-KEY
  0x2530: 'iy|f|', // SYNTAX-Z
  0x28AB: 'h l|a f h l|', // FN-SKPOVR
  0x2951: 'c iy|a b c d e f h l|', // STK-F-ARG
  0x2AB1: 'a b c d e iy|a f h iy l|', // STK-ST-0
  0x2AEE: 'd e h l|d e h l|', // DE-DE-1
  0x2AF4: 'a* b b* c c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // GET-HLxDE
  0x2BF1: '|a b c d e h l|', // STK-FETCH
  0x2C88: 'a|f|', // ALPHANUM
  0x2C8D: 'a|f|', // ALPHA
  0x2D1B: 'a|f|', // NUMERIC
  0x2D22: 'a|a b c d d* e e* f h l|', // STK-DIGIT
  0x2D28: 'a|a b c d d* e e* f h l|', // STACK-A
  0x2D2B: 'b c|a b c d d* e e* f h l|', // STACK-BC
  0x2D3B: 'a|c d d* e e* f h l|', // INT-TO-FP
  0x2D7F: 'h l|a c d e f h l|', // INT-FETCH
  0x2D8E: 'c d e h l|a f|h l', // INT-STORE
  0x2DA2: 'h l|a b b* c c* d d* e e* f h l|', // FP-TO-BC
  0x2DD5: 'h l|a b b* c c* d d* e e* f h l|', // FP-TO-A
  0x2DE3: 'h l|a a* b b* c c* d d* e e* f f* h l|', // PRINT-FP
  0x2F8B: 'a c|a c f h l|d e', // CA-10A-C
  0x2F9B: 'h l|a f h l|b c', // PREP-ADD
  0x2FBA: 'a d e h l|b b* c c* d d* e e*|a f h h* l l*', // FETCH-TWO
  0x2FDD: 'a a* b b* c c* d d* e e* f* h h* l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // SHIFT-FP
  0x3004: 'd d* e e*|d d* e e* f|', // ADD-BACK
  0x300F: 'a a* b* c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // subtract
  0x3014: 'a a* b b* c c* d d* e e* f f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // addition
  0x30A9: 'd e h l|a f h l|b c', // HL-HLxDE
  0x30C0: 'a h l|a f h l|', // PREP-M-D
  0x30CA: 'a* b* c* d d* e e* f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // multiply
  0x31AF: 'a* d e f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // division
  0x3214: 'd e h l|a b c d e f h l|', // truncate
  0x3293: 'd e h l|a b c d e f h l|', // RE-ST-TWO
  0x3297: 'h l|a b c f h l|d e', // re-stack
  0x32C5: 'a a* b d e f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // CONSTANTS
  0x32D7: 'a a* c d e f f* h h* iy l l*|a a* b b* c c* d d* e e* f f* h h* iy l l*|', // CALCADDR
  0x335B: 'b h* l*|a b c d d* e e* f h h* l l*|', // CALCULATE
  0x33A2: 'a* b b* c c* d d* e e* f* h h* l l*|a a* b b* c c* d d* e e* f f* h h* l l*|', // fp-calc-2
  0x33A9: 'd e iy|b c f|d e h l', // TEST-5-SP
  0x33B4: 'h iy l|b c d e f h l|', // STACK-NUM
  0x33C0: 'd e h iy l|b c d e f h l|', // duplicate
  0x33C6: 'd e h* iy l*|a b c d e f h h* l l*|', // stk-data
  0x3406: 'a h l|a b c f h l|', // LOC-MEM
  0x346E: 'a h l|a b c f h l|d e', // negate
  0x34E9: 'a h l|a f|b c h l', // TEST-ZERO
  0x34F9: 'a h l|a f h l|', // greater-0
  0x350B: 'h l|a f|h l', // FP-0-1
  0x351B: 'a d e h l|a d e f h l|', // no-or-no
  0x35BF: '|d e f h l|', // STK-PNTRS
};

// редактор 128K: только записи, подтверждённые исполнением (нагрузка регистров по одному)
export const ROM128_FX = {
  0x0A3E: '|a f|', // TEST-BREAK
  0x0A4A: 'iy|a b c f h l|', // CHAN-DUR-PTRS
  0x0A4F: 'iy|a b c f h l|', // CHAN-PTRS
  0x0A67: 'h l|d e h ix l|', // CHAN-ADDR
  0x0A6E: 'iy|h l|', // CHAN-NEXT
  0x0AC5: 'h ix l|a f h ix l|', // PLAY-GET-CHAR
  0x0DF0: 'a|b c f h l|', // PLAY-ID-CMD
  0x0E7C: 'd e||b c', // SOUND-SET-REG
  0x0E93: 'iy|a b c d e f h ix iy l|', // SOUND-OFF
  0x0EE3: 'h ix l|a f h l|b c d e', // PLAY-CUR-CHAR
  0x0F91: 'iy|a b c d e f h iy l|', // PLAY-MIN-DUR
  0x116E: 'ix|a b c d e f l|', // MIDI-PLAY
  0x118D: 'ix|a b c d e f l|', // MIDI-OFF
  0x11A3: 'a|a b c d e f l|', // MIDI-SEND
  0x16AC: 'a b d e|a f h l|d e', // ED-INS-RIGHT
  0x16C1: 'a a* b b* c c* d d* e e* f f* h h* l l*|a a* b b* c c* d* e* f f* h h* l l*|d e', // ED-INS-LEFT
  0x1C64: 'a|a f|b c h l', // PAGE-RAM-BANK
  0x1C81: 'ix|a b c d e f h l|', // PHYS-BANK-TABLE
  0x1C87: 'ix|a b d e f h l|', // COMPARE-NAMES
  0x1D12: '|a b c d e f h ix l|', // CAT-FIND
  0x1D56: 'ix|a b c d e f h ix l|', // CAT-UPDATE
  0x21EF: 'a c h iy l|a c f h l|', // CLS
  0x2297: 'a f|a f h l|', // IS-LET
  0x22AB: 'a|a b f h l|', // IS-OPERATOR
  0x22CB: 'a|f|', // IS-FUNCTION
  0x22E0: 'a h l|a b f h l|', // IS-NUMERIC-EXPR
  0x230A: 'a|f|', // IS-NUMERIC-CHAR
  0x2584: '|a b d e f h ix l|', // INIT-MODE
  0x26E7: 'b c|a b c d e f h l|', // BEEP-ERROR
  0x26FA: 'a b c ix|a b c d e f h ix l|', // BEEP-SUCCESS
  0x28BE: '|a b d e h ix l|', // CURSOR-RESET
  0x28DF: '|a b d e h l|', // INIT-LOWER-SCREEN
  0x28E8: '|a b d e h l|', // INIT-MAIN-SCREEN
  0x29EC: 'f ix|a b c f h l|d e', // CURSOR-REMOVE
  0x29F2: 'ix|a b c h l|', // CURSOR-SHOW
  0x29F8: 'a b c ix|h l|a b c f', // CURSOR-DISPLAY
  0x2A07: '|a b c h l|', // CURSOR-FETCH
  0x2A11: 'a b c|h l|', // CURSOR-STORE
  0x2A1A: 'b c|a d e f|h l', // CUR-CHAR
  0x2BD4: 'b c|a b f|d e h l', // FIND-POS-FROM-COL
  0x2BDF: 'b c d e h l|a b d e f h l|', // FIND-POS-LEFT
  0x2E63: 'b d e|a b f h l|', // FIRST-EDITABLE-RIGHT
  0x2E7B: 'b d e|a f h l|', // FIRST-EDITABLE-LEFT
  0x3084: 'f ix|a b c f h l|', // DELETE-TO-LINE-END
  0x3095: 'b c|a b d e f h l|', // DELETE-START
  0x30B4: 'c|d e h l|a f', // PREV-CHAR-EXISTS
  0x30C6: 'b c|f h l|d e', // SLEB-ROW-ADDR
  0x30D6: '|a b d e h l|', // BSLEB-DEFAULTS
  0x311E: 'b c d e|a a* b c d e f f* h l|', // BSLEB-SHIFT-UP
  0x316E: 'a h l|a f h l|b c d e', // BSLEB-SHIFT-DOWN
  0x31C3: 'c|d e h l|', // BSLEB-INSERT-CHAR
  0x31C9: 'a* b* c* d* e* f* h* l*|a a* b* c* d* e* f f* h h* l l*|b c d e', // BSLEB-ROW-ADDR
  0x3222: '|a b d e h l|', // ASLEB-DEFAULTS
  0x326A: 'd e|a a* f f* h l|b c d e', // ASLEB-DEC-COUNT
  0x32B7: 'c|d e h l|', // SHIFT-ROW-TO-ASLEB
  0x3331: 'a b c d e|a b c d e f h l|', // COPY-LINE-OFFSCREEN
  0x33C3: 'h l|a b c d e f h l|', // COPY-KEYWORD
  0x3495: 'a b d e h ix l|a b f h ix l|', // NEXT-LINE-NUM-STR-2
  0x34CF: 'h l|d e f h l|', // FIND-LINE-NUM-2
  0x34E0: 'b c h l|a f h l|', // CHECK-PROG-END
  0x34EA: '||h l', // CP-LINE-NUM
  0x35CC: 'b d e|a b f h l|', // PUT-CHAR
  0x35F4: 'd e|a b f h l|', // NULL-ROW-REST
  0x3640: 'b c ix||a b c d e f h l', // SCROLL-DOWN
  0x377E: 'a d e f* h l|a b c d e f f* h l|', // MENU-SCREEN-RESTORE
  0x3A88: '|a b d e h l|', // CURSOR-INIT-MAIN
  0x3A96: 'a ix|a f|', // PRINT-A-AND-D
  0x3AC6: 'b d e h ix l|a a* b c d e f f* h l|', // SCROLL-UP-2
  0x3ACD: 'a b d e h ix l|a a* b c d e f f* h l|', // SCROLL-DOWN-2
  0x3B94: 'b c ix|a b c f|', // ROWS-COLS-TO-END
  0x3B98: 'b ix|a b f|', // ROWS-TO-END
  0x3BA0: 'a b c|a d e f h l|b c', // ATTR-ADDR
  0x3DC6: 'a|f|', // IS-LOWER
};

import { ROM48_SIG, ROM128_SIG, sigMatch } from './romlabels.js';
import { T } from './i18n.js';

// атомы → имена пар/регистров в фиксированном порядке (AF BC DE HL IX IY …); один байт пары — сам байт
export function atomPairs(atoms) {
  return [['a', 'f', 'AF'], ['b', 'c', 'BC'], ['d', 'e', 'DE'], ['h', 'l', 'HL'], ['ix', 'ix', 'IX'], ['iy', 'iy', 'IY'], ['i', 'i', 'I'], ['r', 'r', 'R']]
    .map(([x, y, n]) => x === y ? (atoms.includes(x) ? n : null) : atoms.includes(x) && atoms.includes(y) ? n : atoms.includes(x) ? x.toUpperCase() : atoms.includes(y) ? y.toUpperCase() : null)
    .filter(Boolean);
}
// эффекты рутины ПЗУ одной строкой: «IN DE HL → MOD AF BC DE HL (сохраняет BC), альтернативные»
// эффекты рутины ПЗУ одной строкой: «IN DE HL → MOD AF BC DE HL (сохраняет BC), альтернативные»
export function romFxHint(fx) {
  const main = l => l.filter(a => !a.includes("'")), alt = l => l.filter(a => a.includes("'"));
  const out = atomPairs(main(fx.out)), keep = atomPairs(main(fx.keep)), ins = atomPairs(main(fx.in).filter(a => a !== 'iy' && a !== 'ix'));
  let s = (ins.length ? T('IN {0} → ', (ins.join(' '))) : '') + (out.length ? T('MOD {0}', (out.join(' '))) : T('регистры не меняет'));
  if (keep.length) s += T(' (сохраняет {0})', (keep.join(' ')));
  if (alt(fx.out).length) s += T(', альтернативные');
  return s;
}

// 'a b*|d e|' → { in, out, keep } (b* → b')
const FX_CACHE = new Map();
export function fxAtoms(s) {
  let fx = FX_CACHE.get(s);
  if (!fx) {
    const p = s.split('|'), arr = x => x ? x.split(' ').map(a => a.replace('*', "'")) : [];
    fx = { in: arr(p[0]), out: arr(p[1]), keep: arr(p[2]) };
    FX_CACHE.set(s, fx);
  }
  return fx;
}

// страница ПЗУ → { адрес: { in, out, keep } } по профилю, слотам и фактическому содержимому ПЗУ.
// Роль слота выбирает таблицу (b48/b3 → 48K BASIC, ed → редактор 128K); подпись адреса должна совпасть
export function romFxPages(prof, mem, romBase, romSrc) {
  const out = new Map();
  prof.roms.forEach((s, i) => {
    const src = romSrc && romSrc[i];
    if (!src) return;
    const T = src.role === 'ed' ? [ROM128_FX, ROM128_SIG] : (src.role === 'b48' || src.role === 'b3') ? [ROM48_FX, ROM48_SIG] : null;
    if (!T) return;
    const base = (romBase + i) * 16384, fx = {};
    for (const a in T[0]) if (T[1][a] && sigMatch(mem, base, +a, T[1][a])) fx[+a] = fxAtoms(T[0][a]);
    if (Object.keys(fx).length) out.set(romBase + i, fx);
  });
  return out;
}

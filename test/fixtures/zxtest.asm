; zxtest.asm — тестовая фикстура zxdbg: небольшая программа для 128K, на которой работают тесты
; отладчика (шаги, брейкпоинты, обратная отладка, анализ, экспорт, сессия). Не зависит от чужих демо и ПЗУ.
;
; Устройство:
;   банк 2 ($8000)   START (инициализация, IM 2, главный цикл), подпрограммы, данные, BEAT ($94F0), обработчик IM 2 ($BE80)
;   банк 0 ($C000)   код, вызываемый через FAR_CALL (переключение банков): заливка верхней трети экрана
;   банк 3 ($C000)   «шум» в нижней трети экрана — тоже через FAR_CALL
;   банк 1, 4        таблицы — для анализа в чужих окнах
; Закреплены ASSERT'ами (на них ссылаются тесты): ld (nn),a в START+0x1D (3 байта), call mix8 в START+0x26,
;   call AY_INIT в START+0x26 и call mix8 в START+0x29, mix8 = $80E3 (ret в $80F0),
;   BEAT = $94F0, IM2HANDLER = $BE80, VECTORS = $BD00.
;
; Сборка:  bash test/fixtures/build.sh   (нужен sjasmplus)  →  zxtest.sna (128K), zxtest.sym, zxtest.lst

        DEVICE ZXSPECTRUM128
        MMU 3, 3                         ; окно $C000 — банк 3 (такое же значение #7FFD будет в снимке)

; ===================== банк 2, окно $8000 =====================
        ORG $8000

START   di                              ; $8000  прерывания настраиваем сами
        ld sp, STACK                    ; $8001
        im 2                            ; $8004
        ld a, $bd                       ; $8006  I = $BD: таблица векторов $BD00-$BE00
        ld i, a                         ; $8008
        ld hl, VECTORS                  ; $800A
        ld de, VECTORS + 1              ; $800D
        ld bc, $0100                    ; $8010
        ld (hl), $80                    ; $8013
        ldir                            ; $8015
        ld (hl), $be                    ; $8017  257-й байт = $BE: обработчик $BE80 при любом значении шины
        xor a                           ; $8019
        ld (tick), a                    ; $801A
        ASSERT $ == $801D
        ld ($b9ff), a                   ; $801D  3 байта — в тестах адрес внутри инструкции
        ld (lastframe), a               ; $8020
        ld hl, BYTES_TAB                ; $8023  mix8 хеширует 8 байт по HL
        ASSERT $ == $8026
        call AY_INIT                    ; $8026  шаг «через call» в тестах: возврат на $8029
        call mix8                       ; $8029  второй call подряд: step into → $80E3, step out → $802C
        ei                              ; $802C
        ld a, (framectr)                ; $802D
        ld (lastframe), a               ; $8030
.sync   call FRAME_WAIT                 ; $8033  ждём первого прерывания; в графе блоков — цикл на самом блоке
        jr nc, .sync                    ; $8036
        ld a, 0                         ; $8038  заголовок рисует код банка 0
        ld hl, B0_TITLE                 ; $803A
        call FAR_CALL                   ; $803D
        call MAIN                       ; $8040  главный цикл — отдельная функция, не возвращается
        halt                            ; $8043  конец START: в графе блоков — блок с halt
        ASSERT $ == MAIN                ; главный цикл должен начинаться на MAIN (на него ссылаются тесты)
MAIN    call FRAME_WAIT                 ; ждём кадра: пока не настал — CY=0
        jr nc, MAIN                     ; блок с условным переходом на себя
        call BEAT                       ; вызов BEAT: MAIN + 5
        jp MAIN

FRAME_WAIT                              ; CY=1 — счётчик кадров сменился с прошлого вызова
        ld a, (framectr)
        ld b, a
        ld a, (lastframe)
        cp b
        ld a, b
        ld (lastframe), a
        ret

; ---- вызов в другом банке: A = банк, HL = адрес в окне $C000; на входе прерывания разрешены ----
FAR_CALL
        di
        ex af, af'
        ld a, (curbank3)
        push af
        ex af, af'
        call SETBANK3
        ld de, FAR_RET
        push de
        jp (hl)
FAR_RET
        pop af
        ld (curbank3), a
        ld b, $7f
        ld c, $fd
        out (c), a
        ei
        ret

SETBANK3                                ; A = банк в окно $C000 (биты ПЗУ и экрана — из curbank3); A сохраняется
        ld l, a                         ; L = банк (C нужен для номера порта #7FFD)
        ld a, (curbank3)
        and $f8
        or l
        ld (curbank3), a
        ld b, $7f
        ld c, $fd
        out (c), a
        ld a, l
        ret

FILL16                                  ; HL = адрес, A = байт, BC = длина (>=1)
        ld (hl), a
        dec bc
        ld e, l
        ld d, h
        inc de
        ldir
        ret

AT_LINE                                 ; A = строка растра 0..191 -> HL = адрес 32 байт этой строки
        ld c, a
        ld b, 0
        sla c                            ; BC = 2 * строка
        rl b
        ld ix, LINE_TAB
        add ix, bc
        ld a, (ix + 0)
        ld h, (ix + 1)
        ld l, a
        ret

PIX_STRIPE                              ; A = строка растра, C = узор: строка 32 байта в экране
        call AT_LINE
        ld a, c
        ld bc, $0020
        jp FILL16

TONE_SET                                ; тон канала A: период = $0400 + tick*4 (слышен, если включён звук)
        ld a, (tick)
        add a, a
        add a, a
        ld e, a
        ld a, 1
        call AY_REG
        ld e, $04
        ld a, 0
        call AY_REG
        ret

AY_INIT                                 ; тишина до первого кадра: громкости каналов A, B, C = 0
        ld a, 8
        ld e, 0
        call AY_REG
        inc a                           ; регистр 9, затем 10
        call AY_REG
        inc a
        call AY_REG
        ret

AY_REG                                  ; A = регистр AY, E = значение (порты #FFFD и #BFFD)
        push bc
        push af
        ld bc, $fffd
        out (c), a
        ld b, $bf
        out (c), e
        pop af
        pop bc
        ret

        ASSERT $ <= $80E3

        ORG $80E3
mix8                                    ; $80E3. Хеш: seed ^= 8 байт по HL (HL += 8); портит BC
        ld bc, $0800                    ; $80E3
        ld a, (seed)                    ; $80E6
.loop   xor (hl)                        ; $80E9
        inc hl                          ; $80EA
        djnz .loop                      ; $80EB
        ld (seed), a                    ; $80ED
        ASSERT $ == $80F0
        ret                             ; $80F0  последняя инструкция mix8 (step назад из точки возврата)

SCROLL_ATTR                             ; «комета» по 12-й строке атрибутов: клетка переключается каждые 32 кадра
        ld a, (tick)
        and $1f
        ld e, a
        ld d, 0
        ld hl, ATTRS + 12 * 32
        add hl, de
        ld a, (hl)
        xor $47
        ld (hl), a
        ret

SIN8                                    ; A = фаза 0..255 -> A = sin(-127..127)
        ld e, a
        ld d, 0
        ld hl, SIN_TAB
        add hl, de
        ld a, (hl)
        ret

        ASSERT $ <= $9000
; ---- данные ----
        ORG $9000
LINE_TAB                                ; 192 слов: адрес растровой строки
        DUP 192
        dw $4000 | (((($ - LINE_TAB) >> 1) >> 3) << 11) | (((($ - LINE_TAB) >> 1) & 7) << 5)
        EDUP
        ASSERT $ == LINE_TAB + 384

        ORG $9200
SIN_TAB                                 ; 256 байт: sin(i*360/256)*127, старший бит — знак
        db $00, $03, $06, $09, $0c, $10, $13, $16, $19, $1c, $1f, $22, $25, $28, $2b, $2e
        db $31, $33, $36, $39, $3c, $3f, $41, $44, $47, $49, $4c, $4e, $51, $53, $55, $58
        db $5a, $5c, $5e, $60, $62, $64, $66, $68, $6a, $6b, $6d, $6f, $70, $71, $73, $74
        db $75, $76, $78, $79, $7a, $7a, $7b, $7c, $7d, $7d, $7e, $7e, $7e, $7f, $7f, $7f
        db $7f, $7f, $7f, $7f, $7e, $7e, $7e, $7d, $7d, $7c, $7b, $7a, $7a, $79, $78, $76
        db $75, $74, $73, $71, $70, $6f, $6d, $6b, $6a, $68, $66, $64, $62, $60, $5e, $5c
        db $5a, $58, $55, $53, $51, $4e, $4c, $49, $47, $44, $41, $3f, $3c, $39, $36, $33
        db $31, $2e, $2b, $28, $25, $22, $1f, $1c, $19, $16, $13, $10, $0c, $09, $06, $03
        db $00, $fd, $fa, $f7, $f4, $f0, $ed, $ea, $e7, $e4, $e1, $de, $db, $d8, $d5, $d2
        db $cf, $cd, $ca, $c7, $c4, $c1, $bf, $bc, $b9, $b7, $b4, $b2, $af, $ad, $ab, $a8
        db $a6, $a4, $a2, $a0, $9e, $9c, $9a, $98, $96, $95, $93, $91, $90, $8f, $8d, $8c
        db $8b, $8a, $88, $87, $86, $86, $85, $84, $83, $83, $82, $82, $82, $81, $81, $81
        db $81, $81, $81, $81, $82, $82, $82, $83, $83, $84, $85, $86, $86, $87, $88, $8a
        db $8b, $8c, $8d, $8f, $90, $91, $93, $95, $96, $98, $9a, $9c, $9e, $a0, $a2, $a4
        db $a6, $a8, $ab, $ad, $af, $b2, $b4, $b7, $b9, $bc, $bf, $c1, $c4, $c7, $ca, $cd
        db $cf, $d2, $d5, $d8, $db, $de, $e1, $e4, $e7, $ea, $ed, $f0, $f4, $f7, $fa, $fd
        ASSERT $ == SIN_TAB + 256

        ORG $94F0
BEAT                                    ; $94F0. Каждый кадр: рамка, полоса в растре, комета, тон, шум (каждый 16-й кадр)
        ld a, (tick)
        inc a
        ld (tick), a
        and 7
        out ($fe), a
        ld a, (tick)
        and $0f
        ld c, a                         ; узор = tick (младшие 4 бита)
        add a, a
        add a, a
        add a, a                        ; строка = (tick & $0f) * 8 (0..120)
        call PIX_STRIPE
        call SCROLL_ATTR
        call TONE_SET
        ld a, (tick)
        and $0f
        ret nz
        ld a, 3
        ld hl, B3_NOISE
        jp FAR_CALL

        ORG $9800
BYTES_TAB                               ; 0..255: в тестах поиска есть любой байт
        DUP 256
        db ($ - BYTES_TAB) & $ff
        EDUP
        ASSERT $ == BYTES_TAB + 256

HELLO_TXT  db "zxdbg test fixture", 0

; ===================== банк 0, окно $C000 =====================
        MMU 3, 0
        ORG $c000
B0_TITLE                                ; верхняя треть экрана: шахматка, белым по чёрному
        ld hl, $4000
        ld bc, $0400                    ; верхние 64 строк растра: успеваем до конца кадра, не теряя прерывание
        ld a, $aa
        call FILL16
        ld hl, ATTRS
        ld bc, $0300
        ld a, $07
        call FILL16
        ret

; ===================== банк 1, окно $C000 =====================
        MMU 3, 1
        ORG $c000
B1_TAB                                  ; таблица в чужом банке: 512 байт
        DUP 512
        db (($ - B1_TAB) * 37 + (($ - B1_TAB) >> 3)) & $ff
        EDUP

; ===================== банк 3, окно $C000 =====================
        MMU 3, 3
        ORG $c000
B3_NOISE                                ; нижняя треть экрана: «шум» по счётчику кадров
        ld a, (framectr)
        ld e, a
        add a, a
        add a, e
        xor $5a
        ld hl, $6000
        ld bc, $0400                    ; успеваем до следующего прерывания
        call FILL16
        ret

; ===================== банк 4, окно $C000 =====================
        MMU 3, 4
        ORG $c000
B4_TAB                                  ; ещё одна таблица: 1024 байта
        DUP 1024
        db ((($ - B4_TAB) >> 2) ^ (($ - B4_TAB) * 11)) & $ff
        EDUP

; ===================== банк 2: переменные, векторы, обработчик, стек =====================
        MMU 3, 3
        ORG $bd00
VECTORS  ds 257, $00                    ; заполняется в START: $80 ×256, затем $BE
        ASSERT $ == $be01

        ORG $be10
framectr  db 0                          ; +0  счётчик кадров (IM 2)
tick      db 0                          ; +1  счётчик BEAT
lastframe db $ff                       ; +2  последний увиденный кадр
seed      db $a5                       ; +3  хеш mix8
keyrow    db $ff                       ; +4  строка клавиатуры #FE из обработчика
curbank3  db 3                          ; +5  текущее значение #7FFD

        ORG $be80
IM2HANDLER                              ; $BE80. 50 Гц: счётчик кадров, тон AY, клавиатура
        push af
        push bc
        push de
        push hl
        ld hl, framectr
        inc (hl)
        ld a, 0
        ld e, (hl)
        call AY_REG
        ld a, 8
        ld e, 8
        call AY_REG
        in a, ($fe)
        ld (keyrow), a
        pop hl
        pop de
        pop bc
        pop af
        ei
        ret

STACK   equ $bfd0                       ; стек растёт вниз от $BFCF
ATTRS   equ $5800                       ; атрибуты экрана (банк 5)

        MMU 3, 3                         ; снимок: экран в банке 5, банк 3 в окне $C000; ПЗУ 0 — правка байта #7FFD в build.sh
        SAVESNA "zxtest.sna", START

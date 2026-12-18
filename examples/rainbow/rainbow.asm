; rainbow.asm — zxdbg example: a small self-contained ZX Spectrum program (no ROM calls).
; It fills the bitmap with a checkerboard, paints the attribute rows with a rainbow
; (BRIGHT on every other row) and cycles the border colour. Loops, a subroutine, HALT,
; a port write and a memory variable — enough for breakpoints, the stack view, the
; trace and the block graph to have something to show.
;
; Build:  examples/rainbow/build.sh   (needs sjasmplus + python3)  →  build/rainbow.{tap,sna,sym,lst,bin}
; Tape:   type LOAD "" (48K, real ROM): the BASIC loader loads the code and starts it;
;         or just open build/rainbow.sna in zxdbg.

        ORG $8000

; ---- interrupts the ROM way: IM 1, vector page $3F (HALT below waits for it) ----
start   im 1
        ld a, $3f
        ld i, a
        ei

; ---- pixels: 8-pixel checkerboard over the whole 6144-byte bitmap ----
        ld hl, $4000
        ld de, $4001
        ld bc, $17ff
        ld (hl), $aa
        ldir

; ---- attributes: PAPER = row mod 8, BRIGHT on even colours ----
        ld hl, $5800
        ld b, 24                ; 24 text rows
rows    ld a, b
        dec a
        and 7                   ; paper colour 0..7
        bit 0, a
        jr z, dim
        or $40                  ; BRIGHT
dim     ld c, 32                ; 32 cells per row
fill    ld (hl), a
        inc hl
        dec c
        jr nz, fill
        djnz rows

; ---- main loop: border rainbow, five frames per colour ----
loop    ld a, (colour)
        inc a
        and 7
        ld (colour), a
        out ($fe), a            ; border colour in bits 0..2
        call delay              ; pushes the return address — watch the stack view
        jr loop

; delay: 5 × HALT — returns when five interrupt frames have passed
delay   ld b, 5
wait    halt                    ; waits for the INT signal
        djnz wait
        ret

colour  db 0                    ; current border colour


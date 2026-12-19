// Round-trip декодер → текст → ассемблер для всех опкодов (включая недокументированные).
import { decode, text, assemble, format } from '../js/disasm.js';
let ok = 0, bad = 0, skipped = 0;
const fails = [];
function check(code, label) {
  const mem = a => code[(a - 0x8000) & 0xFFFF] ?? 0;
  const d = decode(0x8000, mem);
  if (d.waste || d.flow === 'nop' || (d.undoc && code[0] === 0xED) || (d.undoc && code[0] !== 0xED && code[1] === 0xCB && code[3] >= 0x40 && (code[3] & 7) !== 6)) { skipped++; return; }
  let t;
  try { t = text(d); } catch (e) { fails.push(`${label}: text: ${e.message}`); bad++; return; }
  try {
    const b = assemble(t, 0x8000);
    let same = b.length === d.len && b.every((v, i) => v === code[i]);
    if (!same) { try { same = text(decode(0x8000, a => b[a - 0x8000] ?? 0)) === t; } catch { same = false; } }   // та же инструкция в другой кодировке (ED 63 ↔ 22)
    if (same) ok++; else { bad++; fails.push(`${label}: «${t}» → ${[...b].map(x => x.toString(16)).join(' ')} (ожидалось ${code.map(x => x.toString(16)).join(' ')})`); }
  } catch (e) { bad++; fails.push(`${label}: «${t}»: ${e.message}`); }
}
const tail = [0x3d, 0x12, 0x05, 0x7e];
for (let op = 0; op < 256; op++) {
  check([op, ...tail], `op ${op.toString(16)}`);
  for (const pre of [0xDD, 0xFD]) {
    check([pre, op, ...tail], `${pre.toString(16)} ${op.toString(16)}`);
    check([pre, 0xCB, 0x3d, op], `${pre.toString(16)} cb ${op.toString(16)}`);
  }
  check([0xCB, op], `cb ${op.toString(16)}`);
  check([0xED, op, ...tail], `ed ${op.toString(16)}`);
}
// документированные опкоды обязаны декодироваться в настоящие команды (не nop, не undoc).
// Регресс: sbc hl,de / adc hl,de / sbc hl,sp показывались как nop из-за ошибки в условии z === 2.
{
  const dec = (code) => { const mem = a => code[a - 0x8000] ?? 0; return decode(0x8000, mem); };
  const need = (code, label) => { const d = dec(code); if (d.flow === 'nop' || d.undoc) { bad++; fails.push(`${label}: декодировано как «${d.mnem}»${d.undoc ? ' (undoc)' : ''}`); } };
  for (let op = 0; op < 256; op++) {
    if (op !== 0xDD && op !== 0xFD && op !== 0xCB && op !== 0xED) need([op, 0x3d, 0x12, 0x05, 0x7e], `op ${op.toString(16)}`);
    if ((op & 0xF8) !== 0x30) need([0xCB, op], `cb ${op.toString(16)}`);
  }
  let ED_DOC = [];
  for (const r of [0, 1, 2, 3, 4, 5, 7]) { ED_DOC.push(0x40 | r << 3, 0x41 | r << 3); }        // in r,(c) / out (c),r
  for (const rp of [0, 1, 2, 3]) ED_DOC.push(0x42 | rp << 4, 0x4A | rp << 4, 0x43 | rp << 4, 0x4B | rp << 4);   // sbc/adc hl,rp; ld (nn),rp / ld rp,(nn) — rp = bc, de, hl, sp, все документированы
  ED_DOC.push(0x44, 0x45, 0x4D, 0x46, 0x56, 0x5E, 0x47, 0x4F, 0x57, 0x5F, 0x67, 0x6F);
  for (const b of [0xA0, 0xA1, 0xA2, 0xA3, 0xA8, 0xA9, 0xAA, 0xAB, 0xB0, 0xB1, 0xB2, 0xB3, 0xB8, 0xB9, 0xBA, 0xBB]) ED_DOC.push(b);
  for (const op of ED_DOC) need([0xED, op, 0x34, 0x12, 0x05, 0x7e], `ed ${op.toString(16)}`);
  const t52 = text(dec([0xED, 0x52, 0, 0])); if (t52.replace(/\s+/g, ' ') !== 'sbc hl, de') { bad++; fails.push(`ed 52: «${t52}»`); }
  // недокументированные ED — ровно nop: x=0 и x=3
  for (let op = 0; op < 256; op++) {
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7;
    const undocNop = x === 0 || x === 3 || (x === 1 && z === 7 && y >= 6) || (x === 2 && !(z < 4 && y >= 4));
    const d = dec([0xED, op, 0x34, 0x12]);
    if (undocNop && (d.mnem !== 'nop' || !d.undoc)) { bad++; fails.push(`ed ${op.toString(16)}: ожидался undoc nop, получено «${d.mnem}»`); }
    if (!undocNop && !ED_DOC.includes(op) && d.mnem === 'nop') { bad++; fails.push(`ed ${op.toString(16)}: nop, но это undocumented-alias`); }
  }
}

// ассемблер (правка в дизасемблере, подстановка операндов): формы с ix/iy, относительные адреса, ошибки.
// Регрессы: push ix собирался как push hl; jr с одним операндом требовал register-пару; jp (ix+d) «собирался»
{
  const A = (src, res) => { try { return [...assemble(src, 0x8000, res)].map(x => x.toString(16).padStart(2, '0')).join(' '); } catch (e) { return 'ERR ' + e.message; } };
  const need = (got, want, label) => { if (got === want) ok++; else { bad++; fails.push(`${label}: «${got}» (ожидалось «${want}»)`); } };
  need(A('push ix'), 'dd e5', 'push ix'); need(A('pop iy'), 'fd e1', 'pop iy'); need(A('push hl'), 'e5', 'push hl'); need(A('pop af'), 'f1', 'pop af');
  need(A('ex (sp),ix'), 'dd e3', 'ex (sp),ix'); need(A('ex (sp),hl'), 'e3', 'ex (sp),hl');
  need(A('jp (ix)'), 'dd e9', 'jp (ix)'); need(A('jp (iy)'), 'fd e9', 'jp (iy)'); need(A('jp (hl)'), 'e9', 'jp (hl)');
  need(A('jr 0x8005'), '18 03', 'jr abs'); need(A('jr nz, 0x8005'), '20 03', 'jr nz'); need(A('jr $'), '18 fe', 'jr $'); need(A('djnz $'), '10 fe', 'djnz'); need(A('djnz $+4'), '10 02', 'djnz вперёд');
  need(A('ld (0x9000),hl'), '22 00 90', 'ld (nn),hl'); need(A('ld hl,(0x9000)'), '2a 00 90', 'ld hl,(nn)'); need(A('sbc hl,de'), 'ed 52', 'sbc hl,de'); need(A('ld (ix+3),0x12'), 'dd 36 03 12', 'ld (ix+3),n');
  need(A('ld a, (label)', () => 0x5C00), '3a 00 5c', 'метка в (nn)'); need(A('call label', () => 0x9000), 'cd 00 90', 'call метка');
  need(A('jp (ix+2)').startsWith('ERR'), true, 'jp (ix+2) — не существует'); need(A('jr (hl)').startsWith('ERR'), true, 'jr (hl)');
  need(A('jr x', () => NaN).startsWith('ERR'), true, 'jr на нечисловую метку'); need(A('ld (ix+3),ix').startsWith('ERR'), true, 'ld (ix+3),ix');
  need(A('db 0xDD, 0xE5'), 'dd e5', 'db');
  // декодер те же байты читает обратно
  const dec = code => { const mem = a => code[a - 0x8000] ?? 0; return text(decode(0x8000, mem)); };
  need(dec([0xDD, 0xE5]), 'push ix', 'decode push ix'); need(dec([0xFD, 0xE1]), 'pop iy', 'decode pop iy'); need(dec([0xDD, 0xE3]), 'ex (sp), ix', 'decode ex (sp),ix');
  need(dec([0xED, 0x63, 0, 0x80]), 'ld ($8000), hl', 'decode ED 63'); need(dec([0x22, 0, 0x80]), 'ld ($8000), hl', 'decode 22');
  need(dec([0xDD, 0xDD, 0x21, 0, 0x80]), 'ld ix, $8000', 'decode DD DD 21');
}
// примеры форматирования: метки вместо адресов, токены для подсветки
const mem = a => [0xDD, 0x36, 0x03, 0x12, 0x21, 0x00, 0x80, 0xCD, 0x20, 0x80, 0x38, 0x10][a - 0x8000] ?? 0;
const fmt = [];
for (let a = 0x8000; a < 0x8008;) { const d = decode(a, mem); fmt.push(JSON.stringify(format(d, { label: v => v === 0x8000 ? 'START' : v === 0x8020 ? 'ay_sel' : null }))); a += d.len; }
if (fmt.length !== 3 || !/"k":"mem","s":"\(ix\+\$03\)"/.test(fmt[0]) || !/"k":"lbl","s":"START"/.test(fmt[1]) || !/"k":"lbl","s":"ay_sel"/.test(fmt[2])) { bad++; fails.push(`format: ${fmt.join(' ')}`); }
for (const f of fails.slice(0, 40)) console.log('  ' + f);
// v1.0.2: регрессы ревью ассемблера/декодера
const asmS = (src, addr = 0x8000) => { try { return [...assemble(src, addr)].map(x => x.toString(16).padStart(2, '0')).join(' '); } catch (e) { return 'throw'; } };
for (const [src, want] of [
  ['add hl,ix', 'throw'], ['add ix,hl', 'throw'], ['add hl,bc', '09'], ['add ix,bc', 'dd 09'], ['add ix,ix', 'dd 29'], ['add iy,sp', 'fd 39'],
  ['set 0,(ix+5),b', 'dd cb 05 c0'], ['res 0,(ix+5),b', 'dd cb 05 80'], ['set 7,(iy-1),a', 'fd cb ff ff'], ['rlc (ix+5),b', 'dd cb 05 00'],
  ['rlc b,(ix+5)', 'throw'], ['res 0,b,(ix+5)', 'throw'], ['set 0,(hl)', 'cb c6'], ['bit 0,a', 'cb 47'], ['bit 0,(ix+5),c', 'dd cb 05 41'],
  ['ld (hl),(hl)', 'throw'], ['ld (hl),b', '70'], ['ld b,(hl)', '46'], ['ld (ix+5),b', 'dd 70 05'],
]) { const got = asmS(src); if (got === want) ok++; else { bad++; fails.push(`asm «${src}»: ${got} (ожидалось ${want})`); } }
{ const mem = [0xED, 0x67, 0xED, 0x6F, 0], r1 = decode(0x8000, a => mem[a - 0x8000] ?? 0), r2 = decode(0x8002, a => mem[a - 0x8000] ?? 0);
  if (r1.mnem === 'rrd' && !r1.ops.length && r2.mnem === 'rld' && !r2.ops.length && text(r1) === 'rrd' && text(r2) === 'rld' && asmS('rrd') === 'ed 67') ok++;
  else { bad++; fails.push(`rrd/rld: «${text(r1)}» → ${asmS(text(r1))} / «${text(r2)}»`); } }
console.log(`disasm: round-trip ${ok} ok, ${bad} bad, ${skipped} skipped`);
process.exit(bad ? 1 : 0);

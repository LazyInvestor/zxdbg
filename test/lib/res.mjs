// Ресурсы тестов. Фикстуры (test/fixtures) лежат в репозитории. ПЗУ в репозитории нет — образы Sinclair
// защищены авторским правом, поэтому ищем их у пользователя: $ZXDBG_ROM48 / $ZXDBG_ROM128, rom/48.rom,
// rom/128.rom, у установленного ZEsarUX. Если образа нет — подставляем синтетическую заглушку: на ней работают
// все тесты, кроме сквозных проверок настоящего ПЗУ (набор на клавиатуре, LOAD "", функции ПЗУ) — они
// пропускаются с пометкой «skip».
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));              // корень репозитория (URL.pathname даёт «/C:/…» на Windows)
export const fixture = name => fileURLToPath(new URL('../fixtures/' + name, import.meta.url));
export const skip = why => console.log('  skip  ' + why);

const romPath = (env, file, zesarux) => {
  const cands = [process.env[env], path.join(ROOT, 'rom', file), path.join(ROOT, file), path.join(ROOT, '..', file)];
  if (zesarux) cands.push('/Applications/zesarux.app/Contents/Resources/' + zesarux, '/Applications/ZEsarUX.app/Contents/Resources/' + zesarux, path.join(process.env.HOME || '', '.zesarux/roms/' + zesarux), '/usr/local/share/zesarux/roms/' + zesarux, '/usr/share/zesarux/roms/' + zesarux);
  return cands.filter(Boolean).find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
};

// Заглушка: сброс ведёт на пустой цикл, обработчик прерывания (IM 1) — ei; ret. Хватает любому коду, который не зовёт ПЗУ.
export function synthRom(bytes = 2 * 16384) {
  const rom = new Uint8Array(bytes);
  const put = (at, ...b) => rom.set(b, at);
  put(0x0000, 0xF3, 0xC3, 0x00, 0x10);                 // di; jp $0010
  put(0x0010, 0xFB, 0x18, 0xFE);                       // $0010: ei; jr $
  put(0x0038, 0xFB, 0xC9);                              // IM 1: ei; ret
  put(0x0066, 0xED, 0x45, 0xFB, 0xC9);                  // NMI: retn (на всякий случай)
  const mark = 'ZXDBG SYNTHETIC ROM (no ROM image found)';
  rom.set([...mark].map(c => c.charCodeAt(0)), 0x0080);
  if (bytes > 16384) { rom.set(rom.subarray(0, 16384), 16384); rom.set([...'ZXDBG SYNTHETIC ROM 128'].map(c => c.charCodeAt(0)), 16384 + 0x80); }
  return rom;
}

// ZXDBG_NO_ROM=1 — работать без настоящего ПЗУ даже если оно найдено (так в CI): проверяем ветку «skip»/синтетику
const real = process.env.ZXDBG_NO_ROM ? { 48: null, 128: null } : { 48: romPath('ZXDBG_ROM48', '48.rom', '48.rom'), 128: romPath('ZXDBG_ROM128', '128.rom', '128.rom') };
export const HAS_REAL_ROM = { 48: !!real[48], 128: !!real[128] };
export const REAL_ROM_PATH = real;                       // путь к настоящему образу или null
export const EXAMPLE = name => path.join(ROOT, 'examples', name);
export const ROM48 = () => real[48] ? new Uint8Array(fs.readFileSync(real[48])) : synthRom(16384);
export const ROM128 = () => real[128] ? new Uint8Array(fs.readFileSync(real[128])) : synthRom(32768);

// снапшот тестовой программы (test/fixtures/zxtest.asm): карта [rom0, 5, 2, 3], PC = $8000
export const SNA = () => new Uint8Array(fs.readFileSync(fixture('zxtest.sna')));
// снимок примера (examples/rainbow): 48K, 49179 байт — PC на стеке
export const SNA48 = () => new Uint8Array(fs.readFileSync(EXAMPLE('rainbow/build/rainbow.sna')));
export const SYM = () => fs.readFileSync(fixture('zxtest.sym'), 'utf8');
export const LST = () => fs.readFileSync(fixture('zxtest.lst'), 'utf8');
// адреса фикстуры по меткам (закреплены ASSERT'ами в zxtest.asm)
export function sym() {
  const m = {};
  for (const l of SYM().split('\n')) { const x = /^(\S+?): EQU 0x([0-9A-F]+)/i.exec(l); if (x) m[x[1]] = parseInt(x[2], 16); }
  return m;
}

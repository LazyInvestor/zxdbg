// Ресурсы тестов. Фикстуры (test/fixtures) лежат в репозитории. ПЗУ в репозитории нет — образы Sinclair
// защищены авторским правом, поэтому ищем их у пользователя: $ZXDBG_ROM48 / $ZXDBG_ROM128, rom/48.rom,
// rom/128.rom, у установленного ZEsarUX. Если образа нет — подставляем синтетическую заглушку: на ней работают
// все тесты, кроме сквозных проверок настоящего ПЗУ (набор на клавиатуре, LOAD "", функции ПЗУ) — они
// пропускаются с пометкой «skip».
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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
// ПЗУ TR-DOS 5.03 (Beta 128, Technology Research, 1986): $ZXDBG_ROMTRDOS или trdos.rom рядом с 48.rom.
// Нет — сквозная проверка «загрузиться с дискеты» пропускается (сам контроллер и развёртка .scl проверяются и так)
const trdosPath = process.env.ZXDBG_NO_ROM ? null : (process.env.ZXDBG_ROMTRDOS || (real[48] ? path.join(path.dirname(real[48]), 'trdos.rom') : null));
export const HAS_TRDOS = !!trdosPath && fs.existsSync(trdosPath);
export const TRDOS = () => HAS_TRDOS ? new Uint8Array(fs.readFileSync(trdosPath)) : null;

// снапшот тестовой программы (test/fixtures/zxtest.asm): карта [rom0, 5, 2, 3], PC = $8000
export const SNA = () => new Uint8Array(fs.readFileSync(fixture('zxtest.sna')));
// снимок примера (examples/rainbow): 48K, 49179 байт — PC на стеке
export const SNA48 = () => new Uint8Array(fs.readFileSync(EXAMPLE('rainbow/build/rainbow.sna')));
export const SYM = () => fs.readFileSync(fixture('zxtest.sym'), 'utf8');
export const LST = () => fs.readFileSync(fixture('zxtest.lst'), 'utf8');
// SkoolKit (GPL, в репозиторий не входит): интерпретатор, где импортируется модуль skoolkit, и папка его скриптов.
// Нужен для сверки с настоящими skool2asm/skool2html/write_pzx/tap2sna; не найден — такие проверки пропускаются.
// Интерпретатор можно задать: $ZXDBG_SKPY
let sk = null;
export function skoolKit() {
  if (sk === null) {
    sk = false;
    for (const py of [process.env.ZXDBG_SKPY, 'python3', '/usr/bin/python3', '/opt/homebrew/bin/python3', 'python3.9', 'python'].filter(Boolean)) {
      const r = spawnSync(py, ['-c', 'import skoolkit, sys, os; print(os.path.dirname(skoolkit.__file__)); print(sys.executable)'], { encoding: 'utf8' });
      if (r.status !== 0) continue;
      const [pkg, exe] = r.stdout.trim().split('\n');
      // сценарии-обёртки SkoolKit лежат в <префикс Python>/bin (для user-site — ~/Library/Python/X.Y/bin); модуль в папке
  // пакета сам по себе ничего не запускает — он последний кандидат
      for (const d of [path.resolve(pkg, '..', '..', '..', '..', 'bin'), path.join(path.dirname(exe), 'Scripts'), path.dirname(exe), pkg]) {
        if (fs.existsSync(path.join(d, 'skool2asm.py'))) { sk = { py, dir: d }; break; }
      }
      if (sk) break;
    }
  }
  return sk || null;
}

// тестовые файлы libspectrum (Fuse; GPL, в репозиторий не входят) — эталоны, записанные самой библиотекой: снапшоты,
// блоки SZX, ленты PZX/TAP/TZX. Каталог задаётся аргументом теста или $ZXDBG_LIBSPECTRUM_TESTS (в CI — свежий clone)
export const LIBSPECTRUM_TESTS = String(process.argv[2] || process.env.ZXDBG_LIBSPECTRUM_TESTS || '').replace(/[/\\]+$/, '');
export const libspectrumFile = name => { const p = LIBSPECTRUM_TESTS && path.join(LIBSPECTRUM_TESTS, name); return p && fs.existsSync(p) ? p : null; };

// синтетическая запись «как с кассеты» (так пишет Fuse): только импульсы одним блоком PULS — нулевой импульс, длинная
// пауза, затем для каждого блока TAP пилот, синхроимпульсы 667/740, биты с джиттером ±2,5 %, терминатор 945 и пауза;
// в конце PAUS 1 с. Блоков DATA нет — блоки штатного ПЗУ в такой записи узнаёт decodeRomBlocks (formats.js)
// → { u8: файл .pzx, pulses: длительности импульсов }
export function recordingPzx(tape, { jitter = 0.025, seed = 7 } = {}) {
  let s = seed;
  const jit = t => { const d1 = ((s = s * 1103515245 + 12345 & 0x7FFFFFFF) >> 8 & 0x7FFF) / 0x7FFF - 0.5, d2 = ((s = s * 1103515245 + 12345 & 0x7FFFFFFF) >> 8 & 0x7FFF) / 0x7FFF - 0.5; return [Math.round(t * (1 + d1 * jitter * 2)), Math.round(t * (1 + d2 * jitter * 2))]; };
  const pulses = [0, 5748230];
  for (const b of tape.blocks) {
    if (b.type !== 'header' && b.type !== 'data') continue;
    let n = b.startPulse;
    while (n < tape.pulses.length && tape.pulses[n] === 2168) n++;     // пилот как в TAP
    pulses.push(...tape.pulses.subarray(b.startPulse, n), 667, 740);
    for (let i = 0; i < b.wire.length * 8; i++) pulses.push(...jit((b.wire[i >> 3] >> (7 - (i & 7))) & 1 ? 1710 : 855));
    pulses.push(945, 3433953);
  }
  pulses.pop();                                                        // после последнего блока — терминатор и общий PAUS
  const u16 = v => [v & 255, v >> 8 & 255], u32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24 & 255];
  const words = [];
  for (const d of pulses) { if (d < 0x8000) words.push(...u16(d)); else words.push(...u16(0x8001), ...u16(0x8000 | (d >> 16)), ...u16(d)); }   // длинный: счётчик 1 + расширенная длительность
  const pb = (tag, d) => [...[...tag].map(c => c.charCodeAt(0)), ...u32(d.length), ...d];
  return { u8: new Uint8Array([...pb('PZXT', [1, 0]), ...pb('PULS', words), ...pb('PAUS', u32(3500000))]), pulses };
}

// адреса фикстуры по меткам (закреплены ASSERT'ами в zxtest.asm)
export function sym() {
  const m = {};
  for (const l of SYM().split('\n')) { const x = /^(\S+?): EQU 0x([0-9A-F]+)/i.exec(l); if (x) m[x[1]] = parseInt(x[2], 16); }
  return m;
}

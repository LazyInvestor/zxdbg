// Модели машин: память, пейджинг, тайминги кадра, AY, ПЗУ. Числа — по Fuse/libspectrum (timings.c),
// ZEsarUX и UnrealSpeccy. Для 128K/+2/+2A/+3 — классическое время кадра 69888 (ZEsarUX/US по
// умолчанию); у Fuse для 7C-ULA 70908 тактов (311 строк × 228) — см. frameTFuse.
// ПЗУ: слоты roms[i]; id — образ (48 = 16K, 128 = 32K двумя половинами, trdos = 16K);
// trdos — контроллер Beta 128: окно ПЗУ TR-DOS (выборка команды из него подключает ПЗУ, выборка из $4000+ отключает —
// под ним TR-DOS вызывает процедуры 48K BASIC: RST $20/DW, возврат через $3D2F); rom — необязательный образ.
// part — взять половину 32K-образа; alt — образ-замена, если основной не загружен (optional).
// from — [образ, роль]: целый образ машины (ZEsarUX p2a40.rom, pentagon.rom), если загружен, точнее отдельных файлов
// (банки в нём раскладывает Spectrum.wholeRomParts). В 128.rom первая половина — редактор 128K (страница 0, с него
// начинается сброс), вторая — 48K BASIC (страница 1): программы с IM 1 при выбранной странице 0 на 128K/+2 вешаются.
export const PROFILES = {
  s48: {
    id: 's48', name: 'Spectrum 48K', short: '48K', cpuHz: 3500000, ramPages: 8, ramKb: 48,
    roms: [{ id: '48', name: '48K BASIC' }],
    paging: 'none', contention: true, portContention: true, contPages: [5],
    trdos: { rom: 'trdos', window: 0x3C00, mask: 0xFE00 },   // Beta 128 на 48K: окно шире ($3C00-$3DFF), под ПЗУ TR-DOS — единственная ПЗУ
    ay: 'none', ayHz: 1773400,
    frameT: 69888, lines: 312, screenLine: 64, screenOff: 48, intLen: 32,
  },
  s128: {
    id: 's128', name: 'Spectrum 128K', short: '128K', cpuHz: 3500000, ramPages: 8, ramKb: 128,
    roms: [{ id: '128', part: 0, name: 'ROM0 128K editor' }, { id: '128', part: 1, name: 'ROM1 48K BASIC' }],
    paging: '7ffd', contention: true, portContention: true, quirk7ffd: true,
    trdos: { rom: 'trdos', window: 0x3D00, mask: 0xFF00 },
    ay: '128', ayHz: 1773400, frameT: 69888, frameTFuse: 70908, lines: 312, screenLine: 64, screenOff: 48, intLen: 32,
  },
  plus2: {
    id: 'plus2', name: 'Spectrum +2', short: '+2', cpuHz: 3500000, ramPages: 8, ramKb: 128,
    roms: [{ id: '128', part: 0, name: 'ROM0 128K editor' }, { id: '128', part: 1, name: 'ROM1 48K BASIC' }],
    paging: '7ffd', contention: true, portContention: true, quirk7ffd: true,
    trdos: { rom: 'trdos', window: 0x3D00, mask: 0xFF00 },
    ay: '128', ayHz: 1773400, frameT: 69888, frameTFuse: 70908, lines: 312, screenLine: 64, screenOff: 48, intLen: 32,
  },
  pentagon: {
    id: 'pentagon', name: 'Pentagon 128K', short: 'P128', cpuHz: 3584000, ramPages: 8, ramKb: 128,
    roms: [{ id: '48', name: 'ROM0 48K BASIC', from: ['pentagon', 'b48'] }, { id: '128', part: 0, name: 'ROM1 128K editor', optional: true, from: ['pentagon', 'ed'] }],
    paging: '7ffd', contention: false, portContention: false, ulaDecode: 'full', noFloatingBus: true,
    trdos: { rom: 'trdos', window: 0x3D00, mask: 0xFF00 },
    ay: '128', ayHz: 1792000, frameT: 71680, lines: 320, screenLine: 80, screenOff: 69, intLen: 36,
  },
  pentagon512: {
    id: 'pentagon512', name: 'Pentagon 512K', short: 'P512', cpuHz: 3584000, ramPages: 32, ramKb: 512,
    roms: [{ id: '48', name: 'ROM0 48K BASIC', from: ['pentagon', 'b48'] }, { id: '128', part: 0, name: 'ROM1 128K editor', optional: true, from: ['pentagon', 'ed'] }],
    paging: '7ffd-ext', contention: false, portContention: false, ulaDecode: 'full', noFloatingBus: true,
    trdos: { rom: 'trdos', window: 0x3D00, mask: 0xFF00 },
    ay: '128', ayHz: 1792000, frameT: 71680, lines: 320, screenLine: 80, screenOff: 69, intLen: 36,
  },
  pentagon1024: {
    id: 'pentagon1024', name: 'Pentagon 1024K', short: 'P1M', cpuHz: 3584000, ramPages: 64, ramKb: 1024,
    roms: [{ id: '48', name: 'ROM0 48K BASIC', from: ['pentagon', 'b48'] }, { id: '128', part: 0, name: 'ROM1 128K editor', optional: true, from: ['pentagon', 'ed'] }],
    paging: '7ffd-ext1m', contention: false, portContention: false, ulaDecode: 'full', noFloatingBus: true,
    trdos: { rom: 'trdos', window: 0x3D00, mask: 0xFF00 },
    ay: '128', ayHz: 1792000, frameT: 71680, lines: 320, screenLine: 80, screenOff: 69, intLen: 36,
  },
  scorpion: {
    id: 'scorpion', name: 'Scorpion ZS-256', short: 'ZS256', cpuHz: 3500000, ramPages: 16, ramKb: 256,
    roms: [{ id: '48', name: 'ROM0 48K BASIC' }, { id: '128', part: 0, name: 'ROM1 128K editor', optional: true }, { id: 'scorp-svc', name: 'ROM2 сервисная', optional: true }],
    paging: 'scorpion', contention: false, portContention: false, ulaDecode: 'full', noFloatingBus: true,
    trdos: { rom: 'trdos', window: 0x3D00, mask: 0xFF00 },
    ay: '128', ayHz: 1750000, frameT: 69888, lines: 312, screenLine: 64, screenOff: 48, intLen: 36,
  },
  plus3: {
    id: 'plus3', name: 'Spectrum +2A/+3', short: '+3', cpuHz: 3500000, ramPages: 8, ramKb: 128,
    // страницы 0 и 2 — 48K BASIC (вариант Amstrad), 1 — +3DOS, 3 — +3 BASIC
    roms: [{ id: '48', name: 'ROM0 48K BASIC', from: ['plus3', 'b48'] }, { id: '3dos', name: 'ROM1 +3 DOS', optional: true, from: ['plus3', 'dos'], alt: ['128', 1] }, { id: '48', name: 'ROM2 48K BASIC', from: ['plus3', 'b48'] }, { id: '3basic', name: 'ROM3 +3 BASIC', optional: true, from: ['plus3', 'b3'], alt: ['128', 1] }],
    paging: 'plus3', contention: true, portContention: true, contPattern: [1, 0, 7, 6, 5, 4, 3, 2], contStart: 14361, contPages: [4, 5, 6, 7],
    ay: '128', ayHz: 1773400, frameT: 69888, frameTFuse: 70908, lines: 312, screenLine: 64, screenOff: 48, intLen: 32,
  },
};
export const PROFILE_ORDER = ['s48', 's128', 'plus2', 'pentagon', 'pentagon512', 'pentagon1024', 'scorpion', 'plus3'];
export const profileOf = id => PROFILES[id] || PROFILES.s128;
// какие образы ПЗУ нужны профилю
export function romImagesOf(prof) {
  const out = new Map();
  for (const s of prof.roms) {
    if (!out.has(s.id)) out.set(s.id, { size: s.id === '128' ? 32768 : 16384, optional: !!s.optional });
    if (s.from && !out.has(s.from[0])) out.set(s.from[0], { size: s.from[0] === 'pentagon' ? 32768 : 65536, optional: true });
  }
  if (prof.trdos) out.set(prof.trdos.rom, { size: 16384, optional: true });
  return out;
}
// Модель, которую выбирает снимок (null — оставить текущую). Z80: info.machine — id профиля (см. Spectrum.loadZ80).
// SNA: модели в файле нет, она видна по размеру — 49179 байт это 48K, больше — 128K.
export function defaultProfileForSnapshot(info, currentId = null) {
  const id = info && info.machine;
  if (typeof id === 'string' && PROFILES[id]) return id;
  if (!info || info.is128 === undefined) return null;
  if (!info.is128) return 's48';
  const cur = PROFILES[currentId];                        // 128K в 48K не помещается; Pentagon/+3 и т.п. не трогаем
  return cur && cur.ramKb < 128 ? 's128' : null;
}

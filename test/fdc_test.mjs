// Контроллер диска Beta128 / WD1793 (js/fdc.js): регистры и команды по младшему байту адреса порта, состояние,
// метка оборота, чтение/запись сектора, сторона; развёртка .scl в образ TR-DOS; окно ПЗУ TR-DOS.
// С настоящими ПЗУ (48K BASIC + TR-DOS 5.03) — загрузка с дискеты: TR-DOS сам читает каталог, находит boot и выполняет его.
import fs from 'node:fs';
import { BetaFdc } from '../js/fdc.js';
import { parseSCL, sclToTrd, parseTRD } from '../js/formats.js';
import { Spectrum } from '../js/machine.js';
import { PAGE } from '../js/consts.js';
import { ROM48, ROM128, TRDOS, HAS_REAL_ROM, HAS_TRDOS, skip } from './lib/res.mjs';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const h2 = n => (n & 0xFF).toString(16).padStart(2, '0');

// ---- регистры и команды: образ 640K, сектор = 256 байт, дорожка = 16 секторов, стороны чередуются
{
  const img = new Uint8Array(80 * 2 * 16 * 256);
  const sector = (trk, sec, fill) => img.fill(fill, (trk * 16 + sec) * 256, (trk * 16 + sec + 1) * 256);
  sector(0, 9, 0x11); sector(1, 3, 0x22); sector(5, 16 - 1, 0x55); sector(17, 0, 0x77);
  const f = new BetaFdc();
  ok(f.handles(0x1F) && f.handles(0x123F) && f.handles(0xFF) && !f.handles(0xFE) && !f.handles(0x2F), `порты по младшему байту: $1F/$3F/$5F/$7F/$FF, остальное — нет`);
  f.write(0xFF, 0x3C);                                                    // дисковод A, сторона 0, MFM
  ok((f.read(0x1F, 0, 69888) & 0x80) !== 0, 'без диска состояние: бит 7 — не готов');
  f.attach(img);
  const t0 = 5 * 69888;                                                   // метка: 200 мс = 10 кадров, импульс — 2 мс (1 % оборота)
  ok(f.read(0x1F, 15000, 69888) === 0x64 && f.read(0x1F, 10 * 69888, 69888) === 0x66 && f.read(0x1F, 10 * 69888 + 6900, 69888) === 0x66 && f.read(0x1F, 10 * 69888 + 7100, 69888) === 0x64 && f.read(0x1F, 20 * 69888 + 200, 69888) === 0x66,
    `состояние в покое (I тип): 0x${h2(f.read(0x1F, 15000, 69888))} → в метке 0x${h2(f.read(0x1F, 10 * 69888, 69888))}, импульс 2 мс, снова 0x${h2(f.read(0x1F, 10 * 69888 + 7100, 69888))}, через оборот 0x${h2(f.read(0x1F, 20 * 69888 + 200, 69888))}`);
  f.command(0x00);                                                        // RESTORE
  ok(f.track === 0 && (f.read(0xFF, t0, 69888) & 0x80) !== 0, 'RESTORE: регистр дорожки 0, INTRQ в порту $FF');
  f.read(0x1F, t0, 69888);
  ok((f.read(0xFF, t0, 69888) & 0x80) === 0, 'чтение состояния снимает INTRQ');
  f.write(0x7F, 5); f.command(0x18);                                      // SEEK: цель — регистр данных
  ok(f.track === 5 && f.pos === 5 && f.read(0x7F, t0, 69888) === 5, `SEEK через регистр данных: дорожка ${f.track}, регистр данных читается назад`);
  f.command(0x48);                                                        // STEP-IN без обновления регистра дорожки (бит 4 = 0)
  ok(f.track === 5 && f.pos === 6, `STEP-IN без обновления: регистр дорожки ${f.track}, головка на ${f.pos}`);
  f.command(0x78);                                                        // STEP-OUT с обновлением
  ok(f.track === 5 && f.pos === 5, `STEP-OUT: дорожка ${f.track}`);
  f.write(0x3F, 0); f.command(0x20);                                      // STEP в прежнем направлении (наружу), без обновления
  ok(f.track === 0 && f.pos === 4, `STEP в прежнем направлении: головка на ${f.pos}, регистр дорожки ${f.track}`);
  f.command(0x00); f.write(0xFF, 0x3C); f.write(0x5F, 10); f.command(0x80);   // чтение сектора: регистр сектора считается с 1
  const st = f.read(0x1F, t0, 69888), drq = f.read(0xFF, t0, 69888);
  const data = Array.from({ length: 256 }, () => f.read(0x7F, t0, 69888));
  ok((st & 0x02) !== 0 && (drq & 0xC0) === 0x40 && data.every(b => b === 0x11) && (f.read(0xFF, t0, 69888) & 0x80) !== 0 && (f.read(0x1F, t0, 69888) & 0x03) === 0,
    `чтение сектора: DRQ в состоянии и в $FF, 256 байтов 0x11, затем INTRQ`);
  f.write(0xFF, 0x2C); f.write(0x5F, 4); f.command(0x80);                  // сторона 1 (бит 4 = 0), логическая дорожка 1 = цилиндр 0, сектор 4
  ok(Array.from({ length: 256 }, () => f.read(0x7F, t0, 69888)).every(b => b === 0x22), 'сторона: бит 4 системного регистра = 0 → нижняя сторона, сектор $22');
  f.command(0x00); f.write(0x5F, 17); f.command(0x80);                  // секторов на дорожке 16: номер 17 — RNF
  ok((f.read(0x1F, t0, 69888) & 0x10) !== 0, 'несуществующий сектор: RNF (бит 4)');
  f.write(0x5F, 9); f.command(0xA0);                                     // запись сектора — на той же нижней стороне: 24-й сектор образа
  for (let i = 0; i < 256; i++) f.write(0x7F, i & 0xFF, t0, 69888);
  ok(img[24 * 256] === 0 && img[24 * 256 + 255] === 0xFF && f.writes === 1, 'запись сектора: 256 байтов в образ, счётчик записей');
  f.command(0xD0);
  ok((f.read(0x1F, t0, 69888) & 0x08) !== 0, 'FORCE INTERRUPT: бит 3 — готов');
}

// ---- .scl → образ TR-DOS: каталог, информационный сектор, данные с дорожки 0/сектора 8
{
  const name = s => [...s.padEnd(8, ' ')].slice(0, 8).map(c => c.charCodeAt(0));
  const a = new Uint8Array(512).fill(0xAB), b = new Uint8Array(256).fill(0xCD);   // в .scl данные файла — целыми секторами
  const scl = new Uint8Array(9 + 2 * 14 + a.length + b.length);
  scl.set([...'SINCLAIR'].map(c => c.charCodeAt(0)), 0); scl[8] = 2;
  scl.set([...name('boot'), 0x42, 10, 0, a.length & 255, a.length >> 8, Math.ceil(a.length / 256)], 9);
  scl.set([...name('SCREEN  '), 0x43, 0x00, 0x40, b.length & 255, b.length >> 8, 1], 9 + 14);
  scl.set(a, 9 + 2 * 14); scl.set(b, 9 + 2 * 14 + a.length);
  const img = sclToTrd(scl);
  const info = parseTRD(img);
  ok(img.length === 655360 && info.files.length === 2 && info.files[0].name === 'boot' && info.files[0].track === 0 && info.files[0].sector === 8 && info.files[1].track === 0 && info.files[1].sector === 10
    && img[9 * 256 + 255] === 0xAB && img[10 * 256] === 0xCD && img[11 * 256] === 0,
    `развёртка .scl: boot с дорожки 0/сектора 8, следующий файл — за ним (${info.files.map(f => `${f.name}@${f.track}/${f.sector}`).join(', ')})`);
  ok(img[8 * 256 + 227] === 0x16 && img[8 * 256 + 228] === 2 && (img[8 * 256 + 229] | img[8 * 256 + 230] << 8) === 2544 - 3 && img[8 * 256 + 225] === 11 && img[8 * 256 + 231] === 0x10, 'информационный сектор: тип 640K, 2 файла, свободно 2541 сектор, первый свободный — 11');
  ok(parseSCL(scl).checksumOk === false, 'контрольная сумма .scl без неё — не сошлась (флаг честный)');
}

// ---- окно ПЗУ TR-DOS: выборка из окна подключает, из $4000+ отключает; на 48K окно шире
{
  const td = new Uint8Array(PAGE).fill(0x76), m = new Spectrum('s48');    // 0x76 — HALT: «программа» TR-DOS
  m.setRomImage('trdos', td); m.setRomImage('48', new Uint8Array(PAGE));
  m.reset(true);
  m.cpu.pc = 0x3C00; m.cpu.step();
  ok(m.trdosOn === true && m.map[0] === m.trdosPage, `48K: выборка из $3C00 подключила ПЗУ TR-DOS (страница ${m.trdosPage})`);
  m.cpu.halted = false; m.cpu.pc = 0x5C00; m.cpu.step();
  ok(m.trdosOn === false && m.map[0] === m.romBase, 'выборка из $4000+ — снова 48K BASIC');
  const p = new Spectrum('pentagon');
  p.setRomImage('trdos', td); p.reset(true);
  p.cpu.pc = 0x3C00; p.cpu.step();
  ok(p.trdosOn === false, 'Pentagon: окно только $3D00-$3DFF, $3C00 не подключает');
  p.cpu.pc = 0x3D00; p.cpu.step();
  ok(p.trdosOn === true, 'Pentagon: $3D00 подключает ПЗУ TR-DOS');
  const no = new Spectrum('plus3'); no.setRomImage('trdos', td); no.reset(true);
  ok(no.trdosPage < 0 && !no.prof.trdos && !no.fdc && no.bootDisk() === false, '+2A/+3: контроллера и окна TR-DOS нет, загрузиться нельзя');
}

// ---- с настоящими ПЗУ: загрузиться с дискеты — TR-DOS читает каталог, грузит boot и выполняет.
// BASIC-файл как хранит сам TR-DOS: строки, за последней — маркер $80 (конец программы); в каталоге — длина области программы
if (HAS_REAL_ROM[48] && HAS_TRDOS) {
  const N = v => [0x0E, 0, 0, v & 255, v >> 8, 0];
  const D = t => [...t].map(c => c.charCodeAt(0));
  const body = [0xF4, ...D('16384'), ...N(16384), 0x2C, ...D('170'), ...N(170), 0x3A, 0xE7, ...D('2'), ...N(2)];   // POKE 16384,170:BORDER 2
  const line = [0, 10, (body.length + 1) & 255, (body.length + 1) >> 8, ...body, 0x0D];
  const text = [...line, 0x80], len = text.length & 255 | (text.length >> 8) << 8;
  const prog = new Uint8Array(256); prog.set(text);
  // диск с boot первым и диск, где перед boot лежат два файла по 23 сектора: boot начинается на дорожке 2 и переходит на 3 —
  // другая сторона диска (цилиндр 1, нижняя сторона)
  const entry = (name, type, p1, p2, nsec) => [...[...name.padEnd(8)].slice(0, 8)].map(c => c.charCodeAt(0)).concat(type, p1 & 255, p1 >> 8, p2 & 255, p2 >> 8, nsec);
  const disks = [
    new Uint8Array([...D('SINCLAIR'), 1, ...entry('boot', 0x42, len, len, 1), ...prog]),
    new Uint8Array([...D('SINCLAIR'), 3, ...entry('filler1', 0x43, 0, 0, 23), ...entry('filler2', 0x43, 0, 0, 23), ...entry('boot', 0x42, len, len, 1),
      ...new Uint8Array(23 * 256).fill(0x5A), ...new Uint8Array(23 * 256).fill(0xA5), ...prog]),
  ];
  for (const prof of ['s48', 'pentagon', 'plus2', 's128']) {
    if (prof !== 's48' && prof !== 'pentagon' && !HAS_REAL_ROM[128]) continue;   // 128K-слоту нужен настоящий 128.rom
    disks.forEach((scl, i) => {
      const m = new Spectrum(prof);
      m.setRomImage('48', ROM48()); m.setRomImage('trdos', TRDOS()); if (HAS_REAL_ROM[128]) m.setRomImage('128', ROM128());
      m.reset(true); m.autoRender = false;
      m.fdc.attach(sclToTrd(scl));
      const b48 = m.romSrc.findIndex(s => s && s.role === 'b48');
      const booted = m.bootDisk();
      let done = -1;
      for (let f = 0; f < 1200 && done < 0; f++) { m.runFrame(); if (m.border === 2 && m.mem[5 * PAGE] === 170) done = f; }
      ok(booted && m.trdosPage >= 0 && done > 0 && m.port7ffd === (b48 === 1 ? 0x10 : 0),
        `${prof}, boot ${i ? 'на дорожке 2–3' : 'в начале диска'}: bootDisk() → TR-DOS, программа выполнена на кадре ${done}, бордюр ${m.border}, под TR-DOS слот 48K BASIC (${b48})`);
    });
  }
} else skip(HAS_REAL_ROM[48] ? 'ПЗУ TR-DOS (trdos.rom) не найдено — загрузка с дискеты не проверяется' : 'настоящего 48.rom нет — загрузка с дискеты не проверяется');

console.log(fails ? `fdc: ${fails} FAIL` : 'fdc: ok');
process.exit(fails ? 1 : 0);

// Фаззинг парсеров на зависания и «не-Error» исключения: лексер выражений (однажды «bp $start» съедал память —
// пустой токен не двигал позицию), ассемблер, .sym/.lst/.sld/метки, аннотации, консоль отладчика, форматы
// (TAP/TZX/TRD/SCL/POK/CSW, снимки SNA/Z80), inflate. Родитель запускает ребёнка с таймаутом и лимитом кучи:
// зависание или OOM видны как убитый процесс, последний ввод — в журнале.
//   node test/fuzz_test.mjs [seed] [--child]
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const isChild = process.argv.includes('--child');
const seed = +(process.argv.find(a => /^\d+$/.test(a)) || 20261219);
const BUDGET_MS = isChild ? 6000 : 40000;

// детерминированный ГПСЧ (mulberry32)
const rng = s => () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

if (isChild) {
  const out = line => process.stdout.write(line + '\n');
  const R = rng(seed);
  const pick = arr => arr[Math.floor(R() * arr.length)];
  const WORDS = ['$', '?', '(', ')', '[', ']', '{', '}', 'a', 'b', 'hl', 'ix', 'iy', 'sp', '+', '-', '<', '>', '<<', '>>', "'", '"', '%', ',', ':', ';', '=', '==', '0x', 'ff', '1234', 'add', 'ld', 'jr', 'djnz', 'push', 'set', 'res', 'bit', 'nop', 'db', 'in', 'out', 'peek', 'label', 'frame', '$8000', '0ffh', '%10', 'bp', 'wp', 'find', 'watch', 'machine', 'fill', 'poke', 'sym', 'x', 'af', "af'", '.', '@', '#', '~', '!', '&', '|', '/', '*', ' ', '\t', '\n', '0', '7', '-1', '(hl)', '(ix+5)', '(iy-1)', 'r', 'i', 'f', 'c', 'log', 'if', 'list', 'reset', 'top', 'u8', 'text', 'hex', '>>>', '`', '\\'];
  const rstr = (max = 9) => Array.from({ length: 1 + Math.floor(R() * max) }, () => pick(WORDS)).join(R() < 0.15 ? '' : ' ');
  const bytes = n => new Uint8Array(Array.from({ length: n }, () => Math.floor(R() * 256)));
  const HEADS = [[0x5A, 0x58, 0x54, 0x61, 0x70, 0x65, 0x21, 0x1A, 1, 0x14], [...'SINCLAIR'].map(c => c.charCodeAt(0)), [0x1A, 0xB5, 0x2A, 0x4D], [0x12, 0x34, 0x18], [0x18, 0x14, 0x00, 0x00, 0x00]];
  const rbytes = () => { const h = R() < 0.4 ? pick(HEADS) : []; const u = bytes(Math.floor(R() * 500)); const o = new Uint8Array(h.length + u.length); o.set(h); o.set(u, h.length); return R() < 0.2 ? o.subarray(0, Math.floor(R() * o.length)) : o; };
  const { tokenize, evaluate, checkSyntax } = await import('../js/expr.js');
  const { assemble, decode, format } = await import('../js/disasm.js');
  const { parseSym, parseLst, inferPages } = await import('../js/symbols.js');
  const { parseLabels } = await import('../js/export.js');
  const { Annotations } = await import('../js/annotations.js');
  const F = await import('../js/formats.js');
  const { inflateRaw } = await import('../js/inflate.js');
  const { Spectrum } = await import('../js/machine.js');
  const { Debugger } = await import('../js/debug.js');
  const m = new Spectrum('s128', null), dbg = new Debugger(m);
  const ctx = { pc: 0x8000, get: n => ({ a: 1, hl: 2, main: 0x8000 }[n.toLowerCase()]), fn: () => 3 };
  const HEX = () => Math.floor(R() * 0x10000).toString(16).padStart(4, '0');
  const gen = {
    expr: () => rstr(),
    decode: () => Math.floor(R() * 0x10000),
    lst: () => Array.from({ length: Math.floor(R() * 30) }, () => `${Math.floor(R() * 9999)}`.padEnd(4) + `  ${HEX()} ${pick(['00', 'ff', '3e 01', '...', 'dd cb 05 c0', ''])}${' '.repeat(12)}${pick(['', '>', '+', '  '])} ${rstr(5)}`).join('\n'),
    labels: () => Array.from({ length: Math.floor(R() * 6) }, () => `${rstr(4)}|${Math.floor(R() * 99)}|${rstr(2)}|${Math.floor(R() * 99)}|${Math.floor(R() * 9) - 1}|${Math.floor(R() * 70000)}|${pick(['L', 'K', 'M', 'T', 'X'])}|${pick([',MAIN', ',mod.sub', ''])}`).join('\n'),
    ann: () => '{' + Array.from({ length: Math.floor(R() * 6) }, () => `"${pick(['format', 'labels', 'comments', 'code', 'data', 'functions', 'vars', 'x', 'crc', 'rev'])}":${pick(['1', '"s"', '[1,2]', '{"a":[1,2]}', 'null', '[]', '{}', 'true'])}`).join(',') + '}',
    cmd: () => `${pick(['bp', 'wp', 'bpd', 'portbp', 'watch', 'find', 'peek', 'dump', 'disasm', 'a', 'set', 'fill', 'poke', 'sym', 'speed', 'slot', 'trace', 'raster', 'tbreak', 'goto', 'step', 'run', 'machine', 'profile', 'hot', 'callargs', 'ay', 'bank', 'cdlog', 'h', 'x'])} ${rstr(6)}`,
    sna: () => R() < 0.15 ? bytes(pick([49179, 131102, 131103, 49178])) : rbytes(),
    z80: () => { if (R() < 0.6) return rbytes(); const len = pick([23, 54, 55]); const u = bytes(32 + len + Math.floor(R() * 600)); u.set([len, 0], 30); u[6] = 0; u[7] = 0; u[34] = Math.floor(R() * 20); u[12] = Math.floor(R() * 256); return u; },
    pok: () => { const t = Array.from({ length: Math.floor(R() * 40) }, () => pick(['M', 'Z', 'Y', 'N', '5', '1', '0', ' ', ',', '$', 'A', '\n', 'h', 'FF', 'x'])).join(''); return new Uint8Array(Array.from(t, c => c.charCodeAt(0))); },
    inflate: () => rbytes().subarray(0, 300),
  };
  const call = fn => (x, a) => fn(x, a);
  const fns = [
    ['expr', s => evaluate(s, ctx)], ['syntax', s => checkSyntax(s)], ['tokenize', s => tokenize(s).length],
    ['assemble', s => [...assemble(s, 0x8000)].length],
    ['decode', a => format(decode(a, x => (x * 7) & 255), { label: () => null }).mnem.s],
    ['sym', s => parseSym(s).length], ['lst', s => inferPages(parseLst(s), m.mem).length], ['labels', s => parseLabels(s).labels.length],
    ['ann', s => Annotations.fromObject(JSON.parse(s))],
    ['cmd', s => dbg.command(s).length],
    ['tap', u => F.parseTAP(u).length], ['tzx', u => F.parseTZX(u).length], ['tape', u => { F.tapeFromTAP(u); F.tapeFromTZX(u); return 1; }],
    ['disk', u => { F.parseTRD(u); F.parseSCL(u); return 1; }], ['pok', u => F.parsePOK(u).length],
    ['detect', u => F.detectFormat(pick(['x.sna', 'x.z80', 'x.tap', 'x.tzx', 'x.trd', 'x.scl', 'x.pok', 'x.csw', 'x.bin', '']), u)],
    ['sna', u => Spectrum.loadSNA(u).pc], ['z80', u => Spectrum.loadZ80(u).pages.length], ['inflate', u => inflateRaw(u).length],
  ].map(([name, fn]) => [name, call(fn), gen[name] || (() => rbytes())]);
  const t0 = Date.now();
  let i = 0;
  const per = new Array(fns.length).fill(0);
  while (Date.now() - t0 < BUDGET_MS) {
    const k = i % fns.length;
    const [name, fn, g] = fns[k];
    const input = g();
    if (process.env.ZXDBG_FUZZ_SELFTEST === 'hang' && i === 50) { out('selftest hang'); for (;;) {} }     // проверка самого теста: ZXDBG_FUZZ_SELFTEST=hang должен дать FAIL
    out(`${name} ${typeof input === 'string' ? JSON.stringify(input) : typeof input === 'number' ? '0x' + input.toString(16) : input.length + ':' + Array.from(input.subarray(0, 16)).map(b => b.toString(16)).join('')}`);
    try { fn(input, input); } catch (e) { if (!(e instanceof Error)) throw e; }      // понятный отказ — норма; зависание, OOM и «не-Error» — нет
    per[k]++; i++;
  }
  process.stdout.write('DONE ' + per.map((n, k) => fns[k][0] + '=' + n).join(' ') + '\n');
  process.exit(0);
}

// родитель: ребёнок под таймаутом и с лимитом кучи
const self = fileURLToPath(import.meta.url);
const t0 = Date.now();
const r = spawnSync(process.execPath, ['--max-old-space-size=512', self, String(seed), '--child'], { encoding: 'utf8', timeout: BUDGET_MS + 15000, maxBuffer: 256 << 20 });
const lines = (r.stdout || '').split('\n').filter(Boolean);
const last = lines[lines.length - 1] || '';
const done = /^DONE /.test(last);
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
ok(r.status === 0 && done, `фаззинг (seed ${seed}): ${done ? last.slice(5) : 'процесс ' + (r.signal ? 'убит сигналом ' + r.signal : 'завершился с кодом ' + r.status)} на «${(lines[lines.length - 1] || '').slice(0, 120)}»${r.stderr ? '\n           ' + r.stderr.split('\n').slice(-6).join('\n           ') : ''}`);
console.log(fails ? `fuzz: ${fails} FAIL` : 'fuzz: ok');
process.exit(fails ? 1 : 0);

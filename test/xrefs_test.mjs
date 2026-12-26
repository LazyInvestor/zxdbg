// Перекрёстные ссылки между банками и автоматические метки: вызовы из банка, которого нет в окнах, не пропадают;
// автометки не чередуются «есть — нет» при повторном анализе; метки ИИ для входов в середину кода принимаются вместе с функцией.
//   node test/xrefs_test.mjs
import { Session } from '../js/session.js';
import { Annotations } from '../js/annotations.js';
import { buildPlan } from '../js/aicore.js';
import { ROM128, SNA, SYM } from './lib/res.mjs';
// модуль интерфейса при загрузке обращается к DOM: даём пустышки (сама buildAutoLabels DOM не трогает)
Object.assign(globalThis, {
  document: { addEventListener() {}, documentElement: { classList: { add() {}, remove() {}, toggle() {} } }, querySelector() { return null; },
    createElement() { return { style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, appendChild() {}, addEventListener() {} }; } },
  window: globalThis, localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), requestAnimationFrame: f => setTimeout(f, 0),
});
const { S, P, buildAutoLabels } = await import('../js/ui/core.js');
let fails = 0, n = 0;
const ok = (c, msg) => { n++; console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const B = p => p << 14, PM = 0x3fff;

// ---------- память ссылок по банкам ----------
const msgs = [];
const W = new Session((msg, tr) => msgs.push({ msg: tr && tr.length ? structuredClone(msg, { transfer: tr }) : msg, tr }));
let id = 0;
const call = async (m) => { msgs.length = 0; await W.dispatch({ rid: ++id, ...m }); const x = [...msgs].reverse().find(y => y.msg.type === 'id'); return x ? (x.msg.result || x.msg) : null; };
await call({ type: 'init', roms: { 128: ROM128().buffer }, profile: 's128' });
await call({ type: 'load', name: 'x.sna', data: SNA().buffer, sym: SYM() });
const m = W.m, dbg = W.dbg;
const put = (page, addr, bytes) => { for (let i = 0; i < bytes.length; i++) m.mem[(page << 14) | ((addr + i) & PM)] = bytes[i] & 255; };
// банк 2: диспетчер банка с несколькими входами ($8002, $8012, $801b, $8022); банк 0 и банк 1 в $c000 зовут разные входы
put(2, 0x8000, [0x18, 0x07, 0x4f, 0x3a, 0xd0, 0x80, 0xe6, 0xf8, 0xb1, 0x01, 0xfd, 0x7f, 0xed, 0x79, 0x32, 0xd0, 0x80, 0xc9,
  0x4f, 0x3a, 0xd0, 0x80, 0x32, 0xd1, 0x80, 0x18, 0xeb, 0x3a, 0xd1, 0x80, 0x18, 0xe9, 0x05, 0x04,
  0x06, 0x30, 0xed, 0x73, 0xe4, 0x80, 0xf9, 0xd5, 0xd5, 0xd5, 0xd5, 0xd5, 0xd5, 0xd5, 0xd5, 0x10, 0xf6, 0xc9]);
put(0, 0xc000, [0xcd, 0x02, 0x80, 0xcd, 0x22, 0x80, 0x18, 0xfe]);
put(1, 0xc000, [0xcd, 0x1b, 0x80, 0xcd, 0x12, 0x80, 0x18, 0xfe]);
const to = (r, phys) => { for (let i = 0; i < r.xrTo.length; i += 2 + r.xrTo[i + 1]) if (r.xrTo[i] === phys) return r.xrTo.slice(i + 2, i + 2 + r.xrTo[i + 1]); return null; };
const gb = (bm, a) => bm[a >> 3] >> (a & 7) & 1;
m.cpu.pc = 0xc000;
m.map[3] = 0;
let r = await call({ type: 'analyze', map: m.map });
ok(to(r, B(2) | 0x02) !== null && to(r, B(2) | 0x02)[0] === B(0) | 0xc000 && to(r, B(2) | 0x22) !== null, 'банк 0 в $c000: вызовы $8002 и $8022 из банка 0 видны');
ok(to(r, B(2) | 0x1b) === null, 'банк 0 в $c000: вызова $801b из банка 1 ещё не было');
m.map[3] = 1;
r = await call({ type: 'analyze', map: m.map });
ok(to(r, B(2) | 0x02) !== null && to(r, B(2) | 0x02)[0] === B(0) | 0xc000 && to(r, B(2) | 0x1b) !== null && to(r, B(2) | 0x1b)[0] === B(1) | 0xc000,
  'банк 1 в $c000: вызовы из банка 0 (его уже нет в окнах) остались, вызовы из банка 1 добавились');
ok(gb(r.code, 0x8002) && gb(r.code, 0x8022) && gb(r.code, 0x801b), 'банк 1 в $c000: входы из невыведенного банка остаются кодом');
let fl = await call({ type: 'funcs', op: 'list', pages: [2] });
ok(fl.funcs.some(f => f.off === 0x02) && fl.funcs.some(f => f.off === 0x22) && fl.funcs.some(f => f.off === 0x1b), 'список функций банка 2 не зависит от того, какой банк сейчас в $c000');
{
  const f = off => fl.funcs.find(x => x.off === off), plan = buildPlan(fl.funcs, {});
  ok(f(0x02).kind === 'sub' && f(0x02).callers === 1 && f(0x1b).kind === 'sub' && f(0x1b).callers === 1, 'вызовы из другого банка считаются: вход — подпрограмма с одним вызывающим');
  ok(plan.units.map(x => x.off).join() === '2,18,34,27', `план ИИ: ${plan.units.map(x => '0x' + x.off.toString(16)).join(' ')} — короткий вход с вызовами в конце`);
}
// в банк 2 записали: цели из памяти больше не служат входами (содержимое уже другое), сами ссылки остаются
m.cpu.bus.wr(0x80d0, 0x77);                              // как пишет процессор: банк 2 в окне $8000
r = await call({ type: 'analyze', map: m.map });
ok(!gb(r.code, 0x8002) && !gb(r.code, 0x8022) && to(r, B(2) | 0x02) !== null, 'запись в банк 2: прежние входы из невыведенного банка больше не считаются кодом, ссылки — на месте');
// внешняя запись (poke) очищает память ссылок целиком
await call({ type: 'poke', page: 0, addr: 0, bytes: [0xc3, 0x00, 0xc0] });
r = await call({ type: 'analyze', map: m.map });
ok(to(r, B(2) | 0x02) === null && to(r, B(2) | 0x1b) !== null, 'poke: память ссылок начинается заново — остаются только банки в окнах');

// ---------- автометки: не чередуются при повторном анализе ----------
{
  P.ann = new Annotations();
  S.autoLabels = new Map();
  const mk = () => ({ xrToMap: new Map([[B(2) | 0x0100, [B(2) | 0x0106, 3]], [B(2) | 0x0200, [B(0) | 0xc000, 1]], [B(2) | 0x0300, [B(0) | 0xc003, 1]]]) });
  const a1 = buildAutoLabels(mk()); S.autoLabels = a1;
  const a2 = buildAutoLabels(mk()); S.autoLabels = a2;
  const a3 = buildAutoLabels(mk()); S.autoLabels = a3;
  ok(a1.size === 3 && a2.size === 3 && a3.size === 3, `автометки при повторном анализе: ${a1.size} → ${a2.size} → ${a3.size} (было 3 → 0 → 3)`);
  ok(a3.get(B(2) | 0x0100) === 'loc_0100_2' && a3.get(B(2) | 0x0200) === 'sub_0200_2', `имена: ${a3.get(B(2) | 0x0100)}, ${a3.get(B(2) | 0x0200)}`);
  P.ann.setLabel(B(2) | 0x0200, 'MY_NAME');
  const a4 = buildAutoLabels(mk());
  ok(!a4.has(B(2) | 0x0200) && a4.size === 2, 'метка пользователя важнее автометки');
  P.ann = new Annotations(); S.autoLabels = new Map();
}

// ---------- метки ИИ ----------
{
  const a = new Annotations();
  a.setFunction(B(2) | 0x02, { source: 'ai', name: 'SET_BANK', labels: [[B(2) | 0x09, 'DO_SET_BANK'], [B(2) | 0x16, 'bad name!']] });
  ok(a.labels.size === 0 && a.acceptAi(B(2) | 0x02) && a.labels.get(B(2) | 0x09) === 'DO_SET_BANK' && a.labels.size === 2, 'принятие функции: метки входов стали метками проекта (годные)');
  const back = Annotations.parse(a.toJSON());
  ok(back.fnInfo(B(2) | 0x02).labels.length === 2 && back.labels.get(B(2) | 0x09) === 'DO_SET_BANK', 'метки входов сохраняются в проекте и читаются обратно');
}

console.log(fails ? `xrefs: неудач ${fails}` : 'xrefs: ok');
process.exit(fails ? 1 : 0);

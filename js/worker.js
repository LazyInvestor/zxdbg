import { T } from './i18n.js';
// Worker: владеет машиной и движком отладчика (js/session.js — вся логика), протокол сообщений с UI.
// UI → worker: {type, id?, ...}; worker → UI: {type:'id', id, ...result} | {type:'state'|'frame'|'console'|'audio', ...}
import { Session, SENT } from './session.js';

const post = (msg, transfer) => self.postMessage(msg, transfer && transfer.length ? [...new Set(transfer)] : []);
const S = new Session(post);
const dbg = S.dbg;

const SLICE_MS = 12;                        // квант CPU-времени между проверками сообщений
let lastFramePost = 0, lastStatePost = 0, lastJournalPost = 0;
let timer = null, credit = 0, lastTick = 0;

function frameMsg(force) {
  const now = performance.now();
  if (!force && now - lastFramePost < 33) return;
  lastFramePost = now;
  const { fm, tr } = S.framePayload();
  if (dbg.history && now - lastJournalPost > 100) { lastJournalPost = now; const j = S.journal(dbg.seq - 240, 240); fm.journal = j; tr.push(j.buf, j.banks); }   // живой хвост трассы
  post(fm, tr);
}

// темп: кредит кадров накапливается по системным часам; speed=0 — без ограничения
function tick() {
  timer = null;
  if (!dbg.running) { S.stoppedAll(); lastTick = 0; credit = 0; return; }   // успели остановиться (шаг, пауза) до кванта
  const fast = S.tapeFast();                // загрузка с ленты: пока лента играет, темп не ограничен
  const now = performance.now();
  const dt = lastTick ? Math.min(100, now - lastTick) : 0;
  lastTick = now;
  if (dbg.speed > 0 && !fast) {
    credit += dt * dbg.speed / 2000;        // кадров за это время (кадр = 20 мс)
    if (credit < 1) { schedule(); return; }
  }
  dbg.run(fast || dbg.speed <= 0 ? Infinity : Math.floor(credit), SLICE_MS);
  if (dbg.speed > 0) credit = Math.min(credit - Math.floor(credit), 2);
  S.flushConsole();
  frameMsg(false);
  if (now - lastStatePost > 250) { lastStatePost = now; S.postState(true); }
  if (!dbg.running) { S.stoppedAll(); lastTick = 0; credit = 0; return; }
  schedule();
}
function schedule() {
  if (timer !== null || !dbg.running) return;
  const wait = dbg.speed > 0 && !S.tapeFast() ? Math.max(0, Math.min(50, (1 - credit) * 2000 / dbg.speed)) : 0;
  timer = setTimeout(tick, wait);
}
function wake() {
  // после команды (шаг через, запуск, лента) первый квант — сразу, не ждём темпа
  if (dbg.running && timer === null) { lastTick = 0; credit = 1; timer = setTimeout(tick, 0); }
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    const fx = await S.dispatch(msg);
    if (fx === 'run') wake();
  } catch (err) {
    dbg.log(T("ошибка: {0}", (err.message)), 'error');
    S.flushConsole();
    // стек — в консоль страницы (в журнале отладчика только сообщение)
    post({ type: 'werror', message: `${msg.type}: ${err.message}`, stack: err && err.stack || '' });
  }
};

S.m.onAudio = out => { if (out) { const b = out.buffer.slice(0); post({ type: 'audio', samples: b }, [b]); } };

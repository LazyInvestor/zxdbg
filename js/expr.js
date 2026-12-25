import { T } from './i18n.js';
// Вычисление выражений: числа ($hex, 0x, #, %bin, dec, 'c'), метки/переменные через ctx.get(name),
// $ — текущий адрес (ctx.pc), унарные/бинарные операции, скобки, вызовы функций ctx.fn(name, args).
// Используется ассемблером, консолью и условиями брейкпоинтов.

const isSpace = c => c === ' ' || c === '\t';

export function tokenize(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (isSpace(c)) { i++; continue; }
    // % — двоичный литерал, только если перед ним нет значения (иначе это оператор остатка: «5 % 2»)
    const valueBefore = out.length && (out[out.length - 1].t === 'num' || out[out.length - 1].t === 'id' || (out[out.length - 1].t === 'op' && (out[out.length - 1].v === ')' || out[out.length - 1].v === ']')));
    if (/[0-9]/.test(c) || (c === '$' && /[0-9a-fA-F]/.test(src[i + 1] || '')) || c === '#' || (c === '%' && !valueBefore)) {
      let radix = 10, body = '';
      if (c === '$' || c === '#') { radix = 16; i++; }
      else if (c === '%') { radix = 2; i++; }
      else if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) { radix = 16; i += 2; }
      else if (c === '0' && (src[i + 1] === 'b' || src[i + 1] === 'B') && /[01]/.test(src[i + 2] || '')) { radix = 2; i += 2; }
      let j = i;
      while (j < n && (radix === 16 ? /[0-9a-fA-F]/ : radix === 2 ? /[01]/ : /[0-9]/).test(src[j])) { body += src[j]; j++; }
      if (!body) throw new Error(T("число: «{0}»", (src.slice(i, i + 8))));
      // суффикс h (0A h, 10h): десятичное число, за которым идёт h/hex — только если начинается с цифры и все символы hex
      // 0FFh / 0B3h: цифры продолжаются hex-буквами, если вся последовательность кончается на h
      if (radix === 10 && /^[0-9]/.test(body)) {
        let k = j;
        while (k < n && /[0-9a-fA-F]/.test(src[k])) k++;
        if (/[hH]/.test(src[k] || '')) { body = src.slice(i, k); radix = 16; j = k + 1; }
      }
      i = j;
      out.push({ t: 'num', v: parseInt(body, radix) });
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1, s = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < n) { j++; s += src[j] === 'n' ? '\n' : src[j] === 'r' ? '\r' : src[j] === 't' ? '\t' : src[j] === '0' ? '\0' : src[j]; }
        else s += src[j];
        j++;
      }
      if (j >= n) throw new Error(T('незакрытая кавычка'));
      i = j + 1;
      out.push({ t: 'num', v: s.charCodeAt(0) | 0, str: s });
      continue;
    }
    // «?» не начинает идентификатор, а «$zz» / «$_x» — идентификатор целиком: иначе токен получался пустым,
    // i не двигался, и лексер крутился, пока не кончалась память (worker зависал на «bp $start»)
    if (/[A-Za-z_.@]/.test(c) || c === '$') {
      if (c === '$' && !/[A-Za-z0-9_]/.test(src[i + 1] || '')) { out.push({ t: 'id', v: '$' }); i++; continue; }
      let j = i;
      while (j < n && /[A-Za-z0-9_$'.@#]/.test(src[j])) j++;
      if (j === i) throw new Error(T("неизвестный символ «{0}»", (c)));     // страховка: пустой токен — это бесконечный цикл
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    // операторы
    const two = src.substr(i, 2);
    if (['<<', '>>', '==', '!=', '<=', '>=', '&&', '||'].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/%&|^~!<>()[]{}:,.'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw new Error(T("неизвестный символ «{0}»", (c)));
  }
  return out;
}

// приоритеты (чем больше — тем слабее)
const BIN = {
  '||': 11, '&&': 10, '|': 9, '^': 8, '&': 7,
  '==': 6, '!=': 6, '<': 6, '<=': 6, '>': 6, '>=': 6,
  '<<': 5, '>>': 5, '+': 4, '-': 4, '*': 3, '/': 3, '%': 3,
};

export function evaluate(src, ctx = {}) {
  if (typeof src !== 'string' || !src.trim()) throw new Error(T('нужен аргумент'));     // иначе — «Cannot read properties of undefined»
  const tk = tokenize(src);
  let i = 0, quiet = 0;                           // quiet > 0: правую часть && / || только разбираем, не вычисляем (как в C — без короткого замыкания здесь лишние ошибки)
  const peek = () => tk[i];
  const next = () => tk[i++];
  const get = ctx.get || (name => { throw new Error(T("неизвестное имя «{0}»", (name))); });
  const fn = ctx.fn || null;
  const num = v => { if (typeof v !== 'number' || Number.isNaN(v)) throw new Error(T("«{0}» — не число", (v))); return v; };

  function primary() {
    const t = next();
    if (!t) throw new Error(T('неожиданный конец выражения'));
    if (t.t === 'num') return t.v;
    if (t.t === 'id') {
      if (t.v === '$') return ctx.pc ?? 0;
      if (peek() && peek().t === 'op' && peek().v === '(') {          // вызов функции
        next();
        const args = [];
        if (!(peek() && peek().v === ')')) {
          for (;;) { args.push(expr()); if (peek() && peek().v === ',') { next(); continue; } break; }
        }
        if (!(next() && tk[i - 1].v === ')')) throw new Error(T('ожидалась )'));
        if (!fn) throw new Error(T("функции недоступны: {0}()", (t.v)));
        return quiet ? 0 : num(fn(t.v.toLowerCase(), args));
      }
      return quiet ? 0 : num(get(t.v));
    }
    if (t.t === 'op' && t.v === '(') {
      const v = expr();
      const c = next();
      if (!c || c.v !== ')') throw new Error(T('ожидалась )'));
      return v;
    }
    if (t.t === 'op' && (t.v === '-' || t.v === '+' || t.v === '~' || t.v === '!' || t.v === '<' || t.v === '>')) {
      // <label / >label — адреса меток (как в sjasmplus); unary ops
      if ((t.v === '<' || t.v === '>') && peek() && peek().t === 'id') {
        const name = next().v;
        const v = quiet ? 0 : num(get(name));
        return t.v === '<' ? v & 0xFF : (v >> 8) & 0xFF;
      }
      const v = primary();
      if (t.v === '-') return -v;
      if (t.v === '~') return ~v;
      if (t.v === '!') return v ? 0 : 1;
      if (t.v === '<') return v & 0xFF;                 // <(выражение) / >выражение — младший / старший байт, как <метка
      if (t.v === '>') return (v >> 8) & 0xFF;
      return v;
    }
    throw new Error(T("неожиданное «{0}»", (t.v)));
  }
  // maxPrec — максимальный (самый слабый) приоритет операторов, которые разбираем; все лево-ассоциативны
  function expr(maxPrec = 99) {
    let left = primary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== 'op' || !(t.v in BIN) || BIN[t.v] > maxPrec) break;
      next();
      if ((t.v === '&&' && !left) || (t.v === '||' && left)) { left = left ? 1 : 0; quiet++; try { expr(BIN[t.v] - 1); } finally { quiet--; } continue; }
      const right = expr(BIN[t.v] - 1);
      switch (t.v) {
        case '+': left += right; break;
        case '-': left -= right; break;
        case '*': left *= right; break;
        case '/': if (!right) { if (quiet || ctx.noDivZero) break; throw new Error(T('деление на ноль')); } left = Math.trunc(left / right); break;
        case '%': if (!right) { if (quiet || ctx.noDivZero) break; throw new Error(T('деление на ноль')); } left %= right; break;
        case '&': left &= right; break;
        case '|': left |= right; break;
        case '^': left ^= right; break;
        case '<<': left <<= right; break;
        case '>>': left >>= right; break;
        case '==': left = left === right ? 1 : 0; break;
        case '!=': left = left !== right ? 1 : 0; break;
        case '<': left = left < right ? 1 : 0; break;
        case '<=': left = left <= right ? 1 : 0; break;
        case '>': left = left > right ? 1 : 0; break;
        case '>=': left = left >= right ? 1 : 0; break;
        case '&&': left = left && right ? 1 : 0; break;
        case '||': left = left || right ? 1 : 0; break;
      }
    }
    return left;
  }
  const v = expr();
  if (i < tk.length) throw new Error(T("лишнее «{0}»", (tk[i].v)));
  return v;
}

// только синтаксис: имена и функции не вычисляются, деление на ноль не ошибка — проверка условий
// брейкпоинтов и выражений watches при вводе (иначе ошибка вылезет лишь при срабатывании)
export function checkSyntax(src) {
  const zero = () => 0;
  return evaluate(src, { pc: 0, get: zero, fn: zero, noDivZero: true });
}

// форматирование чисел
// адрес с префиксом страницы — «2:$9500», «R0:$0D6B», «T:3D2F», «trdos:10» → { prefix, rest }; без префикса prefix = null
export function splitAddr(q) {
  const s = String(q ?? '').trim();
  const m = /^(?:(\d+|rom\d*|r\d*|trdos|t):)(.+)$/i.exec(s);
  return m ? { prefix: m[1], rest: m[2] } : { prefix: null, rest: s };
}
// строка, набранная в русской раскладке (ЙЦУКЕН), — как она выглядела бы в английской: «К0:3Ф42» → «R0:3a42».
// Буквы — по клавишам (три строки раскладки и ё), «;» (Shift+4 в русской раскладке) → «$», «№» → «#».
// null — кириллицы в строке нет, менять нечего. Буквы заданы кодами символов (String.fromCodePoint): генератор словаря (tools/i18n.mjs)
// собирает все кириллические литералы, а это не тексты интерфейса — поэтому коды букв, а не сами буквы
// й ц у к е н г ш щ з х ъ | ф ы в а п р о л д ж э | я ч с м и т ь б ю | ё
// q w e r t y u i o p [ ] | a s d f g h j k l ; ' | z x c v b n m , . | `
const RU_LETTERS = String.fromCodePoint(0x0439, 0x0446, 0x0443, 0x043A, 0x0435, 0x043D, 0x0433, 0x0448, 0x0449, 0x0437, 0x0445, 0x044A, 0x0444, 0x044B, 0x0432, 0x0430, 0x043F, 0x0440, 0x043E, 0x043B, 0x0434, 0x0436, 0x044D, 0x044F, 0x0447, 0x0441, 0x043C, 0x0438, 0x0442, 0x044C, 0x0431, 0x044E, 0x0451), EN_KEYS = 'qwertyuiop[]asdfghjkl;\'zxcvbnm,.`';
const RU_KEYS = Object.fromEntries([...RU_LETTERS].map((ch, i) => [ch, EN_KEYS[i]]));
export function latinKeys(s) {
  let out = '', cyr = false;
  for (const ch of String(s ?? '')) {
    const lo = ch.toLowerCase(), en = RU_KEYS[lo];
    if (!en) { out += ch; continue; }
    cyr = true;
    out += ch === lo ? en : en.toUpperCase();
  }
  if (!cyr) return /^\s*[;№][0-9a-f]/i.test(out) ? out.replace(';', '$').replace('№', '#') : null;   // «$8000», набранное без буквы: Shift+4 в русской раскладке даёт «;»
  return out.replace(/;/g, '$').replace(/№/g, '#');
}
export function fmtHex(v, style = '$') {
  v = Number(v);
  if (!Number.isFinite(v)) return '—';
  const neg = v < 0;
  let a = Math.abs(v) >>> 0;
  let s;
  if (style === '0x') s = '0x' + a.toString(16);
  else if (style === '#') s = '#' + a.toString(16);
  else if (style === 'h') s = a.toString(16) + 'h';
  else if (style === 'dec') return String(v);
  else s = '$' + a.toString(16);
  if (neg) s = '-' + s;
  return s;
}

#!/usr/bin/env python3
"""Локальный сервер zxdbg: раздаёт приложение и файлы рабочей папки, хранит аннотации проекта,
проксирует запросы к ИИ (Ollama / OpenAI-совместимые / Anthropic), отдаёт образы ПЗУ.

  python3 server.py [--port 8765] [--root DIR] [--sna FILE] [--sym FILE] [--lst FILE] [--rom FILE] [--ai URL]

Маршруты: /                     — приложение (этот каталог)
          /files/...            — файлы из --root (по умолчанию текущая папка), только чтение
          /abs/...              — только *.rom по абсолютному пути (ПЗУ из ZEsarUX и т.п.)
          /api/config           — {sna, sym, lst, roms, root, ai} для автозагрузки
          /api/tree?path=       — список файлов папки внутри root
          POST /api/annotations — {path, text}: сохранить <снапшот>.zxdbg.json внутри root (единственная запись на диск)
          POST /api/ai          — {provider, model, prompt, system, json, schema?, rid?, base_url?, api_key?} → {text, model}
          POST /api/ai/cancel   — {rid}: прервать запрос к Ollama (соединение с ним закрывается — модель перестаёт генерировать)
          GET  /api/ai/progress?rid= — ход выполнения запроса {out, think}: сколько порций ответа и размышления уже пришло
          POST /api/ai/models   — список моделей провайдера (параметры в теле JSON; ключ — из тела или окружения)
Сервер слушает только 127.0.0.1. Ключи ИИ в файлы не пишутся: берутся из запроса или из переменных окружения
(OPENAI_API_KEY, ANTHROPIC_API_KEY, OPENROUTER_API_KEY, ZAI_API_KEY).
"""
import argparse
import json
import mimetypes
import ntpath
import os
import posixpath
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

APP_DIR = os.path.dirname(os.path.abspath(__file__))
mimetypes.add_type('text/javascript', '.js')
mimetypes.add_type('text/javascript', '.mjs')
mimetypes.add_type('application/wasm', '.wasm')
for ext in ('.sna', '.z80', '.szx', '.tap', '.tzx', '.trd', '.scl', '.fdi', '.pok', '.rom', '.bin'):
    mimetypes.add_type('application/octet-stream', ext)
mimetypes.add_type('font/woff2', '.woff2')
mimetypes.add_type('text/plain', '.sym')
mimetypes.add_type('text/plain', '.lst')

def _rom_cands(*names):
    """Кандидаты образа: в root, рядом и в стандартных папках ZEsarUX (macOS, Linux, ~/.zesarux) — одинаково для всех образов."""
    out = []
    for n in names:
        out += ['rom/' + n, n, '../' + n,
                '/Applications/zesarux.app/Contents/Resources/' + n, '/Applications/ZEsarUX.app/Contents/Resources/' + n,
                os.path.expanduser('~/.zesarux/roms/' + n),
                '/usr/local/share/zesarux/roms/' + n, '/usr/share/zesarux/roms/' + n]
    return out


# ПЗУ: id образа → кандидаты (относительно root или абсолютные).
# plus3 — целый 64K-образ +2A/+3 (ZEsarUX p2a40.rom / p2a41.rom, Fuse plus3.rom; p2f/p2s — 32K), banks раскладывает приложение;
# 3dos / 3basic — отдельные 16K-файлы; pentagon — целый 32K-образ Pentagon (редактор 128 + 48K BASIC)
ROM_SETS = {
    '128': _rom_cands('128.rom'),
    '48': _rom_cands('48.rom'),
    'trdos': _rom_cands('trdos.rom'),
    '128s': _rom_cands('128s.rom'),
    'plus3': _rom_cands('plus3.rom', 'p2a40.rom', 'p2a41.rom', 'p2f.rom', 'p2s.rom'),
    'pentagon': _rom_cands('pentagon.rom'),
    '3dos': _rom_cands('3dos.rom', 'plus3dos.rom'),
    '3basic': _rom_cands('3basic.rom', 'plus3basic.rom'),
    'scorp-svc': _rom_cands('scorp-svc.rom', 'scorpion.rom'),
}
AI_DEFAULTS = {
    'ollama': {'base': 'http://127.0.0.1:11434', 'env': None, 'models': '/api/tags'},
    'openai': {'base': 'https://api.openai.com/v1', 'env': 'OPENAI_API_KEY', 'models': '/models'},
    'anthropic': {'base': 'https://api.anthropic.com', 'env': 'ANTHROPIC_API_KEY', 'models': None},
    'lmstudio': {'base': 'http://127.0.0.1:1234/v1', 'env': None, 'models': '/models'},
    'openrouter': {'base': 'https://openrouter.ai/api/v1', 'env': 'OPENROUTER_API_KEY', 'models': '/models'},
    'zai': {'base': 'https://api.z.ai/api/paas/v4', 'env': 'ZAI_API_KEY', 'models': '/models'},
}

ROM_CANDIDATES = [
    'rom/128.rom', '128.rom', '../128.rom',
    '/Applications/zesarux.app/Contents/Resources/128.rom',
    '/Applications/ZEsarUX.app/Contents/Resources/128.rom',
    os.path.expanduser('~/.zesarux/roms/128.rom'),
    '/usr/local/share/zesarux/roms/128.rom', '/usr/share/zesarux/roms/128.rom',
]


def parse_rom_spec(spec):
    """«[ID:]файл.rom» → (id, путь). Без ID — «128» для 128*.rom, иначе имя файла.
    «C:\\roms\\48.rom» (диск Windows) — путь целиком, а не id «C»."""
    m = None if re.match(r'^[A-Za-z]:[\\/]', spec) else re.match(r'^([A-Za-z0-9_]+):(.+)$', spec)
    rid, path = (m.group(1), m.group(2)) if m else ('', spec)
    pmod = ntpath if os.name != 'nt' and re.match(r'^[A-Za-z]:[\\/]', path) else os.path    # путь в стиле Windows — и на POSIX разбираем как Windows
    rid = rid or ('128' if pmod.basename(path).lower().startswith('128') else pmod.splitext(pmod.basename(path))[0])
    return rid, path


def rel_under(path, root):
    """Путь относительно root, если он внутри; иначе None."""
    try:
        return os.path.relpath(path, root).replace(os.sep, '/')
    except ValueError:
        return None


AI_INFLIGHT = {}                                     # rid запроса к ИИ → флаг отмены (threading.Event)
AI_PROGRESS = {}                                     # rid → {out, think, t0}: ход ответа Ollama по потоку — интерфейс спрашивает, пока модель думает
AI_CAPS = {}                                         # (base, модель) → умеет ли размышлять (capabilities из /api/show; ответ Ollama медленный — кэш)


class Cancelled(Exception):
    """Пользователь нажал «Стоп» — ответ провайдера больше не нужен."""


def ollama_thinking(base, model):
    """Умеет ли модель размышлять (capabilities содержит thinking из /api/show). Недоступно — None."""
    k = (base, model)
    if k not in AI_CAPS:
        try:
            rq = urllib.request.Request(base + '/api/show', data=json.dumps({'model': model}).encode('utf-8'), headers={'Content-Type': 'application/json'})
            with urllib.request.urlopen(rq, timeout=10) as r:
                AI_CAPS[k] = 'thinking' in (json.load(r).get('capabilities') or [])
        except (OSError, ValueError):                   # noqa: BLE001 — одна модель недоступна: не ломаем список
            AI_CAPS[k] = None
    return AI_CAPS[k]


def ai_slot(rid):
    """Флаг отмены запроса rid. Создаётся и по «Стоп», если запрос ещё не дошёл: у отмены и запроса свои соединения,
    и отмена может обогнать запрос. Не пригодившиеся флаги не копятся (старше двух минут — убираются)."""
    ev = AI_INFLIGHT.get(rid)
    if ev is None:
        ev = AI_INFLIGHT[rid] = threading.Event()
    ev.stamp = time.time()
    now = time.time()
    for k, v in list(AI_INFLIGHT.items()):
        if v is not ev and not getattr(v, 'busy', False) and now - getattr(v, 'stamp', now) > 120:
            AI_INFLIGHT.pop(k, None)
    return ev


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=int(os.environ.get('ZXDBG_PORT', 8765)))
    ap.add_argument('--root', default=None)
    ap.add_argument('--sna', default=None)
    ap.add_argument('--sym', default=None)
    ap.add_argument('--lst', default=None)
    ap.add_argument('--rom', action='append', default=None, help='образ ПЗУ [ID:]файл.rom (можно несколько)')
    ap.add_argument('--quiet', action='store_true')
    ap.add_argument('--writable', action='store_true', help='разрешить POST /api/write (сохранение снапшотов/экспорта в папку проекта)')
    a = ap.parse_args()

    # корень: общий предок cwd и всех переданных файлов
    paths = [os.path.abspath(p) for p in (a.sna, a.sym, a.lst) if p]
    root = os.path.abspath(a.root or os.getcwd())
    if paths:
        common = os.path.commonpath([root] + [os.path.dirname(p) for p in paths]) if paths else root
        root = os.path.realpath(common)
    root = os.path.realpath(root)
    cfg = {'sna': None, 'sym': None, 'lst': None, 'rom': None}
    for k in ('sna', 'sym', 'lst'):
        p = getattr(a, k)
        if p:
            ap_ = os.path.realpath(p)
            r = rel_under(ap_, root)
            cfg[k] = r if r is not None and not r.startswith('..') else None
            if cfg[k] is None:
                print(f'предупреждение: {p} вне корня {root} — не доступен браузеру', file=sys.stderr)
    # образы ПЗУ: --rom FILE[:ID] добавляет/заменяет образ; остальные ищутся в стандартных местах
    roms = {}
    extra = a.rom or []
    for spec in extra:
        rid, path = parse_rom_spec(spec)           # [ID:]файл.rom
        roms[rid] = path if os.path.isabs(path) else os.path.join(root, path)
    for rid, cands in ROM_SETS.items():
        if rid in roms:
            continue
        for c in cands:
            c2 = c if os.path.isabs(c) else os.path.join(root, c)
            if os.path.isfile(c2):
                roms[rid] = c2
                break
    # образы внутри корня — как файлы проекта (/files/…), вне корня — только через /abs/ (оттуда отдаются одни .rom)
    cfg['roms'] = {}
    for rid, p in roms.items():
        full = os.path.realpath(p)
        if not os.path.isfile(full):
            continue
        rel = rel_under(full, root)
        cfg['roms'][rid] = '/files/' + urllib.parse.quote(rel) if rel is not None and not rel.startswith('..') else '/abs' + urllib.parse.quote(full)
    cfg['root'] = root
    cfg['ai'] = {'ollama': AI_DEFAULTS['ollama']['base'], 'lmstudio': AI_DEFAULTS['lmstudio']['base'],
                 'keys': {k: bool(os.environ.get(v['env'])) for k, v in AI_DEFAULTS.items() if v['env']}}

    class Handler(SimpleHTTPRequestHandler):
        timeout = 60                                   # зависшее соединение не держит поток вечно

        def __init__(self, *args, **kw):
            super().__init__(*args, directory=APP_DIR, **kw)

        def log_request(self, code='-', size='-'):
            # в журнале — только путь: строка запроса может нести параметры (ключи ИИ уходят только в теле POST)
            self.log_message('"%s" %s %s', urllib.parse.urlsplit(self.path).path, str(code), str(size))

        def log_message(self, fmt, *args):
            if not a.quiet:
                sys.stderr.write('%s %s\n' % (self.address_string(), fmt % args))

        def end_headers(self):
            self.send_header('Cache-Control', 'no-store')
            super().end_headers()

        def send_bytes(self, data, ctype, head=False, mtime=None):
            self.send_response(200)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(data)))
            if mtime is not None:
                self.send_header('Last-Modified', self.date_time_string(mtime))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            if not head:
                self.wfile.write(data)

        def send_file(self, path, head=False):
            if '\x00' in path:                         # %00 в URL: open() бросает ValueError — соединение обрывалось без ответа
                return self.send_error(400, 'bad path')
            try:
                with open(path, 'rb') as f:
                    data = f.read()
            except (OSError, ValueError):
                self.send_error(404, 'not found')
                return
            ctype = mimetypes.guess_type(path)[0] or 'application/octet-stream'
            if ctype.startswith('text/') or ctype == 'application/javascript':
                ctype += '; charset=utf-8'
            try:
                mt = os.stat(path).st_mtime
            except OSError:
                mt = None
            self.send_bytes(data, ctype, head, mt)

        def do_GET(self):
            self.dispatch(False)

        def do_POST(self):
            url = urllib.parse.urlsplit(self.path)
            p = urllib.parse.unquote(url.path)
            try:
                n = int(self.headers.get('Content-Length') or 0)
                if n < 0 or n > 64 << 20:                 # отрицательная длина читала бы поток до закрытия соединения
                    return self.send_error(413 if n > 0 else 400)
                raw = self.rfile.read(n) if n else b''
                if p == '/api/annotations':
                    return self.api_annotations(raw, head=False)
                if p == '/api/ai':
                    return self.api_ai(raw)
                if p == '/api/ai/cancel':
                    rid = (json.loads(raw.decode('utf-8') or '{}').get('rid'))
                    known = rid in AI_INFLIGHT                    # ok — запрос уже выполнялся; иначе флаг только взведён заранее
                    ai_slot(rid).set()
                    return self.send_json({'ok': known})
                if p == '/api/ai/models':                  # параметры — в теле JSON (в URL ключи не передаются)
                    q = json.loads(raw.decode('utf-8') or '{}')
                    return self.api_models_safe({k: [v] for k, v in q.items() if isinstance(v, str)})
                if p == '/api/write' and a.writable:
                    return self.api_write(raw)
                return self.fail(404, 'нет такого API')            # JSON: кириллица в reason-фразе http.server недопустима
            except Exception as e:                       # noqa: BLE001 — любая ошибка → 500 с текстом
                return self.fail(500, str(e))

        def fail(self, code, msg):
            """Ошибка API в JSON (кириллица в reason-фразе http.server недопустима).
            Если ответ уже начался (обрыв посреди отправки) — соединение просто закрывается."""
            try:
                return self.send_json({'ok': False, 'error': msg}, code)
            except (BrokenPipeError, ConnectionResetError):
                return None

        def send_json(self, obj, code=200, head=False):
            body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            if not head:
                self.wfile.write(body)

        def inside(self, rel):
            """Реальный путь rel внутри root или None."""
            if '\x00' in rel:                           # нулевой байт в параметре: realpath() в Python >= 3.12 бросает ValueError — соединение обрывалось
                return None
            full = os.path.realpath(os.path.join(root, rel))
            if full == root or not full.startswith(root + os.sep):
                return None
            return full

        def api_tree(self, url, head):
            q = urllib.parse.parse_qs(url.query)
            rel = (q.get('path') or [''])[0]
            full = self.inside(rel) if rel else root
            if full is None or not os.path.isdir(full):
                return self.fail(404, 'нет папки')
            out = []
            try:
                it = os.scandir(full)
            except OSError as e:                       # нет прав на чтение каталога — JSON-ошибка, а не оборванное соединение
                return self.fail(403, f'нет доступа: {e.strerror or e}')
            with it:
                for e in it:
                    if e.name.startswith('.'):
                        continue
                    try:
                        st = e.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    out.append({'name': e.name, 'dir': e.is_dir(follow_symlinks=False), 'size': st.st_size if not e.is_dir(follow_symlinks=False) else 0,
                                'mtime': int(st.st_mtime)})
            out.sort(key=lambda x: (not x['dir'], x['name'].lower()))
            return self.send_json({'path': rel, 'parent': posixpath.dirname(rel.rstrip('/')) if rel else None, 'entries': out[:2000]}, head=head)

        def api_annotations(self, raw, head=False):
            req = json.loads(raw.decode('utf-8'))
            rel, text = str(req.get('path') or ''), req.get('text')
            if not rel.endswith('.zxdbg.json') or not text or not isinstance(text, str):
                return self.fail(400, 'нужны path (*.zxdbg.json) и text')
            full = self.inside(rel)
            if full is None:
                return self.fail(403, 'файл вне папки проекта')
            os.makedirs(os.path.dirname(full), exist_ok=True)
            tmp = full + '.tmp-%d-%d' % (os.getpid(), threading.get_ident())   # у каждого потока свой: одновременные записи не смешиваются
            with open(tmp, 'w', encoding='utf-8') as f:
                f.write(text)
            os.replace(tmp, full)                        # атомарная замена
            return self.send_json({'ok': True, 'path': rel, 'bytes': len(text.encode('utf-8'))}, head=head)

        def api_write(self, raw):
            req = json.loads(raw.decode('utf-8'))
            import base64
            rel, data = str(req.get('path') or ''), base64.b64decode(req.get('data') or '')
            if not rel or os.path.basename(rel) in ('', '.', '..'):
                return self.fail(400, 'нужен path')
            full = self.inside(rel)
            if full is None:
                return self.fail(403, 'файл вне папки проекта')
            if os.path.exists(full) and not req.get('overwrite'):
                return self.fail(409, 'файл существует (нужен overwrite)')
            os.makedirs(os.path.dirname(full) or '.', exist_ok=True)
            tmp = full + '.tmp-%d-%d' % (os.getpid(), threading.get_ident())
            with open(tmp, 'wb') as f:
                f.write(data)
            os.replace(tmp, full)
            return self.send_json({'ok': True, 'path': rel, 'bytes': len(data)})

        def ai_conf(self, req):
            prov = AI_DEFAULTS.get(req.get('provider') or 'ollama')
            if not prov:
                raise ValueError('неизвестный провайдер')
            base = (req.get('base_url') or prov['base']).rstrip('/')
            if not base.startswith('http://') and not base.startswith('https://'):
                raise ValueError('base_url должен начинаться с http(s)://')
            key = req.get('api_key') or (os.environ.get(prov['env']) if prov['env'] else None)
            return req.get('provider') or 'ollama', base, key

        def api_models_safe(self, q):
            try:
                return self.api_models(q)
            except Exception as e:                       # noqa: BLE001 — провайдер недоступен / неизвестен
                return self.send_json({'models': [], 'error': str(e)}, 502)

        def api_models(self, q):
            req = {k: v[0] for k, v in q.items()}
            prov, base, key = self.ai_conf(req)
            path = AI_DEFAULTS[prov]['models']
            if not path:
                return self.send_json({'models': []})
            hdr = {'Authorization': 'Bearer ' + key} if key else {}
            with urllib.request.urlopen(urllib.request.Request(base + path, headers=hdr), timeout=10) as r:
                data = json.load(r)
            if prov == 'ollama':
                models = [{'id': m['name'], 'size': m.get('size'), 'thinking': ollama_thinking(base, m['name'])} for m in data.get('models', [])]
            else:
                models = [{'id': m['id'], 'size': None} for m in data.get('data', [])]
            return self.send_json({'models': models, 'base': base})

        def api_ai(self, raw):
            # ответ об ошибке может не успеть к уже закрытому браузером соединению — это не трейсбек в журнал
            try:
                return self._api_ai(raw)
            except Cancelled:
                return self.send_json({'ok': False, 'cancelled': True})
            except urllib.error.HTTPError as e:
                detail = e.read().decode('utf-8', 'replace')[:600]
                return self.fail(502, f'HTTP {e.code} от провайдера: {detail}')
            except urllib.error.URLError as e:
                return self.fail(502, f'провайдер недоступен: {e.reason}')
            except (BrokenPipeError, ConnectionResetError):
                return None
            except (KeyError, ValueError, TimeoutError, OSError) as e:
                return self.fail(502, str(e))

        def _api_ai(self, raw):
            t0 = time.time()
            req = json.loads(raw.decode('utf-8'))
            prov, base, key = self.ai_conf(req)
            model = req.get('model')
            if not model:
                raise ValueError('не выбрана модель')
            system = req.get('system') or ''
            prompt = req.get('prompt') or ''
            want_json = req.get('json', True)
            msgs = ([{'role': 'system', 'content': system}] if system else []) + [{'role': 'user', 'content': prompt}]
            temp = float(req.get('temperature', 0.2))
            rid = req.get('rid')
            cancel = ai_slot(rid) if isinstance(rid, str) and rid else threading.Event()
            cancel.busy = True
            pr = None
            if isinstance(rid, str) and rid:
                pr = AI_PROGRESS[rid] = {'out': 0, 'think': 0, 't0': time.time()}
            try:
                if cancel.is_set():                   # отменили раньше, чем запрос дошёл до провайдера
                    raise Cancelled()
                if prov == 'ollama':
                    # ответ читаем потоком строк (NDJSON): между строками видна отмена; закрыв соединение с Ollama,
                    # прекращаем и генерацию — иначе модель до конца отвечает на брошенный запрос, а следующий ждёт.
                    # schema — JSON-схема: Ollama строит по ней грамматику, и ответ всегда отвечает схеме
                    body = {'model': model, 'messages': msgs, 'stream': True, 'keep_alive': req.get('keep_alive') or '10m',
                            'options': {'temperature': temp, 'num_ctx': int(req.get('num_ctx') or 16384)}}
                    if 'think' in req:
                        body['think'] = bool(req['think'])      # модели с размышлением (Qwen3, DeepSeek-R1…): без think они думают минуты до ответа
                    schema = req.get('schema')
                    if isinstance(schema, dict):
                        body['format'] = schema
                    elif want_json:
                        body['format'] = 'json'
                    rq = urllib.request.Request(base + '/api/chat', data=json.dumps(body).encode('utf-8'), headers={'Content-Type': 'application/json'})
                    data, text = {}, ''
                    with urllib.request.urlopen(rq, timeout=900) as r:
                        for line in r:
                            line = line.strip()
                            if not line:
                                continue
                            d = json.loads(line)
                            if d.get('error'):
                                raise ValueError(d['error'])
                            msg = d.get('message') or {}
                            if msg.get('content'):
                                text += msg['content']
                                if pr is not None:
                                    pr['out'] += 1
                            if msg.get('thinking') and pr is not None:
                                pr['think'] += 1
                            if cancel.is_set():
                                raise Cancelled()
                            if d.get('done'):
                                data = d
                                break
                    if not data.get('done'):
                        raise ValueError('провайдер закрыл соединение без ответа')
                    usage = {'in': data.get('prompt_eval_count'), 'out': data.get('eval_count')}
                elif prov == 'anthropic':
                    body = {'model': model, 'max_tokens': int(req.get('max_tokens') or 4096), 'temperature': temp,
                            'messages': [{'role': 'user', 'content': prompt}]}
                    if system:
                        body['system'] = system
                    rq = urllib.request.Request(base + '/v1/messages', data=json.dumps(body).encode('utf-8'),
                                                headers={'Content-Type': 'application/json', 'x-api-key': key or '', 'anthropic-version': '2023-06-01'})
                    with urllib.request.urlopen(rq, timeout=900) as r:
                        data = json.load(r)
                    text = ''.join(c.get('text', '') for c in data.get('content', []) if c.get('type') == 'text')
                    usage = data.get('usage')
                elif prov in ('lmstudio', 'openrouter', 'openai', 'zai'):    # OpenAI-совместимые
                    body = {'model': model, 'messages': msgs, 'temperature': temp, 'stream': False}
                    if want_json:
                        body['response_format'] = {'type': 'json_object'}
                    hdr = {'Content-Type': 'application/json'}
                    if key:
                        hdr['Authorization'] = 'Bearer ' + key
                    rq = urllib.request.Request(base + '/chat/completions', data=json.dumps(body).encode('utf-8'), headers=hdr)
                    with urllib.request.urlopen(rq, timeout=900) as r:
                        data = json.load(r)
                    text = data['choices'][0]['message']['content']
                    usage = data.get('usage')
                else:
                    raise ValueError('неизвестный провайдер')
                return self.send_json({'ok': True, 'text': text, 'model': data.get('model', model), 'provider': prov, 'usage': usage, 'ms': int((time.time() - t0) * 1000)})
            finally:
                AI_INFLIGHT.pop(rid, None)
                AI_PROGRESS.pop(rid, None)

        def do_HEAD(self):
            self.dispatch(True)

        def dispatch(self, head):
            url = urllib.parse.urlsplit(self.path)
            p = urllib.parse.unquote(url.path)
            # сервер только локальный: чужой Host (DNS rebinding из другой вкладки) не обслуживаем
            host = (self.headers.get('Host') or '').rsplit(':', 1)[0].strip('[]').lower()
            if self.headers.get('Host') and host not in ('127.0.0.1', 'localhost', '::1'):
                return self.send_error(403, 'local only')
            if '\x00' in p:                                   # нулевой байт в пути: открытие такого файла бросает ValueError
                return self.send_error(400, 'bad path')
            if p == '/api/config':
                body = json.dumps(cfg).encode()
                return self.send_bytes(body, 'application/json', head)
            if p == '/api/tree':
                return self.api_tree(url, head)
            if p == '/api/ai/progress':                    # ход ответа: интерфейс опрашивает, пока идёт запрос к ИИ
                pr = AI_PROGRESS.get(urllib.parse.parse_qs(url.query).get('rid', [''])[0])
                if pr is None:
                    return self.send_json({'ok': False})
                return self.send_json({'ok': True, 'out': pr['out'], 'think': pr['think'], 'elapsed': int((time.time() - pr['t0']) * 1000)})
            if p == '/api/ai/models':                     # GET — только провайдер и base_url; ключи принимаются лишь в теле POST
                return self.api_models_safe({k: v for k, v in urllib.parse.parse_qs(url.query).items() if k != 'api_key'})
            if p == '/abs/':
                return self.send_error(403)
            if p.startswith('/files/'):
                full = os.path.realpath(os.path.join(root, p[len('/files/'):]))
                if not full.startswith(root + os.sep) and full != root:
                    return self.send_error(403)
                if os.path.isdir(full):
                    return self.send_error(404)
                return self.send_file(full, head)
            if p.startswith('/abs/'):
                full = os.path.realpath('/' + p[len('/abs/'):])
                if not full.lower().endswith('.rom'):
                    return self.send_error(403)
                return self.send_file(full, head)
            if p == '/':
                p = '/index.html'
            return super().do_HEAD() if head else super().do_GET()

    httpd = ThreadingHTTPServer(('127.0.0.1', a.port), Handler)
    print(f'zxdbg: http://127.0.0.1:{a.port}/  root={root}' + (f'  sna={cfg["sna"]}' if cfg['sna'] else ''), flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()

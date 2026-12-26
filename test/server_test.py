#!/usr/bin/env python3
"""Тест сервера (server.py): запуск с --root/--rom, /api/config, отдача ПЗУ только через /abs/ и только *.rom,
журнал без строки запроса (ключи ИИ не должны попадать в лог), /api/ai/models принимает ключ в теле POST.;
/api/ai к Ollama — потоком, с JSON-схемой и отменой по rid (/api/ai/cancel) — на поддельном Ollama без настоящей модели.

  python3 test/server_test.py          (или python3 -m unittest test/server_test.py)
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix='zxdbg-srv-')
        cls.romdir = os.path.join(cls.tmp, 'rom')
        os.makedirs(cls.romdir)
        cls.rom128 = bytes(range(256)) * 128                       # 32K «ПЗУ»
        cls.rom48 = b'ZXTEST48' + bytes(16384 - 8)
        with open(os.path.join(cls.romdir, '128.rom'), 'wb') as f:
            f.write(cls.rom128)
        cls.outside = os.path.join(os.path.dirname(cls.tmp), os.path.basename(cls.tmp) + '-outside')   # вне корня: только через /abs/
        os.makedirs(cls.outside)
        cls.rom48_path = os.path.join(cls.outside, 'test48.rom')
        with open(cls.rom48_path, 'wb') as f:
            f.write(cls.rom48)
        with open(os.path.join(cls.tmp, 'plain.rom'), 'wb') as f:         # без [ID:]: идентификатор — имя файла
            f.write(b'PLAIN')
        cls.port = free_port()
        cls.log = open(os.path.join(cls.tmp, 'server.log'), 'w+')
        cls.proc = subprocess.Popen([sys.executable, os.path.join(ROOT, 'server.py'), '--root', cls.tmp, '--port', str(cls.port),
                                     '--rom', 'my48:' + cls.rom48_path, '--rom', 'plain.rom'],
                                    cwd=ROOT, stdout=cls.log, stderr=subprocess.STDOUT)
        cls.base = f'http://127.0.0.1:{cls.port}/'
        for _ in range(100):                                            # ждём старт
            if cls.proc.poll() is not None:
                break
            try:
                urllib.request.urlopen(cls.base + 'api/config', timeout=1).read()
                break
            except Exception:
                time.sleep(0.1)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.log.close()
        shutil.rmtree(cls.tmp, ignore_errors=True)
        shutil.rmtree(cls.outside, ignore_errors=True)

    def get(self, path, data=None, headers=None):
        req = urllib.request.Request(self.base + path, data=data, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.read(), dict(r.headers)
        except urllib.error.HTTPError as e:
            return e.code, e.read(), dict(e.headers)

    def log_text(self):
        self.log.flush()
        with open(self.log.name, encoding='utf-8', errors='replace') as f:
            return f.read()

    def test_01_started(self):
        self.assertIsNone(self.proc.poll(), 'сервер упал на старте:\n' + self.log_text())
        self.assertIn(f'zxdbg: http://127.0.0.1:{self.port}/', self.log_text())

    def test_02_index_and_app(self):
        st, body, hdr = self.get('')
        self.assertEqual(st, 200)
        self.assertIn(b'<html', body.lower())
        self.assertEqual(hdr.get('Cache-Control'), 'no-store')
        st, body, _ = self.get('js/session.js')
        self.assertEqual(st, 200)
        self.assertIn(b'Session', body)
        st, _, _ = self.get('no-such-file.zzz')
        self.assertEqual(st, 404)

    def test_03_config_roms(self):
        st, body, _ = self.get('api/config')
        self.assertEqual(st, 200)
        cfg = json.loads(body)
        self.assertEqual(cfg['root'], os.path.realpath(self.tmp))
        roms = cfg['roms']
        # [ID:]файл — идентификатор из аргумента; вне корня — только /abs/; без ID — имя файла; rom/128.rom найден сам
        self.assertTrue(roms.get('my48', '').startswith('/abs/'))
        self.assertTrue(roms['my48'].endswith('test48.rom'))
        self.assertEqual(roms.get('plain'), '/files/plain.rom')
        self.assertEqual(roms.get('128'), '/files/rom/128.rom')
        self.assertNotIn('my48', roms['my48'], 'идентификатор [ID:] не должен попасть в путь')

    def test_04_rom_files(self):
        cfg = json.loads(self.get('api/config')[1])
        st, body, _ = self.get(cfg['roms']['my48'][1:])
        self.assertEqual((st, body), (200, self.rom48))
        st, body, _ = self.get(cfg['roms']['128'][1:])
        self.assertEqual((st, body), (200, self.rom128))
        st, _, _ = self.get('abs' + self.rom48_path[:-4] + '.txt')      # не .rom — нельзя даже если существует
        self.assertEqual(st, 403)
        with open(os.path.join(self.tmp, 'secret.txt'), 'w') as f:
            f.write('top secret')
        st, _, _ = self.get('abs' + os.path.join(self.tmp, 'secret.txt'))
        self.assertEqual(st, 403)
        st, body, _ = self.get('files/rom/128.rom')                       # файлы папки проекта — по /files/ (сервер локальный)
        self.assertEqual((st, body), (200, self.rom128))
        st, _, _ = self.get('files/..%2F..%2Fetc%2Fpasswd')                # выход из корня закрыт
        self.assertIn(st, (403, 404))

    def test_05_log_has_no_query(self):
        self.get('?api_key=SECRET-IN-QUERY&x=1')
        self.get('api/config?token=SECRET-TOKEN')
        time.sleep(0.2)
        log = self.log_text()
        self.assertNotIn('SECRET-IN-QUERY', log)
        self.assertNotIn('SECRET-TOKEN', log)
        self.assertRegex(log, re.compile(r'127\.0\.0\.1 "/" '))
        self.assertRegex(log, re.compile(r'127\.0\.0\.1 "/api/config" '))

    def test_06_ai_models_key_in_body(self):
        body = json.dumps({'provider': 'lmstudio', 'base_url': 'http://127.0.0.1:1/v1', 'api_key': 'SECRET-IN-BODY'}).encode()
        st, resp, _ = self.get('api/ai/models', data=body, headers={'Content-Type': 'application/json'})
        self.assertEqual(st, 502)                                         # провайдер недоступен → JSON с ошибкой, сервер жив
        self.assertTrue(json.loads(resp).get('error'))
        time.sleep(0.2)
        self.assertNotIn('SECRET-IN-BODY', self.log_text())
        self.assertIsNone(self.proc.poll(), 'сервер должен продолжать работать')

    def test_07_write_disabled_by_default(self):
        st, body, _ = self.get('api/write', data=b'{}', headers={'Content-Type': 'application/json'})
        self.assertEqual(st, 404)                                         # без --writable API нет; ответ JSON, а не 500
        self.assertFalse(json.loads(body)['ok'])

    def test_08_foreign_host_refused(self):
        st, _, _ = self.get('api/config', headers={'Host': 'evil.example:' + str(self.port)})
        self.assertEqual(st, 403)
        st, _, _ = self.get('api/config', headers={'Host': 'localhost:' + str(self.port)})
        self.assertEqual(st, 200)

    def test_09_models_get_ignores_key_in_query(self):
        st, body, _ = self.get('api/ai/models?provider=lmstudio&api_key=SECRET-GET-KEY')
        self.assertEqual(st, 502)                                         # lmstudio на порту 1 недоступен — но ключ из URL не используется и не логируется
        time.sleep(0.2)
        self.assertNotIn('SECRET-GET-KEY', self.log_text())
        st, body, _ = self.get('api/ai/models?provider=nosuch')
        self.assertIn(st, (400, 502))

    def test_10_bad_paths_answer_json(self):
        # нулевой байт в пути и каталог без прав на чтение — раньше обрывали соединение с трейсбеком
        st, _, _ = self.get('files/%00x')
        self.assertEqual(st, 400)
        st, _, _ = self.get('abs/%00.rom')
        self.assertEqual(st, 400)
        st, body, _ = self.get('api/tree?path=%00x')
        self.assertEqual(st, 404)
        self.assertFalse(json.loads(body)['ok'])
        locked = os.path.join(self.tmp, 'locked')
        os.makedirs(locked, exist_ok=True)
        os.chmod(locked, 0)
        try:
            if os.geteuid() != 0:                                     # root читает всё
                st, body, _ = self.get('api/tree?path=locked')
                self.assertEqual(st, 403)
                self.assertFalse(json.loads(body)['ok'])
        finally:
            os.chmod(locked, 0o755)
        self.assertIsNone(self.proc.poll(), 'сервер должен пережить кривые пути')

    def test_11_negative_content_length(self):
        s = socket.create_connection(('127.0.0.1', self.port), timeout=5)
        try:
            s.sendall(b'POST /api/annotations HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: -5\r\n\r\n')
            data = b''
            while b'\r\n\r\n' not in data:
                chunk = s.recv(4096)
                if not chunk:
                    break
                data += chunk
        finally:
            s.close()
        self.assertTrue(data.startswith(b'HTTP/1.0 400'), data[:40])

    def test_12_rom_spec_and_candidates(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('zxdbg_server', os.path.join(ROOT, 'server.py'))
        srv = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(srv)
        self.assertEqual(srv.parse_rom_spec('48:rom/48.rom'), ('48', 'rom/48.rom'))
        self.assertEqual(srv.parse_rom_spec('128.rom'), ('128', '128.rom'))
        self.assertEqual(srv.parse_rom_spec('C:\\roms\\48.rom'), ('48', 'C:\\roms\\48.rom'))     # диск Windows — не идентификатор
        self.assertEqual(srv.parse_rom_spec('C:/roms/scorp.rom'), ('scorp', 'C:/roms/scorp.rom'))
        for rid, names in (('48', ['48.rom']), ('trdos', ['trdos.rom']), ('plus3', ['p2a40.rom']), ('pentagon', ['pentagon.rom'])):
            for n in names:                                           # Linux-папки ZEsarUX ищутся для всех образов, не только для 128
                self.assertIn('/usr/share/zesarux/roms/' + n, srv.ROM_SETS[rid])
                self.assertIn(os.path.expanduser('~/.zesarux/roms/' + n), srv.ROM_SETS[rid])


    def test_13_ai_stream_schema_cancel(self):
        # поддельный Ollama: /api/chat отвечает потоком NDJSON по строке раз в 40 мс (сначала «размышление», затем ответ);
        # обрыв соединения замечает (как настоящий — он перестаёт генерировать). Записывает, что ему пришло: stream, format, think
        seen, state = [], {'disconnected': False}

        class Fake(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def json_reply(self, obj):
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps(obj).encode())

            def do_GET(self):                                        # список моделей
                self.json_reply({'models': [{'name': 'fake:1b', 'size': 123}, {'name': 'fake-thinker:27b', 'size': 456}]})

            def do_POST(self):
                req = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)))
                if self.path == '/api/show':                         # свойства модели: fake-thinker умеет размышлять
                    return self.json_reply({'capabilities': ['completion', 'thinking'] if 'thinker' in req.get('model', '') else ['completion']})
                seen.append(req)
                try:
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/x-ndjson')
                    self.end_headers()
                    for i in range(60):                               # ~2.4 с — хватает, чтобы успеть отменить
                        if i < 8:
                            part = {'model': 'fake:1b', 'message': {'role': 'assistant', 'thinking': '...' * (i + 1)}, 'done': False}
                        elif i < 30:
                            part = {'model': 'fake:1b', 'message': {'role': 'assistant', 'content': '{' if i == 8 else ''}, 'done': False}
                        else:
                            part = {'model': 'fake:1b', 'message': {'role': 'assistant', 'content': '"name": "X"}'}, 'done': True, 'prompt_eval_count': 12, 'eval_count': 34}
                        self.wfile.write((json.dumps(part) + '\n').encode())
                        self.wfile.flush()
                        if part['done']:
                            break
                        time.sleep(0.04)
                except (BrokenPipeError, ConnectionResetError):
                    state['disconnected'] = True

        fake = ThreadingHTTPServer(('127.0.0.1', 0), Fake)
        threading.Thread(target=fake.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{fake.server_address[1]}'
        schema = {'type': 'object', 'required': ['name'], 'properties': {'name': {'type': 'string'}}}
        hdr = {'Content-Type': 'application/json'}
        j = lambda resp: json.loads(resp)

        # список моделей: умеет ли размышлять — из /api/show
        st, resp, _ = self.get('api/ai/models?provider=ollama&base_url=' + base)
        self.assertEqual(st, 200)
        self.assertEqual([(m['id'], m['thinking']) for m in j(resp)['models']], [('fake:1b', False), ('fake-thinker:27b', True)])

        # обычный запрос: схема ушла в format, ответ собран из строк потока, расход токенов — из последней строки;
        # размышление (thinking) в ответ не попадает
        body = json.dumps({'provider': 'ollama', 'base_url': base, 'model': 'fake:1b', 'system': 's', 'prompt': 'p', 'schema': schema, 'rid': 'r-ok', 'num_ctx': 9999}).encode()
        st, resp, _ = self.get('api/ai', data=body, headers=hdr)
        r = j(resp)
        self.assertEqual(st, 200)
        self.assertTrue(r['ok'] and r['text'] == '{"name": "X"}' and r['model'] == 'fake:1b' and r['usage'] == {'in': 12, 'out': 34}, r)
        self.assertTrue(seen[-1]['stream'] is True and seen[-1]['format'] == schema and seen[-1]['options']['num_ctx'] == 9999 and seen[-1]['keep_alive'], seen[-1])
        self.assertNotIn('think', seen[-1])                          # не просили — параметра нет (у Ollama своё умолчание)
        body = json.dumps({'provider': 'ollama', 'base_url': base, 'model': 'fake:1b', 'prompt': 'p', 'rid': 'r-plain', 'think': False}).encode()
        st, _, _ = self.get('api/ai', data=body, headers=hdr)
        self.assertEqual(st, 200)
        self.assertEqual(seen[-1]['format'], 'json')                  # без схемы — просто JSON
        self.assertIs(seen[-1]['think'], False)                       # размышление выключено — передаётся явно
        # отмена: ответ приходит сразу, соединение с провайдером закрыто; ход запроса виден, пока он идёт
        out = {}

        def slow():
            body = json.dumps({'provider': 'ollama', 'base_url': base, 'model': 'fake:1b', 'prompt': 'p', 'rid': 'r-cancel', 'think': True}).encode()
            out['r'] = self.get('api/ai', data=body, headers=hdr)

        th = threading.Thread(target=slow); th.start()
        prog = None
        for _ in range(50):                                           # ждём начала ответа и читаем ход
            if len(seen) >= 3:
                st, resp, _ = self.get('api/ai/progress?rid=r-cancel')
                prog = j(resp)
                if prog.get('ok') and prog['think'] >= 2:
                    break
            time.sleep(0.05)
        self.assertTrue(prog and prog.get('ok') and prog['think'] >= 2 and prog['out'] == 0 and prog['elapsed'] >= 0, prog)   # модель размышляет, ответа ещё нет
        self.assertIs(seen[-1]['think'], True)
        t0 = time.time()
        st, resp, _ = self.get('api/ai/cancel', data=b'{"rid": "r-cancel"}', headers=hdr)
        self.assertEqual((st, j(resp)), (200, {'ok': True}))
        th.join(timeout=5)
        self.assertFalse(th.is_alive(), 'отмененный запрос не завершился')
        self.assertEqual(out['r'][0], 200)
        self.assertEqual(j(out['r'][1]), {'ok': False, 'cancelled': True})
        self.assertLess(time.time() - t0, 1.5)
        for _ in range(40):                                           # провайдер заметил обрыв (перестал генерировать)
            if state['disconnected']:
                break
            time.sleep(0.05)
        self.assertTrue(state['disconnected'], 'соединение с провайдером не закрыто')
        st, resp, _ = self.get('api/ai/progress?rid=r-cancel')
        self.assertEqual(j(resp), {'ok': False})                      # завершённый запрос хода не имеет
        st, resp, _ = self.get('api/ai/cancel', data=b'{"rid": "no-such"}', headers=hdr)
        self.assertEqual(j(resp)['ok'], False)          # неизвестный rid — ничего не выполнялось, но флаг взведён
        # отмена раньше, чем запрос дошёл до провайдера — без обращения к нему
        st, resp, _ = self.get('api/ai/cancel', data=b'{"rid": "r-early"}', headers=hdr)
        n = len(seen)
        body = json.dumps({'provider': 'ollama', 'base_url': base, 'model': 'fake:1b', 'prompt': 'p', 'rid': 'r-early'}).encode()
        st, resp, _ = self.get('api/ai', data=body, headers=hdr)
        self.assertEqual((j(resp).get('cancelled'), len(seen) - n), (True, 0))
        fake.shutdown()

if __name__ == '__main__':
    unittest.main(verbosity=2)

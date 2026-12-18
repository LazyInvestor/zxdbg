#!/usr/bin/env bash
# Запуск zxdbg — дизасемблера и отладчика ZX Spectrum (48K/128K/+2/Pentagon/Scorpion/+2A/+3) в браузере.
#   zxdbg/run.sh [файл.sna|.z80] [--sym файл.sym] [--lst файл.lst] [--root DIR] [--port N] [--rom [ID:]файл.rom] [--fg]
#   zxdbg/run.sh stop
set -euo pipefail
ORIG_ARGS=("$@")
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${ZXDBG_PORT:-8765}"
PIDFILE="/tmp/zxdbg-$PORT.pid"
SNA=""; SYM=""; LST=""; ROOT="$PWD"; ROM=""; FG=0; OPEN=1
while [ $# -gt 0 ]; do case "$1" in --port) PORT="$2"; PIDFILE="/tmp/zxdbg-$PORT.pid"; shift 2 ;; *) shift ;; esac; done
set -- "${ORIG_ARGS[@]}"
while [ $# -gt 0 ]; do
  case "$1" in
    stop) [ -f "$PIDFILE" ] && kill "$(cat "$PIDFILE")" 2>/dev/null && echo "zxdbg остановлен ($PORT)" || echo "сервер не запущен ($PORT)"; rm -f "$PIDFILE"; exit 0 ;;
    --sym) SYM="$2"; shift 2 ;;
    --lst) LST="$2"; shift 2 ;;
    --root) ROOT="$(cd "$2" && pwd)"; shift 2 ;;
    --port) PORT="$2"; shift 2; PIDFILE="/tmp/zxdbg-$PORT.pid" ;;
    --rom) ROM="$2"; shift 2 ;;
    --fg) FG=1; shift ;;
    --no-browser) OPEN=0; shift ;;
    -*) echo "неизвестный ключ $1" >&2; exit 2 ;;
    *) # файл снимка один; остальные позиционные аргументы не теряются молча
       if [ -n "$SNA" ]; then echo "лишний аргумент пропущен (снимок уже задан: $SNA): $1" >&2; else SNA="$1"; fi; shift ;;
  esac
done
if [ -n "$SNA" ]; then
  [ -f "$SNA" ] || { echo "нет файла: $SNA" >&2; exit 1; }
  SNA="$(cd "$(dirname "$SNA")" && pwd)/$(basename "$SNA")"
  base="${SNA%.*}"
  [ -z "$SYM" ] && [ -f "$base.sym" ] && SYM="$base.sym"
  [ -z "$LST" ] && [ -f "$base.lst" ] && LST="$base.lst"
  # имя_часть.sna → имя.sym / имя.lst (общие для сборки символы и листинг)
  stem="$(basename "$base")"
  case "$stem" in
    *_*) [ -z "$SYM" ] && [ -f "$(dirname "$base")/${stem%%_*}.sym" ] && SYM="$(dirname "$base")/${stem%%_*}.sym"
         [ -z "$LST" ] && [ -f "$(dirname "$base")/${stem%%_*}.lst" ] && LST="$(dirname "$base")/${stem%%_*}.lst" ;;
  esac
fi
URL="http://127.0.0.1:$PORT/"
alive() { curl -s -o /dev/null --max-time 1 "$URL"api/config; }
ARGS=(--port "$PORT" --root "$ROOT" --quiet)
[ -n "$SNA" ] && ARGS+=(--sna "$SNA")
[ -n "$SYM" ] && ARGS+=(--sym "$SYM")
[ -n "$LST" ] && ARGS+=(--lst "$LST")
[ -n "$ROM" ] && ARGS+=(--rom "$ROM")
if alive >/dev/null 2>&1; then
  echo "zxdbg уже запущен: $URL"
else
  if [ "$FG" = 1 ]; then
    exec python3 "$HERE/server.py" "${ARGS[@]}"
  fi
  nohup python3 "$HERE/server.py" "${ARGS[@]}" >/tmp/zxdbg-$PORT.log 2>&1 &
  echo $! > "$PIDFILE"
  for i in 1 2 3 4 5 6 7 8 9 10; do alive >/dev/null 2>&1 && break; sleep 0.2; done
  echo "zxdbg: $URL  (log: /tmp/zxdbg-$PORT.log, stop: zxdbg/run.sh stop)"
fi
if [ "$OPEN" = 1 ]; then
  Q=""
  relq() { python3 -c 'import os,sys,urllib.parse; print(urllib.parse.quote(os.path.relpath(os.path.realpath(sys.argv[1]), os.path.realpath(sys.argv[2]))))' "$1" "$ROOT"; }
  [ -n "$SNA" ] && Q="?sna=$(relq "$SNA")"
  [ -n "$SYM" ] && Q="${Q}&sym=$(relq "$SYM")"
  [ -n "$LST" ] && Q="${Q}&lst=$(relq "$LST")"
  open "${URL}${Q}" 2>/dev/null || xdg-open "${URL}${Q}" 2>/dev/null || true
fi

#!/usr/bin/env bash
# Запуск zxdbg — дизасемблера и отладчика ZX Spectrum (48K/128K/+2/Pentagon/Scorpion/+2A/+3) в браузере.
#   zxdbg/run.sh [файл.sna|.z80] [--sym файл.sym] [--lst файл.lst] [--root DIR] [--port N] [--rom [ID:]файл.rom]... [--fg]
#   zxdbg/run.sh stop
# Работает на штатном bash 3.2 (macOS), Linux и Git Bash (Windows).
set -euo pipefail
ORIG_ARGS=("$@")
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${ZXDBG_PORT:-8765}"
PIDFILE="/tmp/zxdbg-$PORT.pid"
SNA=""; SYM=""; LST=""; ROOT="$PWD"; ROMS=(); FG=0; OPEN=1
need() { case "${2:-}" in ''|-*) echo "ключ $1 требует значение" >&2; exit 2 ;; esac; }      # «--rom --no-browser» — не значение
# «уже запущен» — это наш сервер (api/config отдаёт root), а не чужой HTTP-сервер на том же порту
alive() { curl -s --max-time 1 "http://127.0.0.1:$PORT/api/config" 2>/dev/null | grep -q '"root":'; }
while [ $# -gt 0 ]; do case "$1" in --port) need "$@"; PORT="$2"; PIDFILE="/tmp/zxdbg-$PORT.pid"; shift 2 ;; *) shift ;; esac; done
set -- ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}        # пустой массив под set -u в bash 3.2 — иначе «unbound variable» на запуске без аргументов
while [ $# -gt 0 ]; do
  case "$1" in
    stop)
      if [ -f "$PIDFILE" ]; then
        pid="$(cat "$PIDFILE")"
        # устаревший pid-файл может указывать на чужой процесс: убиваем только процесс нашего сервера
        if [ -n "$pid" ] && ps -p "$pid" -o command= 2>/dev/null | grep -q 'server\.py'; then
          kill "$pid" 2>/dev/null && echo "zxdbg остановлен ($PORT)" || echo "не удалось остановить процесс $pid" >&2
        else echo "сервер не запущен ($PORT)"; fi
        rm -f "$PIDFILE"
      elif alive; then
        echo "zxdbg запущен ($PORT), но pid-файл утерян — остановите процесс сервера вручную: lsof -ti tcp:$PORT -sTCP:LISTEN | xargs kill" >&2
      else echo "сервер не запущен ($PORT)"; fi
      exit 0 ;;
    --sym) need "$@"; SYM="$2"; shift 2 ;;
    --lst) need "$@"; LST="$2"; shift 2 ;;
    --root) need "$@"; ROOT="$(cd "$2" && pwd)"; shift 2 ;;
    --port) need "$@"; PORT="$2"; shift 2; PIDFILE="/tmp/zxdbg-$PORT.pid" ;;
    --rom) need "$@"; ROMS+=("$2"); shift 2 ;;     # можно несколько: каждый добавляет/заменяет свой образ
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
ARGS=(--port "$PORT" --root "$ROOT" --quiet)
[ -n "$SNA" ] && ARGS+=(--sna "$SNA")
[ -n "$SYM" ] && ARGS+=(--sym "$SYM")
[ -n "$LST" ] && ARGS+=(--lst "$LST")
if [ ${#ROMS[@]} -gt 0 ]; then for r in "${ROMS[@]}"; do ARGS+=(--rom "$r"); done; fi
if alive; then
  echo "zxdbg уже запущен: $URL"
else
  if [ "$FG" = 1 ]; then
    exec python3 "$HERE/server.py" "${ARGS[@]}"
  fi
  LOG="/tmp/zxdbg-$PORT.log"
  nohup python3 "$HERE/server.py" "${ARGS[@]}" >"$LOG" 2>&1 &
  echo $! > "$PIDFILE"
  # ждём ответа не дольше ~6 секунд и только пока процесс жив
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40; do
    alive && break
    kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null || break
    sleep 0.15
  done
  if alive; then
    echo "zxdbg: $URL  (log: $LOG, stop: zxdbg/run.sh stop)"
  else
    echo "zxdbg не запустился ($PORT):" >&2
    tail -n 5 "$LOG" >&2
    rm -f "$PIDFILE"
    exit 1
  fi
fi
if [ "$OPEN" = 1 ]; then
  Q=""
  relq() { python3 -c 'import os,sys,urllib.parse; print(urllib.parse.quote(os.path.relpath(os.path.realpath(sys.argv[1]), os.path.realpath(sys.argv[2]))))' "$1" "$ROOT"; }
  [ -n "$SNA" ] && Q="?sna=$(relq "$SNA")"
  [ -n "$SYM" ] && Q="${Q}&sym=$(relq "$SYM")"
  [ -n "$LST" ] && Q="${Q}&lst=$(relq "$LST")"
  open "${URL}${Q}" 2>/dev/null || xdg-open "${URL}${Q}" 2>/dev/null || true
fi

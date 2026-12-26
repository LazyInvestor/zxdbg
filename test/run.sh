#!/usr/bin/env bash
# Прогнать все тесты: node test/run.sh [имя теста без _test.mjs ...]
# Без аргументов — всё по очереди; итог и код возврата — по числу неудач.
# ПЗУ не входит в репозиторий: тесты, которым нужно настоящее ПЗУ (клавиатура, LOAD "", функции ПЗУ),
# берут его из rom/48.rom, rom/128.rom, $ZXDBG_ROM48/$ZXDBG_ROM128 или установки ZEsarUX, иначе пропускаются (skip).
set -u
cd "$(dirname "$0")/.."
names=("$@")
[[ ${#names[@]} -eq 1 && ( "$1" = version || "$1" = i18n ) ]] && names=()
if [ ${#names[@]} -eq 0 ]; then names=(render disasm debug snapshot keyboard keys tape symbols romlabels skool romfx export analyze machine session xrefs ay formats z80 expr funcs basic codemap fdc imports openplan ai); fi
fail=0
for n in "${names[@]}"; do
  f="test/${n}_test.mjs"
  [ -f "$f" ] || { echo "нет теста $f"; fail=$((fail + 1)); continue; }
  printf '%-10s ' "$n"
  if out=$(node "$f" 2>&1); then echo "ok    $(echo "$out" | tail -1 | cut -c1-90)"; echo "$out" | grep -q "  skip  " && echo "$out" | grep "  skip  " | sed 's/^/           /' | head -3
  else fail=$((fail + 1)); echo "FAIL"; echo "$out" | grep -v "^  ok\|^  ок" | tail -25 | sed 's/^/           /'; fi
done
printf "%-10s " server; if out=$(python3 test/server_test.py 2>&1); then echo "ok    $(echo "$out" | grep -o "Ran [0-9]* tests")"; else fail=$((fail + 1)); echo "FAIL"; echo "$out" | tail -25 | sed 's/^/           /'; fi
if [ -f tools/i18n.mjs ]; then
  printf '%-10s ' i18n
  if out=$(node tools/i18n.mjs check 2>&1); then echo "ok    $(echo "$out" | tail -1 | cut -c1-90)"
  else fail=$((fail + 1)); echo "FAIL"; echo "$out" | tail -15 | sed 's/^/           /'; fi
fi
for f in js/*.js js/ui/*.js js/ui/views/*.js js/lang/*.js; do
  node --check "$f" 2>/dev/null || { echo "синтаксис: $f"; fail=$((fail + 1)); }
done
printf '%-10s ' version
v1="$(tr -d ' \t\r\n' < VERSION)"; v2="$(node -e "import('./js/version.js').then(m => process.stdout.write(m.VERSION))")"
v3="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json 2>/dev/null | head -1)"
if [ -n "$v1" ] && [ "$v1" = "$v2" ] && [ "$v1" = "$v3" ] && grep -q "^## \[$v1\]" CHANGELOG.md 2>/dev/null && grep -q "^## \[$v1\]" CHANGELOG.ru.md 2>/dev/null; then echo "ok    $v1 (VERSION = js/version.js = package.json = CHANGELOG.md = CHANGELOG.ru.md)"
else fail=$((fail + 1)); echo "FAIL  VERSION=$v1 js=$v2 package=$v3 (нужен раздел ## [$v1] в обоих CHANGELOG)"; fi
echo "итог: $([ $fail -eq 0 ] && echo 'всё прошло' || echo "неудач: $fail")"
exit $([ $fail -eq 0 ] && echo 0 || echo 1)

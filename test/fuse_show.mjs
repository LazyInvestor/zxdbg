// Показать блок теста из tests.in / tests.expected по точному имени.
//   node test/fuse_show.mjs <dir> <name> [lastN]
import fs from 'node:fs';
const [dir, name, lastN] = process.argv.slice(2);
for (const f of ['tests.in', 'tests.expected']) {
  const lines = fs.readFileSync(`${dir}/${f}`, 'utf8').split('\n');
  const i = lines.indexOf(name);
  if (i < 0) { console.log(`## ${f}: нет`); continue; }
  const out = [];
  for (let k = i + 1; k < lines.length && lines[k].trim() !== '-1' && lines[k].trim() !== ''; k++) out.push(lines[k]);
  const shown = lastN ? out.slice(-lastN) : out;
  console.log(`## ${f} (${out.length} строк)`);
  console.log(shown.join('\n'));
}

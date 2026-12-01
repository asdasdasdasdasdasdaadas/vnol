// Резервная копия базы: безопасный снимок SQLite (VACUUM INTO) + хранение последних N копий.
// Использование: node deploy/backup.js [папка] [сколько хранить]
// По умолчанию: рядом с базой, в папке backups, 14 копий. Запускается cron'ом раз в сутки (см. setup.sh).

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data.db');
const dir = process.argv[2] || path.join(path.dirname(dbFile), 'backups');
const keep = Number(process.argv[3]) || 14;

if (!fs.existsSync(dbFile)) { console.error(`Нет базы: ${dbFile}`); process.exit(1); }
fs.mkdirSync(dir, { recursive: true, mode: 0o750 });

const stamp = new Date().toISOString().replace(/[:T.]/g, '-').slice(0, 23); // до миллисекунд — без совпадений имён
const out = path.join(dir, `data-${stamp}.db`);
const db = new DatabaseSync(dbFile, { readOnly: true });
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();
fs.chmodSync(out, 0o640);

const old = fs.readdirSync(dir).filter((f) => /^data-.*\.db$/.test(f)).sort().reverse().slice(keep);
for (const f of old) fs.unlinkSync(path.join(dir, f));
console.log(`Копия: ${out}${old.length ? ` · удалено старых: ${old.length}` : ''}`);

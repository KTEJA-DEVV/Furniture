// Guards the PostgreSQL build: SQL in the server must stay within the subset both engines accept.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } })('server');
const SKIP = new Set([path.join('server', 'db.js'), path.join('server', 'schema.js')]);
const BANNED = [
  [/INSERT OR (IGNORE|REPLACE)/i, 'use ON CONFLICT DO NOTHING / DO UPDATE'],
  [/COLLATE NOCASE/i, 'compare LOWER(a)=LOWER(b)'],
  [/lastInsertRowid/, 'use insert() from db.js'],
  [/\b(IFNULL|GROUP_CONCAT|strftime|julianday)\s*\(/i, 'SQLite-only function'],
  [/\bdatetime\s*\(/i, 'SQLite-only function'],
  [/PRAGMA /, 'SQLite-only statement'],
  [/\bdb\.(prepare|exec)\(/, 'use the async get/all/run helpers'],
  [/HAVING\s+[a-z_]+\s*[<>=]/i, 'PostgreSQL does not allow output aliases in HAVING'],
  [/\b(SUM|COUNT|MAX|MIN|AVG)\([^)]*\)\s+(out|value|name|role|type|day|key|data|level|position|user)\b(?!\s*(=|<|>))/i, 'alias is a PostgreSQL keyword: add AS'],
  [/\b[a-z]\.[a-z_]+ (role|name|value|type|key|data)\b,/i, 'alias is a PostgreSQL keyword: add AS'],
];

test('server SQL avoids SQLite-only syntax', () => {
  const problems = [];
  for (const f of files) {
    if (SKIP.has(f)) continue;
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((l, i) => { for (const [re, why] of BANNED) if (re.test(l)) problems.push(`${f}:${i + 1} ${why}: ${l.trim().slice(0, 100)}`); });
  }
  assert.deepEqual(problems, []);
});

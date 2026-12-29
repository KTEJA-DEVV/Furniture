import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'boot-')), 'b.db');
const { get } = await import('../server/db.js');
const { ensureBootstrap } = await import('../server/bootstrap.js');
const auth = await import('../server/auth.js');

test('empty database + env credentials creates five units and one admin, once', async () => {
  assert.equal(await ensureBootstrap({ email: '', password: '' }), false);
  await assert.rejects(() => ensureBootstrap({ email: 'Owner@Shop.com', password: 'weak' }), (e) => e.status === 400);
  assert.equal((await get('SELECT COUNT(*) AS c FROM users')).c, 0, 'a rejected password leaves nothing behind');
  assert.equal(await ensureBootstrap({ email: 'Owner@Shop.com', password: 'Strong123' }), true);
  assert.equal((await get('SELECT COUNT(*) AS c FROM branches')).c, 5);
  assert.equal(await ensureBootstrap({ email: 'other@shop.com', password: 'Strong123' }), false);
  assert.equal((await get('SELECT COUNT(*) AS c FROM users')).c, 1);
  const r = await auth.login('owner@shop.com', 'Strong123', '1.1.1.1', 'admin');
  assert.equal(r.user.role, 'admin');
});

// library: files with versions and visibility by level and type, downloads audited, scoping, CSV, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';
import { today, addDays } from '../src/lib/web.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('fin@x.test', ['finance']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', technical: 'tech@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test', finance: 'fin@two.test' } });
  await P.S.module('orgs').setLevel(P.S, two.id, 'strategic');
});
after(async () => { await P.close(); });

test('library: a file for strategic partners only, a new version, downloads audited', async () => {
  const s = await P.signedIn('pm@x.test');
  let r = await s.upload('/staff/library', { title: 'Price list 2027', category: 'price_list', levels: 'strategic' }, 'v1 prices', 'prices.pdf', '/staff/library');
  assert.equal(r.status, 303);
  const id = Number(r.headers.get('location').split('/').pop());
  await s.upload('/staff/library', { title: 'Logo pack', category: 'logos' }, 'logos', 'logos.zip', '/staff/library');
  r = await s.upload(`/staff/library/${id}/versions`, { note: 'New prices' }, 'v2 prices', 'prices.pdf', `/staff/library/${id}`);
  assert.equal((await P.db.get('SELECT MAX(version) AS n FROM library_versions WHERE library_file_id = ?', [id])).n, 2);
  assert.ok(await P.auditHas('library.version', id));
  // a file type that is not allowed
  r = await s.upload('/staff/library', { title: 'Bad' }, 'MZ', 'tool.exe', '/staff/library');
  assert.match(await s.flash('/staff/library'), /not accepted/);
  const t = await P.signedIn('tech@one.test');
  const list = await t.text('/library');
  assert.match(list.body, /Logo pack/);
  assert.doesNotMatch(list.body, /Price list 2027/);
  assert.equal((await t.go(`/library/${id}/download`)).status, 404);
  const a = await P.signedIn('admin@two.test');
  const dl = await a.go(`/library/${id}/download`);
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), 'v2 prices');
  assert.ok(await P.auditHas('library.download', id));
  assert.match((await s.text('/staff/library?format=csv')).body, /Price list 2027/);
  assert.equal((await t.go('/staff/library')).status, 403);
});

test('LIBRARY=off: its pages 404; documents still work', async () => {
  await checkSwitchedOff('LIBRARY', ['/staff/library', '/library'], '/staff/documents');
});

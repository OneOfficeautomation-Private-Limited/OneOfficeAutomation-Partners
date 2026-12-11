// compliance: documents with an end date, reminders and expiry by the job, replacement, scoping, CSV, switched off.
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

test('compliance: partner uploads, a new one of the same kind replaces it, reminders and expiry by the job', async () => {
  const f = await P.signedIn('fin@two.test');
  let r = await f.upload('/documents', { kind: 'tax', title: 'Tax certificate 2026', expires_on: addDays(today(), 10) }, '%PDF-1', 'tax.pdf', '/documents');
  assert.equal(r.status, 303);
  const d1 = await P.db.get("SELECT * FROM compliance_documents WHERE title = 'Tax certificate 2026'");
  assert.equal(Number(d1.company_id), two.id);
  assert.ok(await P.auditHas('document.create', d1.id));
  const s = await P.signedIn('fin@x.test');
  r = await s.upload('/staff/documents', { company_id: String(two.id), kind: 'registration', title: 'Old registration', expires_on: addDays(today(), -2) }, '%PDF-2', 'reg.pdf', '/staff/documents');
  await P.S.runJobsOnce();
  assert.ok((await P.db.get('SELECT reminded_at FROM compliance_documents WHERE id = ?', [d1.id])).reminded_at);
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'compliance.expiring' AND to_addr = 'fin@two.test'"));
  assert.equal((await P.db.get("SELECT status FROM compliance_documents WHERE title = 'Old registration'")).status, 'expired');
  await f.upload('/documents', { kind: 'tax', title: 'Tax certificate 2027', expires_on: addDays(today(), 400) }, '%PDF-3', 'tax2.pdf', '/documents');
  assert.equal((await P.db.get('SELECT status FROM compliance_documents WHERE id = ?', [d1.id])).status, 'replaced');
  // scoping: the other partner cannot download it; partner technical people cannot open documents
  const a = await P.signedIn('admin@one.test');
  assert.equal((await a.go(`/documents/${d1.id}/file`)).status, 404);
  assert.doesNotMatch((await a.text('/documents?format=csv')).body, /Tax certificate/);
  assert.equal((await (await P.signedIn('tech@one.test')).go('/documents')).status, 403);
  const own = await f.go(`/documents/${d1.id}/file`);
  assert.equal(own.status, 200);
  assert.match((await s.text('/staff/documents?format=csv')).body, /Old registration/);
  assert.deepEqual(await P.S.module('compliance').summary(P.S, two.id), { valid: 1, expiring: 0, expired: 1 });
  assert.ok(one.id);
});

test('COMPLIANCE=off: its pages 404; the library still works', async () => {
  await checkSwitchedOff('COMPLIANCE', ['/staff/documents', '/documents'], '/staff/library');
});

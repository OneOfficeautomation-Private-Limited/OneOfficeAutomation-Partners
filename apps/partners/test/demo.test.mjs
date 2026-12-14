// demo: limits by level, approve with a key from the licences portal or pasted by hand, decline needs a reason, the key
// stays out of the audit log and away from other companies, extensions, the expiry job, CSV, switched off.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff, fakeService, KEY_LICENSES } from './helpers.mjs';

const open = [];
after(async () => { for (const p of open) await p.close(); });
async function portal(env = {}, fetch) {
  const P = await startPortal({ env, fetch });
  open.push(P);
  await P.person('pm@x.test', ['partner_manager']);
  const one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', technical: 'tech@one.test', finance: 'fin@one.test' } });
  const two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  return { P, one, two };
}

test('pasted key, limits by level, decline, extend, expiry', async () => {
  const { P, one, two } = await portal();
  const t = await P.signedIn('tech@one.test');
  await t.post('/demo', { product: 'platform', purpose: 'Demo for a bank' }, '/demo');
  // registered level: one at a time
  await t.post('/demo', { product: 'studio', purpose: 'Second' }, '/demo');
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM demo_requests')).n), 1);
  const d = await P.db.get('SELECT * FROM demo_requests');
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'demo.requested' AND to_addr = 'pm@x.test'"));
  const pm = await P.signedIn('pm@x.test');
  // not connected: approving needs a pasted key
  await pm.post(`/staff/demo/${d.id}`, { decision: 'approve' }, '/staff/demo');
  assert.equal((await P.db.get('SELECT status FROM demo_requests WHERE id = ?', [d.id])).status, 'submitted');
  await pm.post(`/staff/demo/${d.id}`, { decision: 'approve', key: 'KEY-SECRET-123' }, '/staff/demo');
  const ok = await P.db.get('SELECT * FROM demo_requests WHERE id = ?', [d.id]);
  assert.equal(ok.status, 'approved');
  assert.equal(ok.issued_by, 'hand');
  assert.ok(ok.ends_on > ok.starts_on);
  const aud = await P.auditHas('demo.approve', d.id);
  assert.ok(aud);
  assert.doesNotMatch(JSON.stringify(aud.detail), /KEY-SECRET/);
  // the key shows to the company, not to another company, not in the list CSV
  assert.match((await t.text(`/demo?key=${d.id}`)).body, /KEY-SECRET-123/);
  assert.doesNotMatch((await (await P.signedIn('admin@two.test')).text(`/demo?key=${d.id}`)).body, /KEY-SECRET/);
  assert.doesNotMatch((await t.text('/demo?format=csv')).body, /KEY-SECRET/);
  // finance people do not see demo licences
  assert.equal((await (await P.signedIn('fin@one.test')).go('/demo')).status, 403);
  // extend: asked once, then staff extend
  await t.post(`/demo/${d.id}/extend`, {}, '/demo');
  await pm.post(`/staff/demo/${d.id}`, { decision: 'extend' }, '/staff/demo');
  const ext = await P.db.get('SELECT * FROM demo_requests WHERE id = ?', [d.id]);
  assert.equal(Number(ext.extensions), 1);
  assert.ok(ext.ends_on > ok.ends_on);
  await t.post(`/demo/${d.id}/extend`, {}, '/demo');
  assert.equal((await P.db.get('SELECT extend_asked_at FROM demo_requests WHERE id = ?', [d.id])).extend_asked_at, null);
  // the job expires it after its end
  await P.db.update('demo_requests', d.id, { ends_on: '2020-01-01' });
  await P.S.modules.find((m) => m.id === 'demo').jobs[0].run(P.S);
  assert.equal((await P.db.get('SELECT status FROM demo_requests WHERE id = ?', [d.id])).status, 'expired');
  // a higher level gets more; decline needs a reason
  await P.S.module('orgs').setLevel(P.S, two.id, 'strategic', null, 'test');
  const a2 = await P.signedIn('admin@two.test');
  for (const n of [1, 2]) await a2.post('/demo', { product: 'platform', purpose: `Trial ${n}` }, '/demo');
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM demo_requests WHERE company_id = ?', [two.id])).n), 2);
  const d2 = await P.db.get('SELECT * FROM demo_requests WHERE company_id = ? ORDER BY id LIMIT 1', [two.id]);
  await pm.post(`/staff/demo/${d2.id}`, { decision: 'decline' }, '/staff/demo');
  assert.equal((await P.db.get('SELECT status FROM demo_requests WHERE id = ?', [d2.id])).status, 'submitted');
  await pm.post(`/staff/demo/${d2.id}`, { decision: 'decline', reason: 'Not for this product' }, '/staff/demo');
  assert.equal((await P.db.get('SELECT status FROM demo_requests WHERE id = ?', [d2.id])).status, 'declined');
  assert.match((await pm.text('/staff/demo?format=csv')).body, /Trial 1/);
  assert.equal(await P.S.module('demo').limitFor(P.S, 'certified'), 3);
});

test('the key from the licences portal', async () => {
  const svc = fakeService((url, body) => (url.endsWith('/api/service/demo-licences') ? [201, { key: `NFR-${body.partner}`, id: 'L9', ends_on: '2027-03-01' }] : [404, {}]));
  const { P, one } = await portal({ SERVICE_KEY_LICENSES: KEY_LICENSES }, svc.fetch);
  const t = await P.signedIn('tech@one.test');
  await t.post('/demo', { product: 'platform', purpose: 'Demo' }, '/demo');
  const d = await P.db.get('SELECT * FROM demo_requests');
  await (await P.signedIn('pm@x.test')).post(`/staff/demo/${d.id}`, { decision: 'approve' }, '/staff/demo');
  const ok = await P.db.get('SELECT * FROM demo_requests WHERE id = ?', [d.id]);
  assert.equal(ok.licence_key, `NFR-${one.code}`);
  assert.equal(ok.issued_by, 'licences');
  assert.equal(ok.ends_on, '2027-03-01');
  assert.equal(svc.calls[0].auth, `Bearer ${KEY_LICENSES}`);
  assert.equal(svc.calls[0].body.days, 90);
});

test('a key the licences portal signs later is collected and the partner told', async () => {
  let signed = false;
  const svc = fakeService((url, body) => {
    if (url.endsWith('/api/service/demo-licences')) return [202, { id: 'LIC-2026-0007', status: 'waiting', starts_on: '2026-12-14', ends_on: '2027-03-13' }];
    if (url.endsWith('/api/service/demo-licences/LIC-2026-0007')) return [200, signed ? { id: 'LIC-2026-0007', status: 'signed', key: '{"format":"ooa-license-1"}' } : { id: 'LIC-2026-0007', status: 'waiting' }];
    return [404, {}];
  });
  const { P, one } = await portal({ SERVICE_KEY_LICENSES: KEY_LICENSES }, svc.fetch);
  const t = await P.signedIn('tech@one.test');
  await t.post('/demo', { product: 'platform', purpose: 'Demo' }, '/demo');
  const d = await P.db.get('SELECT * FROM demo_requests');
  await (await P.signedIn('pm@x.test')).post(`/staff/demo/${d.id}`, { decision: 'approve' }, '/staff/demo');
  let row = await P.db.get('SELECT * FROM demo_requests WHERE id = ?', [d.id]);
  assert.equal(row.status, 'approved');
  assert.equal(row.licence_key, null);
  assert.equal(row.licence_ref, 'LIC-2026-0007');
  assert.equal(row.ends_on, '2027-03-13');
  assert.equal(svc.calls[0].body.partner_name, 'One Ltd');
  assert.equal(svc.calls[0].body.partner, one.code);
  assert.match((await t.text(`/demo?key=${d.id}`)).body, /being signed/);
  const collect = P.S.module('demo').collectKeys;
  assert.equal(await collect(P.S), 0);
  signed = true;
  assert.equal(await collect(P.S), 1);
  row = await P.db.get('SELECT * FROM demo_requests WHERE id = ?', [d.id]);
  assert.match(row.licence_key, /ooa-license-1/);
  assert.equal(await collect(P.S), 0);
  assert.match((await t.text(`/demo?key=${d.id}`)).body, /ooa-license-1/);
  const mail = await P.db.all("SELECT * FROM mail_outbox WHERE template = 'demo.key_ready'");
  assert.ok(mail.length >= 1);
});

test('DEMO=off: its pages 404; deals still work', async () => {
  await checkSwitchedOff('DEMO', ['/staff/demo', '/demo'], '/staff/deals');
});

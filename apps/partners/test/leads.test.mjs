// leads: from .com with its key (idempotent), matching (country, level, fewest open), accept, return goes to the next
// partner and not back, contact details hidden until accepted, time limits, won, scoping, CSV, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff, KEY_COM } from './helpers.mjs';
import { addWorkingDays } from '../src/modules/leads/index.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal({ env: { SERVICE_KEY_COM: KEY_COM } });
  await P.person('cs@x.test', ['channel_sales']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test', finance: 'fin@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  await P.S.module('orgs').setLevel(P.S, two.id, 'certified', null, 'test');
});
after(async () => { await P.close(); });

test('working days skip the weekend', () => {
  assert.equal(addWorkingDays('2026-12-11', 2), '2026-12-15'); // Friday + 2 = Tuesday
  assert.equal(addWorkingDays('2026-12-14', 2), '2026-12-16');
});

test('from .com to the best partner, returned, accepted, won', async () => {
  assert.equal((await P.api('/api/service/leads', { method: 'POST', body: { company: 'Acme' } })).status, 401);
  assert.equal((await P.api('/api/service/leads', { key: KEY_COM, method: 'POST', body: { company: 'Acme' } })).status, 422);
  const r = await P.api('/api/service/leads', { key: KEY_COM, method: 'POST', body: { company: 'Acme Bank', contact_name: 'Ana', contact_email: 'ana@acme.example', country: 'India', product: 'platform', message: 'We want a demo', ref: 'com-77' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.offered_to, 'two-ltd'); // same country, higher level
  const again = await P.api('/api/service/leads', { key: KEY_COM, method: 'POST', body: { company: 'Acme Bank', contact_email: 'ana@acme.example', ref: 'com-77' } });
  assert.equal(again.json.duplicate, true);
  const l = await P.db.get('SELECT * FROM leads_leads WHERE id = ?', [r.json.id]);
  assert.equal(l.country, 'IN');
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'leads.offered' AND to_addr = 'admin@two.test'"));
  // the partner does not see the contact details before accepting
  const b = await P.signedIn('admin@two.test');
  const page = (await b.text('/leads')).body;
  assert.match(page, /Acme Bank/);
  assert.doesNotMatch(page, /ana@acme/);
  // returned: goes to the next partner, never back
  await b.post(`/leads/${l.id}/return`, { reason: 'No banking skills' }, '/leads');
  let now = await P.db.get('SELECT * FROM leads_leads WHERE id = ?', [l.id]);
  assert.equal(now.offered_to, one.id);
  assert.deepEqual(JSON.parse(now.returned_by), [two.id]);
  assert.ok(await P.auditHas('lead.return', l.id));
  assert.equal((await b.post(`/leads/${l.id}/accept`, {}, '/leads')).status, 404);
  // one accepts, sees the contact, makes contact, wins
  const s = await P.signedIn('sales@one.test');
  await s.post(`/leads/${l.id}/accept`, {}, '/leads');
  assert.match((await s.text('/leads')).body, /ana@acme\.example/);
  now = await P.db.get('SELECT * FROM leads_leads WHERE id = ?', [l.id]);
  assert.equal(now.status, 'accepted');
  assert.ok(now.contact_by > now.accept_by);
  await s.post(`/leads/${l.id}/contacted`, {}, '/leads');
  await s.post(`/leads/${l.id}/outcome`, { result: 'won', note: 'Signed' }, '/leads');
  assert.equal((await P.db.get('SELECT status FROM leads_leads WHERE id = ?', [l.id])).status, 'won');
  assert.match((await s.text('/leads?format=csv')).body, /Acme Bank/);
  // finance people of the partner do not see leads; read-only staff cannot add
  assert.equal((await (await P.signedIn('fin@one.test')).go('/leads')).status, 403);
  assert.equal((await (await P.signedIn('ro@x.test')).post('/staff/leads', { company: 'X', contact_email: 'x@x.example' }, '/staff/leads')).status, 403);
});

test('time runs out: the lead moves on; a lead nobody matches waits in the queue', async () => {
  const cs = await P.signedIn('cs@x.test');
  await cs.post('/staff/leads', { company: 'Slow Co', contact_email: 'slow@slow.example', country: 'IN' }, '/staff/leads');
  const l = await P.db.get("SELECT * FROM leads_leads WHERE company_name = 'Slow Co'");
  assert.equal(l.status, 'offered');
  const first = l.offered_to;
  await P.db.update('leads_leads', l.id, { accept_by: '2020-01-01' });
  await P.S.modules.find((m) => m.id === 'leads').jobs[0].run(P.S);
  const moved = await P.db.get('SELECT * FROM leads_leads WHERE id = ?', [l.id]);
  assert.notEqual(moved.offered_to, first);
  assert.equal(moved.status, 'offered');
  await cs.post('/staff/leads', { company: 'Far Co', contact_email: 'far@far.example', country: 'BR' }, '/staff/leads');
  assert.equal((await P.db.get("SELECT status FROM leads_leads WHERE company_name = 'Far Co'")).status, 'new');
  // staff offer it by hand
  const far = await P.db.get("SELECT id FROM leads_leads WHERE company_name = 'Far Co'");
  await cs.post(`/staff/leads/${far.id}/offer`, { company_id: String(one.id) }, '/staff/leads');
  assert.equal((await P.db.get('SELECT offered_to FROM leads_leads WHERE id = ?', [far.id])).offered_to, one.id);
  assert.match((await cs.text('/staff/leads?format=csv')).body, /Far Co/);
});

test('LEADS=off: its pages and its API 404', async () => {
  await checkSwitchedOff('LEADS', ['/staff/leads', '/leads'], '/staff/deals');
});

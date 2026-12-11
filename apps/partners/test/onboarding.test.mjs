// onboarding: applications from .com (idempotent by ref, free-text country and type), by hand, review, checklist,
// onboarding start, approval (company active + lead contact invited), decline, agreement acceptance, CSV, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff, KEY_COM, KEY_LICENSES } from './helpers.mjs';

let P;
before(async () => {
  P = await startPortal({ env: { SERVICE_KEY_COM: KEY_COM, SERVICE_KEY_LICENSES: KEY_LICENSES } });
  await P.person('admin@x.test', ['admin']);
  await P.person('sales@x.test', ['channel_sales']);
});
after(async () => { await P.close(); });

const app = (ref, extra = {}) => ({ ref, company: 'Acme Automation', website: 'https://acme.example', country: 'India', type: 'Reseller', contact: { name: 'Asha Rao', email: 'asha@acme.example', phone: '+91 1' }, message: 'We sell RPA.', submitted_at: '2026-12-11T10:00:00Z', ...extra });

test('POST /api/onboarding/applications: key com, 201 then 200 for the same ref, country and type as free text', async () => {
  assert.equal((await P.api('/api/onboarding/applications', { method: 'POST', body: app('lead-1') })).status, 401);
  assert.equal((await P.api('/api/onboarding/applications', { method: 'POST', body: app('lead-1'), key: KEY_LICENSES })).status, 401);
  const a = await P.api('/api/onboarding/applications', { method: 'POST', body: app('lead-1'), key: KEY_COM });
  assert.equal(a.status, 201, a.text);
  const b = await P.api('/api/onboarding/applications', { method: 'POST', body: app('lead-1'), key: KEY_COM });
  assert.equal(b.status, 200);
  assert.equal(b.json.id, a.json.id);
  const row = await P.db.get('SELECT * FROM onboarding_applications WHERE id = ?', [a.json.id]);
  assert.equal(row.country, 'IN');
  assert.equal(row.country_text, 'India');
  assert.equal(row.type, 'reseller');
  const c = await P.api('/api/onboarding/applications', { method: 'POST', body: app('lead-2', { country: 'Narnia', type: 'Systems house' }), key: KEY_COM });
  const row2 = await P.db.get('SELECT * FROM onboarding_applications WHERE id = ?', [c.json.id]);
  assert.equal(row2.country, null);
  assert.equal(row2.country_text, 'Narnia');
  assert.equal(row2.type, 'other');
  assert.equal(row2.type_other, 'Systems house');
  const coded = await P.api('/api/onboarding/applications', { method: 'POST', body: app('lead-3', { country: 'AE' }), key: KEY_COM });
  assert.equal((await P.db.get('SELECT country FROM onboarding_applications WHERE id = ?', [coded.json.id])).country, 'AE');
  assert.equal((await P.api('/api/onboarding/applications', { method: 'POST', body: { ref: 'x' }, key: KEY_COM })).status, 422);
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'onboarding.received' AND to_addr = 'admin@x.test'"));
  assert.ok(await P.auditHas('application.create', a.json.id));
});

test('review, checklist, start onboarding, approve: the company is active and the contact is its partner admin', async () => {
  const id = (await P.api('/api/onboarding/applications', { method: 'POST', body: app('lead-10', { company: 'Flow Partners', contact: { name: 'Lead Person', email: 'lead@flow.example' } }), key: KEY_COM })).json.id;
  const s = await P.signedIn('admin@x.test');
  await s.post(`/staff/applications/${id}/review`, {}, `/staff/applications/${id}`);
  await s.post(`/staff/applications/${id}/checklist`, { item: 'training', done: '1' }, `/staff/applications/${id}`);
  assert.equal(Number((await P.db.get("SELECT done FROM onboarding_checklists WHERE application_id = ? AND item = 'training'", [id])).done), 1);
  assert.ok(await P.auditHas('application.checklist', id));
  await s.post(`/staff/applications/${id}/onboard`, { level: 'registered' }, `/staff/applications/${id}`);
  let a = await P.db.get('SELECT * FROM onboarding_applications WHERE id = ?', [id]);
  assert.equal(a.status, 'onboarding');
  const company = await P.S.module('orgs').company(P.S, a.company_id);
  assert.equal(company.status, 'onboarding');
  const lead = await P.db.get('SELECT * FROM team_members WHERE company_id = ? AND email = ?', [company.id, 'lead@flow.example']);
  assert.equal(lead.role, 'partner_admin');
  // the lead contact signs in and accepts the agreement
  await s.post('/staff/agreement', { version: '2026-12', text: 'The partner agreement text.' }, '/staff/agreement');
  await P.person('lead@flow.example');
  const l = await P.signedIn('lead@flow.example');
  assert.match((await l.text('/agreement')).body, /The partner agreement text/);
  await l.post('/agreement', { version: '2026-12', accept: 'on' }, '/agreement');
  const acc = await P.db.get('SELECT * FROM onboarding_agreements WHERE company_id = ?', [company.id]);
  assert.equal(acc.version, '2026-12');
  assert.equal(acc.accepted_email, 'lead@flow.example');
  assert.equal(Number((await P.db.get("SELECT done FROM onboarding_checklists WHERE application_id = ? AND item = 'agreement'", [id])).done), 1);
  // approve
  const seen = [];
  P.S.events.on('company.activated', (p) => { seen.push(p.company.id); });
  await s.post(`/staff/applications/${id}/approve`, { level: 'certified' }, `/staff/applications/${id}`);
  a = await P.db.get('SELECT * FROM onboarding_applications WHERE id = ?', [id]);
  assert.equal(a.status, 'approved');
  const after2 = await P.S.module('orgs').company(P.S, a.company_id);
  assert.equal(after2.status, 'active');
  assert.equal(after2.level, 'certified');
  assert.deepEqual(seen, [after2.id]);
  assert.ok(await P.auditHas('application.approve', id));
  // the lead was not invited twice
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM team_members WHERE company_id = ?', [after2.id])).n), 1);
});

test('approve straight from new makes the company and invites the contact', async () => {
  const id = (await P.api('/api/onboarding/applications', { method: 'POST', body: app('lead-11', { company: 'Quick Co', contact: { name: 'Q', email: 'q@quick.example' } }), key: KEY_COM })).json.id;
  const s = await P.signedIn('admin@x.test');
  await s.post(`/staff/applications/${id}/approve`, { level: 'registered' }, `/staff/applications/${id}`);
  const a = await P.db.get('SELECT * FROM onboarding_applications WHERE id = ?', [id]);
  assert.equal((await P.S.module('orgs').company(P.S, a.company_id)).status, 'active');
  assert.ok(await P.db.get("SELECT id FROM team_members WHERE email = 'q@quick.example' AND role = 'partner_admin'"));
});

test('decline needs a reason and e-mails it; staff add applications by hand; CSV; channel sales only look', async () => {
  const s = await P.signedIn('admin@x.test');
  let r = await s.post('/staff/applications/new', { company: 'Hand Co', contact_name: 'H', contact_email: 'h@hand.example', country: 'QA', type: 'referral' }, '/staff/applications/new');
  const id = Number(r.headers.get('location').split('/').pop());
  assert.equal((await P.db.get('SELECT source FROM onboarding_applications WHERE id = ?', [id])).source, 'staff');
  await s.post(`/staff/applications/${id}/decline`, { reason: '' }, `/staff/applications/${id}`);
  assert.equal((await P.db.get('SELECT status FROM onboarding_applications WHERE id = ?', [id])).status, 'new');
  await s.post(`/staff/applications/${id}/decline`, { reason: 'Not in our regions yet.', notify: 'on' }, `/staff/applications/${id}`);
  assert.equal((await P.db.get('SELECT status FROM onboarding_applications WHERE id = ?', [id])).status, 'declined');
  assert.match((await P.db.get("SELECT body FROM mail_outbox WHERE to_addr = 'h@hand.example'")).body, /Not in our regions yet/);
  const csv = await s.text('/staff/applications?format=csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.body, /Hand Co/);
  const cs = await P.signedIn('sales@x.test');
  assert.equal((await cs.go(`/staff/applications/${id}`)).status, 200);
  r = await cs.post(`/staff/applications/${id}/review`, {}, `/staff/applications/${id}`);
  assert.equal(r.status, 403);
});

test('ONBOARDING=off: its pages and its API answer 404; companies still work', async () => {
  await checkSwitchedOff('ONBOARDING', ['/staff/applications', '/agreement', '/api/onboarding/applications'], '/staff/companies');
});

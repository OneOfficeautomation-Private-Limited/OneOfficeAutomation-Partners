// deals: registration, clash check, approve/decline, protection, stages and history, the reminder job, won -> customer,
// scoping between partners, CSV, audit, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';
import { today, addDays } from '../src/lib/web.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('cs@x.test', ['channel_sales']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', technical: 'tech@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { sales: 'sales@two.test' } });
  await P.partnerCompany('Waiting Ltd', { status: 'onboarding', people: { partner_admin: 'admin@wait.test' } });
});
after(async () => { await P.close(); });

const register = async (b, fields) => {
  const r = await b.post('/deals/new', { stage: 'qualify', currency: 'USD', ...fields }, '/deals/new');
  assert.equal(r.status, 303);
  return Number(r.headers.get('location').split('/').pop());
};

test('a partner registers a deal; another partner with the same customer is flagged for staff only', async () => {
  const a = await P.signedIn('admin@one.test');
  const d1 = await register(a, { customer: 'Globex GmbH', domain: 'https://www.globex.example/de', country: 'DE', contact_email: 'hank@globex.example', value: '25,000' });
  const row = await P.db.get('SELECT * FROM deals_deals WHERE id = ?', [d1]);
  assert.equal(row.customer_domain, 'globex.example');
  assert.equal(Number(row.value_amount), 25000);
  assert.equal(Number(row.clash), 0);
  assert.ok(await P.auditHas('deal.register', d1));
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'deals.registered' AND to_addr = 'cs@x.test'"));
  const s = await P.signedIn('sales@two.test');
  const d2 = await register(s, { customer: 'GLOBEX  gmbh', contact_email: 'other@globex.example' });
  assert.equal(Number((await P.db.get('SELECT clash FROM deals_deals WHERE id = ?', [d2])).clash), 1);
  assert.equal(Number((await P.db.get('SELECT clash FROM deals_deals WHERE id = ?', [d1])).clash), 1);
  // the partner does not see the other partner's deal, nor the word about it
  const page = await s.text(`/deals/${d2}`);
  assert.doesNotMatch(page.body, /One Ltd/);
  assert.equal((await s.go(`/deals/${d1}`)).status, 404);
  assert.doesNotMatch((await s.text('/deals?format=csv')).body, /hank@globex/);
  // staff see the clash
  const c = await P.signedIn('cs@x.test');
  const staffPage = await c.text(`/staff/deals/${d2}`);
  assert.match(staffPage.body, /Other open deals with this customer/);
  assert.match(staffPage.body, /One Ltd/);
  assert.match((await c.text('/staff/deals?flagged=1')).body, /Globex/);
});

test('staff approve (protection days) and decline (reason); partner gets e-mails; history is kept', async () => {
  const a = await P.signedIn('admin@one.test');
  const d = await register(a, { customer: 'Initech', domain: 'initech.example' });
  const x = await register(a, { customer: 'Hooli', domain: 'hooli.example' });
  const c = await P.signedIn('cs@x.test');
  await c.post(`/staff/deals/${d}/approve`, { days: '30' }, `/staff/deals/${d}`);
  const row = await P.db.get('SELECT * FROM deals_deals WHERE id = ?', [d]);
  assert.equal(row.status, 'approved');
  assert.equal(row.protected_until, addDays(today(), 30));
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'deals.decided' AND to_addr = 'admin@one.test'"));
  await c.post(`/staff/deals/${x}/decline`, { reason: '' }, `/staff/deals/${x}`);
  assert.equal((await P.db.get('SELECT status FROM deals_deals WHERE id = ?', [x])).status, 'submitted');
  await c.post(`/staff/deals/${x}/decline`, { reason: 'Already a direct customer.' }, `/staff/deals/${x}`);
  assert.equal((await P.db.get('SELECT reason FROM deals_deals WHERE id = ?', [x])).reason, 'Already a direct customer.');
  assert.match((await a.text(`/deals/${x}`)).body, /Already a direct customer/);
  // stage change by the partner, then won -> a customer
  await a.post(`/deals/${d}/stage`, { stage: 'other', stage_other: 'Pilot', note: 'pilot started' }, `/deals/${d}`);
  const st = await P.db.get('SELECT stage, stage_other FROM deals_deals WHERE id = ?', [d]);
  assert.deepEqual([st.stage, st.stage_other], ['other', 'Pilot']);
  await a.post(`/deals/${d}/close`, { result: 'won' }, `/deals/${d}`);
  assert.equal((await P.db.get('SELECT status FROM deals_deals WHERE id = ?', [d])).status, 'won');
  const hist = await P.db.all('SELECT * FROM deals_stage_history WHERE deal_id = ? ORDER BY id', [d]);
  assert.deepEqual(hist.map((h) => h.to_status), ['submitted', 'approved', 'approved', 'won']);
  const cust = await P.db.get('SELECT * FROM customers_links WHERE deal_id = ?', [d]);
  assert.equal(cust.name, 'Initech');
  assert.equal(Number(cust.company_id), one.id);
  // read-only staff may not decide
  const ro = await P.signedIn('ro@x.test');
  assert.equal((await ro.post(`/staff/deals/${x}/approve`, {}, '/staff/deals')).status, 403);
  const csv = await ro.text('/staff/deals?format=csv');
  assert.match(csv.body, /Initech/);
  assert.match(csv.body, /One Ltd/);
});

test('the protection job reminds before the end and marks ended protection expired', async () => {
  const a = await P.signedIn('admin@one.test');
  const soon = await register(a, { customer: 'Soon Co' });
  const gone = await register(a, { customer: 'Gone Co' });
  await P.db.update('deals_deals', soon, { status: 'approved', protected_until: addDays(today(), 5) });
  await P.db.update('deals_deals', gone, { status: 'approved', protected_until: addDays(today(), -1) });
  await P.S.runJobsOnce();
  assert.ok((await P.db.get('SELECT reminded_at FROM deals_deals WHERE id = ?', [soon])).reminded_at);
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'deals.expiring' AND to_addr = 'admin@one.test'"));
  assert.equal((await P.db.get('SELECT status FROM deals_deals WHERE id = ?', [gone])).status, 'expired');
  const before = Number((await P.db.get("SELECT COUNT(*) AS n FROM mail_outbox WHERE template = 'deals.expiring'")).n);
  await P.S.runJobsOnce();
  assert.equal(Number((await P.db.get("SELECT COUNT(*) AS n FROM mail_outbox WHERE template = 'deals.expiring'")).n), before, 'one reminder only');
});

test('who may register: technical people may not; a company in onboarding may not yet', async () => {
  const t = await P.signedIn('tech@one.test');
  assert.equal((await t.go('/deals')).status, 403);
  const w = await P.signedIn('admin@wait.test');
  assert.equal((await w.go('/deals')).status, 200);
  assert.equal((await w.go('/deals/new')).status, 403);
  const s = await P.signedIn('sales@two.test');
  const first = (await P.db.get('SELECT id FROM deals_deals WHERE company_id = ? ORDER BY id LIMIT 1', [one.id])).id;
  assert.equal((await s.post(`/deals/${first}/close`, { result: 'won' }, '/deals')).status, 404);
  assert.ok(two.id);
});

test('DEALS=off: deal pages 404; companies still work', async () => {
  await checkSwitchedOff('DEALS', ['/staff/deals', '/deals', '/deals/new'], '/staff/companies');
});

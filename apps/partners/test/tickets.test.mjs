// tickets: raised on the support portal with the desk key, partner and customer named, matched organisation, the
// customer copied, internal notes hidden, replies, a failed call kept with its reason, not connected, scoping, CSV, off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff, fakeService } from './helpers.mjs';

const KEY = `ooa_7_${'s'.repeat(30)}`;
let P; let one; let two; let svc; let fail = false;
before(async () => {
  svc = fakeService((url, body, init) => {
    if (fail) return [503, { error: 'down' }];
    if (url.endsWith('/api/v1/tickets') && init.method === 'POST') return [201, { number: 'T-1001', status: 'new', status_label: 'New', status_category: 'new' }];
    if (url.endsWith('/api/v1/tickets/T-1001')) return [200, { number: 'T-1001', status_label: 'Waiting on you', status_category: 'waiting', messages: [{ at: '2026-12-14T10:00:00Z', kind: 'created', author: 'Desk', internal: false, body: 'First message' }, { at: '2026-12-14T11:00:00Z', kind: 'note', author: 'Agent', internal: true, body: 'SECRET NOTE' }, { at: '2026-12-14T12:00:00Z', kind: 'reply', author: 'Agent', internal: false, body: 'Please send the log' }] }];
    if (url.endsWith('/api/v1/tickets/T-1001/replies')) return [201, { ok: true }];
    return [404, {}];
  });
  P = await startPortal({ env: { SUPPORT_API_KEY: KEY, SUPPORT_URL: 'https://support.test' }, fetch: svc.fetch });
  await P.person('pm@x.test', ['partner_manager']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', technical: 'tech@one.test', finance: 'fin@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  const a = await P.signedIn('admin@one.test');
  await a.post('/customers', { name: 'Globex', domain: 'globex.example', country: 'DE', contact_email: 'it@globex.example' }, '/customers');
});
after(async () => { await P.close(); });

test('raise, follow, reply; matched organisation; customer copied', async () => {
  const cust = await P.db.get("SELECT * FROM customers_links WHERE name = 'Globex'");
  if (!cust.contact_email) await P.db.update('customers_links', cust.id, { contact_email: 'it@globex.example' });
  const pm = await P.signedIn('pm@x.test');
  await pm.post('/staff/tickets/orgs', { customer_id: String(cust.id), support_org_id: '42' }, '/staff/tickets');
  const t = await P.signedIn('tech@one.test');
  const r = await t.post('/tickets', { customer_id: String(cust.id), subject: 'Runner stops', body: 'It stops after an hour.' }, '/tickets');
  assert.equal(r.status, 303);
  const call = svc.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/v1/tickets'));
  assert.equal(call.auth, `Bearer ${KEY}`);
  assert.equal(call.body.organisation_id, 42);
  assert.match(call.body.subject, /^\[Globex\] Runner stops/);
  assert.match(call.body.body, /Raised by partner One Ltd .*tech@one\.test.* for customer Globex/);
  const row = await P.db.get('SELECT * FROM tickets_tickets');
  assert.equal(row.number, 'T-1001');
  assert.ok(await P.auditHas('ticket.raise', row.id));
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'tickets.copied' AND to_addr = 'it@globex.example'"));
  const page = (await t.text(`/tickets/${row.id}`)).body;
  assert.match(page, /Please send the log/);
  assert.match(page, /Waiting on you/);
  assert.doesNotMatch(page, /SECRET NOTE/);
  await t.post(`/tickets/${row.id}/reply`, { body: 'Log attached on the portal' }, `/tickets/${row.id}`);
  assert.match(svc.calls.at(-1).body.body, /Log attached/);
  // another partner cannot see it; finance people cannot raise
  assert.equal((await (await P.signedIn('admin@two.test')).go(`/tickets/${row.id}`)).status, 404);
  assert.equal((await (await P.signedIn('fin@one.test')).go('/tickets')).status, 403);
  // a customer of another partner cannot be chosen
  const b = await P.signedIn('admin@two.test');
  await b.post('/tickets', { customer_id: String(cust.id), subject: 'x', body: 'y' }, '/tickets');
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM tickets_tickets')).n), 1);
  assert.match((await pm.text('/staff/tickets?format=csv')).body, /T-1001/);
});

test('the support portal fails: kept with its reason', async () => {
  fail = true;
  try {
    const cust = await P.db.get("SELECT * FROM customers_links WHERE name = 'Globex'");
    const t = await P.signedIn('tech@one.test');
    await t.post('/tickets', { customer_id: String(cust.id), subject: 'Second', body: 'Details' }, '/tickets');
    const row = await P.db.get("SELECT * FROM tickets_tickets WHERE subject = 'Second'");
    assert.equal(row.number, null);
    assert.match(row.problem, /503/);
  } finally { fail = false; }
});

test('not connected: the page says so', async () => {
  const Q = await startPortal();
  try {
    await Q.partnerCompany('Solo Ltd', { people: { partner_admin: 'admin@solo.test' } });
    assert.match((await (await Q.signedIn('admin@solo.test')).text('/tickets')).body, /not switched on yet/);
  } finally { await Q.close(); }
});

test('TICKETS=off: its pages 404; customers still work', async () => {
  await checkSwitchedOff('TICKETS', ['/staff/tickets', '/tickets'], '/staff/customers');
});

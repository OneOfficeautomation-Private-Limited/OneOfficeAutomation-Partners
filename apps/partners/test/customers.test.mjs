// customers: added by deal.won and by hand, licence summary from licenses. (and "not connected" without a key), scoping,
// CSV, audit, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff, fakeService, KEY_LICENSES } from './helpers.mjs';

let P; let lic; let one; let two;
before(async () => {
  lic = fakeService((url) => (url.includes('partner=one-ltd')
    ? [200, { customers: [{ id: 12, name: 'Globex', country: 'DE', licences: { active: 2, expiring_30: 1, expired: 0 }, next_expiry: '2027-03-31' }] }]
    : [200, { customers: [] }]));
  P = await startPortal({ env: { SERVICE_KEY_LICENSES: KEY_LICENSES, LICENSES_URL: 'https://lic.test' }, fetch: lic.fetch });
  await P.person('fin@x.test', ['finance']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', finance: 'fin@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
});
after(async () => { await P.close(); });

test('a won deal adds the customer once; a partner adds and removes its own by hand', async () => {
  const deal = { id: 999, company_id: one.id, customer: { name: 'Globex', domain: 'globex.example', country: 'DE', contact_name: 'Hank', contact_email: 'hank@globex.example' } };
  await P.S.events.emit('deal.won', { deal });
  await P.S.events.emit('deal.won', { deal });
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM customers_links WHERE deal_id = 999')).n), 1);
  assert.ok(await P.auditHas('customer.create'));
  const a = await P.signedIn('admin@one.test');
  await a.post('/customers', { name: 'Initech', domain: 'initech.example', country: 'US' }, '/customers');
  const c = await P.db.get("SELECT * FROM customers_links WHERE name = 'Initech'");
  assert.equal(c.source, 'manual');
  await a.post('/customers', { name: 'initech' }, '/customers');
  assert.match(await a.flash('/customers'), /already/);
  // another partner cannot remove it nor see it
  const b = await P.signedIn('admin@two.test');
  assert.equal((await b.post(`/customers/${c.id}/delete`, {}, '/customers')).status, 404);
  assert.doesNotMatch((await b.text('/customers')).body, /Initech|Globex/);
  assert.doesNotMatch((await b.text('/customers?format=csv')).body, /Initech/);
  await a.post(`/customers/${c.id}/delete`, {}, '/customers');
  assert.equal(await P.db.get('SELECT id FROM customers_links WHERE id = ?', [c.id]), undefined);
  assert.ok(await P.auditHas('customer.delete', c.id));
});

test('licence summary from licenses. (key, partner code), kept for 10 minutes', async () => {
  const a = await P.signedIn('admin@one.test');
  const page = await a.text('/customers');
  assert.match(page.body, /2027-03-31/);
  const n = lic.calls.length;
  await a.text('/customers');
  assert.equal(lic.calls.length, n, 'cached');
  assert.equal(lic.calls[0].auth, `Bearer ${KEY_LICENSES}`);
  assert.equal(lic.calls[0].url, 'https://lic.test/api/service/partner-customers?partner=one-ltd');
  // finance people of a partner do not see customers
  const f = await P.signedIn('fin@one.test');
  assert.equal((await f.go('/customers')).status, 403);
  assert.ok(two.id);
});

test('without the licenses key the page says it is not connected', async () => {
  const p = await startPortal();
  try {
    await p.partnerCompany('Solo Ltd', { people: { partner_admin: 'admin@solo.test' } });
    const a = await p.signedIn('admin@solo.test');
    assert.match((await a.text('/customers')).body, /Not connected to the licenses portal/);
  } finally { await p.close(); }
});

test('staff see every partner customer, with CSV', async () => {
  const f = await P.signedIn('fin@x.test');
  const csv = await f.text('/staff/customers?format=csv');
  assert.equal(csv.status, 200);
  assert.match(csv.body, /Globex/);
  assert.match(csv.body, /One Ltd/);
});

test('CUSTOMERS=off: customer pages 404; deals still work', async () => {
  await checkSwitchedOff('CUSTOMERS', ['/staff/customers', '/customers'], '/staff/deals');
});

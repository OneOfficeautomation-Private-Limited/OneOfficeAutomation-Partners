// renewals: due licences become one protected deal each (not twice, not when far off), the partner is told, the result
// follows the deal, scoping, not connected, CSV, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff, fakeService, KEY_LICENSES } from './helpers.mjs';

const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
let P; let one; let two;
before(async () => {
  const lic = fakeService((url) => (url.includes('partner=one-ltd')
    ? [200, { customers: [
      { id: 12, name: 'Globex', country: 'DE', licences: { active: 2, expiring_30: 1, expired: 0 }, next_expiry: inDays(40) },
      { id: 13, name: 'Far Away Co', country: 'IN', licences: { active: 1 }, next_expiry: inDays(200) },
      { id: 14, name: 'Lapsed Co', licences: { active: 0 }, next_expiry: inDays(-5) },
    ] }]
    : [200, { customers: [] }]));
  P = await startPortal({ env: { SERVICE_KEY_LICENSES: KEY_LICENSES, LICENSES_URL: 'https://lic.test' }, fetch: lic.fetch });
  await P.person('cs@x.test', ['channel_sales']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test', technical: 'tech@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
});
after(async () => { await P.close(); });

test('due licences open one protected deal each', async () => {
  const cs = await P.signedIn('cs@x.test');
  await cs.post('/staff/renewals/scan', {}, '/staff/renewals');
  const rows = await P.db.all('SELECT * FROM renewals_renewals');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].customer_name, 'Globex');
  const deal = await P.db.get('SELECT * FROM deals_deals WHERE id = ?', [rows[0].deal_id]);
  assert.equal(deal.company_id, one.id);
  assert.equal(deal.status, 'approved');
  assert.equal(deal.protected_until, inDays(40));
  assert.ok(await P.auditHas('renewal.open', rows[0].id));
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'renewals.opened' AND to_addr = 'sales@one.test'"));
  // again: nothing new
  await P.S.module('renewals').scan(P.S);
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM renewals_renewals')).n), 1);
  // read-only staff see it, cannot run the check
  const ro = await P.signedIn('ro@x.test');
  assert.match((await ro.text('/staff/renewals')).body, /Globex/);
  assert.equal((await ro.post('/staff/renewals/scan', {}, '/staff/renewals')).status, 403);
  // the partner sees it and its deal; another partner and technical people do not
  const s = await P.signedIn('sales@one.test');
  assert.match((await s.text('/renewals')).body, /Globex/);
  assert.match((await s.text(`/deals/${deal.id}`)).body, /Globex/);
  assert.doesNotMatch((await (await P.signedIn('admin@two.test')).text('/renewals')).body, /Globex/);
  assert.equal((await (await P.signedIn('tech@one.test')).go('/renewals')).status, 403);
  // the deal is won: so is the renewal
  const a = await P.signedIn('admin@one.test');
  await a.post(`/deals/${deal.id}/close`, { result: 'won' }, `/deals/${deal.id}`);
  assert.equal((await P.db.get('SELECT status FROM deals_deals WHERE id = ?', [deal.id])).status, 'won');
  assert.equal((await P.db.get('SELECT status FROM renewals_renewals WHERE id = ?', [rows[0].id])).status, 'won');
  assert.match((await cs.text('/staff/renewals?format=csv')).body, /Globex/);
});

test('not connected: the check says so', async () => {
  const Q = await startPortal();
  try {
    await Q.partnerCompany('Solo Ltd');
    const got = await Q.S.module('renewals').scan(Q.S);
    assert.equal(got.opened, 0);
    assert.match(got.problems.join(' '), /Not connected/);
  } finally { await Q.close(); }
});

test('RENEWALS=off: its pages 404; deals still work', async () => {
  await checkSwitchedOff('RENEWALS', ['/staff/renewals', '/renewals'], '/staff/deals');
});

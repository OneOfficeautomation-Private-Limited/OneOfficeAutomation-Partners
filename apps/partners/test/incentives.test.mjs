// incentives: records, claims (approve makes a record, decline needs a reason), statements per period, scoping, CSV,
// audit, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('fin@x.test', ['finance']);
  await P.person('cs@x.test', ['channel_sales']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', finance: 'fin@one.test', sales: 'sales@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
});
after(async () => { await P.close(); });

test('records, claims and a statement', async () => {
  const f = await P.signedIn('fin@x.test');
  await f.post('/staff/incentives/entries', { company_id: String(one.id), kind: 'commission', amount: '1,250.50', currency: 'USD', period: '2026-11', note: 'Q4 deal' }, '/staff/incentives');
  await f.post('/staff/incentives/entries', { company_id: String(two.id), kind: 'mdf', amount: '300', currency: 'EUR', period: '2026-11' }, '/staff/incentives');
  const e = await P.db.get('SELECT * FROM incentives_entries WHERE company_id = ?', [one.id]);
  assert.equal(Number(e.amount_cents), 125050);
  assert.ok(await P.auditHas('incentive.create', e.id));
  // a partner's finance person claims
  const pf = await P.signedIn('fin@one.test');
  await pf.post('/incentives/claims', { kind: 'other', kind_other: 'Event stand', amount: '500', currency: 'other', currency_other: 'QAR', period: '2026-11', description: 'Trade fair' }, '/incentives');
  const claim = await P.db.get('SELECT * FROM incentives_claims WHERE company_id = ?', [one.id]);
  assert.equal(claim.currency, 'other');
  assert.equal(claim.currency_other, 'QAR');
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'incentives.claim' AND to_addr = 'fin@x.test'"));
  await f.post(`/staff/incentives/claims/${claim.id}`, { decision: 'decline' }, '/staff/incentives');
  assert.equal((await P.db.get('SELECT status FROM incentives_claims WHERE id = ?', [claim.id])).status, 'submitted');
  await f.post(`/staff/incentives/claims/${claim.id}`, { decision: 'approve' }, '/staff/incentives');
  assert.equal((await P.db.get('SELECT status FROM incentives_claims WHERE id = ?', [claim.id])).status, 'approved');
  assert.ok(await P.db.get('SELECT id FROM incentives_entries WHERE claim_id = ?', [claim.id]));
  assert.ok(await P.auditHas('claim.approve', claim.id));
  // statement
  const r = await f.post('/staff/incentives/statements', { company_id: String(one.id), from: '2026-10', to: '2026-12' }, '/staff/incentives');
  const sid = Number(r.headers.get('location').split('/').pop());
  const st = await P.db.get('SELECT * FROM incentives_statements WHERE id = ?', [sid]);
  assert.deepEqual(JSON.parse(st.totals), { USD: 125050, QAR: 50000 });
  // the partner sees its statement, CSV, and not the other company's
  const pa = await P.signedIn('admin@one.test');
  assert.match((await pa.text(`/incentives/statements/${sid}`)).body, /1,250\.50 USD/);
  assert.match((await pa.text(`/incentives/statements/${sid}?format=csv`)).body, /1250\.50/);
  const other = await P.signedIn('admin@two.test');
  assert.equal((await other.go(`/incentives/statements/${sid}`)).status, 404);
  assert.doesNotMatch((await other.text('/incentives?format=csv')).body, /1250/);
  // sales people of a partner and channel sales staff do not see incentives
  assert.equal((await (await P.signedIn('sales@one.test')).go('/incentives')).status, 403);
  assert.equal((await (await P.signedIn('cs@x.test')).go('/staff/incentives')).status, 403);
  assert.match((await f.text('/staff/incentives?list=claims&format=csv')).body, /Trade fair/);
});

test('INCENTIVES=off: its pages 404; deals still work', async () => {
  await checkSwitchedOff('INCENTIVES', ['/staff/incentives', '/incentives'], '/staff/deals');
});

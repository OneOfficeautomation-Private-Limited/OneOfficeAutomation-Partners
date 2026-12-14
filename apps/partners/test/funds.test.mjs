// funds: budget by level, request within it, approve or decline with a reason, claim with proof up to the approved amount,
// refused claim goes back, approved claim counts and sends its event, lapsed after the claim date, scoping, CSV, off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';

const year = new Date().getUTCFullYear();
const day = `${year}-06-15`;
let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('fin@x.test', ['finance']);
  await P.person('cs@x.test', ['channel_sales']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', finance: 'fin@one.test', sales: 'sales@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  await P.S.module('orgs').setLevel(P.S, one.id, 'certified', null, 'test');
});
after(async () => { await P.close(); });

test('request, approve, claim with proof, budget', async () => {
  const pf = await P.signedIn('fin@one.test');
  assert.match((await pf.text('/funds')).body, /2,000\.00 USD/);
  await pf.post('/funds', { title: 'Too big', kind: 'event', activity_on: day, amount: '2500', description: 'x' }, '/funds');
  assert.equal(await P.db.get('SELECT id FROM funds_requests'), undefined);
  await pf.post('/funds', { title: 'Bank webinar', kind: 'webinar', activity_on: day, amount: '1,500', description: 'Two sessions for banks' }, '/funds');
  const x = await P.db.get('SELECT * FROM funds_requests');
  assert.equal(Number(x.amount_cents), 150000);
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'funds.request' AND to_addr = 'fin@x.test'"));
  const f = await P.signedIn('fin@x.test');
  await f.post(`/staff/funds/${x.id}`, { decision: 'approve' }, '/staff/funds');
  const ok = await P.db.get('SELECT * FROM funds_requests WHERE id = ?', [x.id]);
  assert.equal(ok.status, 'approved');
  assert.equal(ok.claim_by, `${year}-08-14`);
  assert.equal((await P.S.module('funds').budget(P.S, await P.S.module('orgs').company(P.S, one.id))).left, 50000);
  // claim more than approved: refused; with proof: sent
  let r = await pf.upload(`/funds/${x.id}/claim`, { amount: '1600' }, '%PDF-1', 'proof.pdf', '/funds');
  assert.equal((await P.db.get('SELECT status FROM funds_requests WHERE id = ?', [x.id])).status, 'approved');
  r = await pf.upload(`/funds/${x.id}/claim`, { amount: '1200', proof_note: '80 people came' }, '%PDF-1', 'proof.pdf', '/funds');
  assert.equal(r.status, 303);
  let c = await P.db.get('SELECT * FROM funds_requests WHERE id = ?', [x.id]);
  assert.equal(c.status, 'proof_sent');
  assert.equal(Number(c.claim_cents), 120000);
  assert.equal((await f.go(`/staff/funds/${x.id}/proof`)).status, 200);
  assert.equal((await (await P.signedIn('admin@two.test')).go(`/funds/${x.id}/proof`)).status, 404);
  // refuse needs a reason and sends it back; then approve
  await f.post(`/staff/funds/${x.id}`, { decision: 'claim_decline', reason: 'The invoice is missing' }, '/staff/funds');
  assert.equal((await P.db.get('SELECT status FROM funds_requests WHERE id = ?', [x.id])).status, 'approved');
  await pf.upload(`/funds/${x.id}/claim`, { amount: '1200' }, '%PDF-2', 'invoice.pdf', '/funds');
  let fired = null;
  P.S.events.on?.('funds.claim_approved', (p) => { fired = p; });
  await f.post(`/staff/funds/${x.id}`, { decision: 'claim_approve' }, '/staff/funds');
  c = await P.db.get('SELECT * FROM funds_requests WHERE id = ?', [x.id]);
  assert.equal(c.status, 'claim_approved');
  assert.ok(await P.auditHas('funds.claim_approve', x.id));
  if (P.S.events.on) assert.equal(fired?.amount_cents, 120000);
  // the unclaimed 300 goes back into the budget
  assert.equal((await P.S.module('funds').budget(P.S, await P.S.module('orgs').company(P.S, one.id))).left, 80000);
  assert.match((await f.text('/staff/funds?format=csv')).body, /Bank webinar/);
  // sales people and channel sales do not see funds; a registered-level company has no budget
  assert.equal((await (await P.signedIn('sales@one.test')).go('/funds')).status, 403);
  assert.equal((await (await P.signedIn('cs@x.test')).go('/staff/funds')).status, 403);
  assert.match((await (await P.signedIn('admin@two.test')).text('/funds')).body, /no marketing budget/);
});

test('decline needs a reason; an approval past its claim date lapses', async () => {
  const pf = await P.signedIn('fin@one.test');
  await pf.post('/funds', { title: 'Flyers', kind: 'print', activity_on: day, amount: '100', description: 'Flyers' }, '/funds');
  await pf.post('/funds', { title: 'Old fair', kind: 'event', activity_on: day, amount: '100', description: 'Fair' }, '/funds');
  const [a, b] = await P.db.all("SELECT * FROM funds_requests WHERE status = 'submitted' ORDER BY id");
  const f = await P.signedIn('fin@x.test');
  await f.post(`/staff/funds/${a.id}`, { decision: 'decline' }, '/staff/funds');
  assert.equal((await P.db.get('SELECT status FROM funds_requests WHERE id = ?', [a.id])).status, 'submitted');
  await f.post(`/staff/funds/${a.id}`, { decision: 'decline', reason: 'Not this year' }, '/staff/funds');
  assert.equal((await P.db.get('SELECT status FROM funds_requests WHERE id = ?', [a.id])).status, 'declined');
  await f.post(`/staff/funds/${b.id}`, { decision: 'approve' }, '/staff/funds');
  await P.db.update('funds_requests', b.id, { claim_by: '2020-01-01' });
  await P.S.modules.find((m) => m.id === 'funds').jobs[0].run(P.S);
  assert.equal((await P.db.get('SELECT status FROM funds_requests WHERE id = ?', [b.id])).status, 'lapsed');
});

test('FUNDS=off: its pages 404; incentives still work', async () => {
  await checkSwitchedOff('FUNDS', ['/staff/funds', '/funds'], '/staff/incentives');
});

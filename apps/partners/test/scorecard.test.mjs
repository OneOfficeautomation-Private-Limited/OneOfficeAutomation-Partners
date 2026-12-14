// scorecard: numbers from the other modules, targets from the next level's rules or the plan, the plan written by the
// partner admin and agreed by staff, a change makes it a draft again, scoping, CSV, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test', technical: 'tech@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
});
after(async () => { await P.close(); });

test('numbers, targets from the next level, the joint plan', async () => {
  const pm = await P.signedIn('pm@x.test');
  await pm.post('/staff/levels', { cert_certified: '4', deals_certified: '5', value_certified: '100000' }, '/staff/levels');
  assert.deepEqual((await P.S.module('levels').rules(P.S)).find((x) => x.level === 'certified'), { level: 'certified', label: 'Certified', min_certified: 4, min_deals_won: 5, min_won_value: 100000 });
  // a certificate and a won deal
  await P.S.module('enablement').record(P.S, { companyId: one.id, email: 'tech@one.test', title: 'Basics', issuedOn: new Date().toISOString().slice(0, 10) });
  const id = await P.S.module('deals').open(P.S, { companyId: one.id, customer: 'Globex', value: 20000, protectedUntil: '2099-01-01', source: 'test' });
  await P.db.update('deals_deals', id, { status: 'won' });
  const c = await P.S.module('scorecard').card(P.S, await P.S.module('orgs').company(P.S, one.id));
  const row = (k) => c.rows.find((x) => x.key === k);
  assert.equal(c.aim, 'certified');
  assert.deepEqual([row('deals_won').value, row('deals_won').target], [1, 5]);
  assert.deepEqual([row('won_value').value, row('won_value').target], [20000, 100000]);
  assert.deepEqual([row('certified_people').value, row('certified_people').target], [1, 4]);
  const a = await P.signedIn('admin@one.test');
  assert.match((await a.text('/scorecard')).body, /20%/);
  // the partner admin writes the plan; sales cannot
  await a.post('/scorecard/plan', { goals: 'Grow banking', actions: 'Two webinars', target_deals: '8' }, '/scorecard');
  let plan = await P.db.get('SELECT * FROM scorecard_plans WHERE company_id = ?', [one.id]);
  assert.equal(plan.status, 'draft');
  assert.equal(Number(plan.target_deals), 8);
  assert.equal((await (await P.signedIn('sales@one.test')).post('/scorecard/plan', { goals: 'x' }, '/scorecard')).status, 404);
  assert.equal((await (await P.signedIn('tech@one.test')).go('/scorecard')).status, 403);
  const c2 = await P.S.module('scorecard').card(P.S, await P.S.module('orgs').company(P.S, one.id));
  assert.equal(c2.rows.find((x) => x.key === 'deals_won').target, 8);
  // staff agree; read-only staff cannot
  assert.equal((await (await P.signedIn('ro@x.test')).post(`/staff/scorecards/${one.id}/plan/agree`, {}, '/staff/scorecards')).status, 403);
  await pm.post(`/staff/scorecards/${one.id}/plan/agree`, {}, `/staff/scorecards/${one.id}`);
  plan = await P.db.get('SELECT * FROM scorecard_plans WHERE company_id = ?', [one.id]);
  assert.equal(plan.status, 'agreed');
  assert.ok(await P.auditHas('plan.agree', plan.id));
  // a change makes it a draft again
  await a.post('/scorecard/plan', { goals: 'Grow banking and insurance', target_deals: '8' }, '/scorecard');
  assert.equal((await P.db.get('SELECT status FROM scorecard_plans WHERE id = ?', [plan.id])).status, 'draft');
  // the other partner sees only its own; staff CSV has both
  assert.doesNotMatch((await (await P.signedIn('admin@two.test')).text('/scorecard')).body, /banking/);
  const csv = (await pm.text('/staff/scorecards?format=csv')).body;
  assert.match(csv, /One Ltd/);
  assert.match(csv, /Two Ltd/);
});

test('SCORECARD=off: its pages 404; levels still work', async () => {
  await checkSwitchedOff('SCORECARD', ['/staff/scorecards', '/scorecard'], '/staff/levels');
});

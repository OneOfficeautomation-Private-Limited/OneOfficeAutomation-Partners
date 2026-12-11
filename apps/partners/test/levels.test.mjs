// levels: rules, the yearly review from the interfaces, a change sets the level (level.changed), scoping, CSV, audit,
// switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';
import { now } from '@ooa-portals/portal-core/db.mjs';
import { today } from '../src/lib/web.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', technical: 'tech@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  // one valid certificate each (recorded by enablement; written straight in here)
  for (const [cid, email] of [[one.id, 'a@one.test'], [two.id, 'z@two.test']]) await P.db.insert('enablement_certificates', { company_id: cid, member_email: email, issued_on: today(), status: 'valid', created_at: now() });
});
after(async () => { await P.close(); });

test('levels: rules, the yearly review suggests, recording a change sets the level and sends level.changed', async () => {
  const s = await P.signedIn('pm@x.test');
  await s.post('/staff/levels', { cert_registered: '0', deals_registered: '0', value_registered: '0', cert_certified: '1', deals_certified: '0', value_certified: '0', cert_strategic: '5', deals_strategic: '10', value_strategic: '1000000' }, '/staff/levels');
  assert.ok(await P.auditHas('level_rule.update', 'certified'));
  const st = await P.S.module('levels').standing(P.S, one.id);
  assert.equal(st.suggested, 'certified');
  assert.equal((await P.S.module('levels').standing(P.S, two.id)).suggested, 'certified');
  const csv = await s.text('/staff/levels/review?format=csv');
  assert.match(csv.body, /One Ltd/);
  const seen = [];
  P.S.events.on('level.changed', (p) => { seen.push([p.company.id, p.from, p.to]); });
  await s.post(`/staff/levels/review/${one.id}`, { level: 'certified', year: String(new Date().getUTCFullYear()), note: 'Met the rules' }, '/staff/levels/review');
  assert.equal((await P.S.module('orgs').company(P.S, one.id)).level, 'certified');
  assert.deepEqual(seen, [[one.id, 'registered', 'certified']]);
  const rev = await P.db.get('SELECT * FROM levels_reviews WHERE company_id = ?', [one.id]);
  assert.equal(rev.suggested, 'certified');
  assert.ok(await P.auditHas('level.review', one.id));
  // the partner sees its level and history, not the staff pages
  const a = await P.signedIn('admin@one.test');
  const page = await a.text('/level');
  assert.match(page.body, /Level: Certified/);
  assert.match(page.body, /For Strategic/);
  assert.equal((await a.go('/staff/levels')).status, 403);
  const ro = await P.signedIn('ro@x.test');
  assert.equal((await ro.post(`/staff/levels/review/${two.id}`, { level: 'strategic' }, '/staff/levels')).status, 403);
});

test('LEVELS=off: its pages 404; learning still works', async () => {
  await checkSwitchedOff('LEVELS', ['/staff/levels', '/level'], '/staff/learning');
});

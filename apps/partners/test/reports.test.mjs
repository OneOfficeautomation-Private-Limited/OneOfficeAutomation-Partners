// reports: dashboards and CSV for staff and partner admins, only through the module interfaces; scoping; switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('cs@x.test', ['channel_sales']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  await P.db.update('orgs_companies', two.id, { regions: JSON.stringify(['emea']) });
});
after(async () => { await P.close(); });

test('reports: staff see every company; a partner admin sees its own; others may not', async () => {
  const d1 = await P.db.insert('deals_deals', { company_id: one.id, customer_name: 'Globex', customer_key: 'globex', status: 'won', value_amount: 1000, created_at: '2026-12-01 00:00:00', updated_at: '2026-12-01 00:00:00', clash: 0 });
  await P.db.insert('deals_deals', { company_id: one.id, customer_name: 'Initech', customer_key: 'initech', status: 'approved', stage: 'proposal', value_amount: 500, created_at: '2026-12-01 00:00:00', updated_at: '2026-12-01 00:00:00', clash: 0 });
  await P.db.insert('deals_deals', { company_id: two.id, customer_name: 'Hooli', customer_key: 'hooli', status: 'won', value_amount: 7777, created_at: '2026-12-01 00:00:00', updated_at: '2026-12-01 00:00:00', clash: 0 });
  const c = await P.signedIn('cs@x.test');
  const page = await c.text('/staff/reports');
  assert.equal(page.status, 200);
  assert.match(page.body, /Proposal/);
  const csv = await c.text('/staff/reports?format=csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const lines = csv.body.trim().split('\r\n');
  assert.match(lines[0], /Company,Code,Status/);
  assert.ok(lines.some((l) => l.startsWith('One Ltd,') && /,1,1000,/.test(l)), lines.join('\n'));
  const a = await P.signedIn('admin@one.test');
  const mine = await a.text('/reports?format=csv');
  assert.match(mine.body, /One Ltd/);
  assert.doesNotMatch(mine.body, /Two Ltd|7777/);
  assert.doesNotMatch((await a.text('/reports?list=deals&format=csv')).body, /Hooli/);
  assert.equal((await (await P.signedIn('sales@one.test')).go('/reports')).status, 403);
  assert.equal((await a.go('/staff/reports')).status, 403);
  assert.ok(d1);
});

test('REPORTS=off: its pages 404; news still works', async () => {
  await checkSwitchedOff('REPORTS', ['/staff/reports', '/reports'], '/staff/news');
});

// The main lists in the page kit (look A, enterprise batch 12 Dec 2026): filters live in the address, numbering goes on
// across pages, chips take a filter away, the grouped list counts, a partner sees only their own company, no inline
// style or script. Also: Who has access (the access module), menu icons, shared roles, the sign-in choices.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { now } from '@ooa-portals/portal-core/db.mjs';
import { startPortal, checkSwitchedOff } from './helpers.mjs';
import { allModules } from '../src/modules/index.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { sales: 'sales@two.test' } });
  for (let i = 1; i <= 30; i++) {
    const n = String(i).padStart(2, '0');
    await P.db.insert('deals_deals', {
      company_id: i <= 27 ? one.id : two.id, customer_name: `Cust ${n}`, customer_key: `cust ${n}`, status: i % 3 ? 'submitted' : 'approved', stage: 'qualify',
      clash: i === 5 ? 1 : 0, created_at: now(), updated_at: now(),
    });
  }
});
after(async () => { await P.close(); });

const numbers = (body) => [...body.matchAll(/<tr><td class="ok-num">(\d+)<\/td>/g)].map((m) => Number(m[1]));

test('staff deals: numbered, 25 a page, numbering goes on on page 2; filters in the address and as chips', async () => {
  const s = await P.signedIn('pm@x.test');
  const first = (await s.text('/staff/deals?sort=customer')).body;
  assert.match(first, /class="ok-page-kit"/);
  assert.deepEqual(numbers(first), Array.from({ length: 25 }, (_, i) => i + 1));
  const second = (await s.text('/staff/deals?sort=customer&page=2')).body;
  assert.deepEqual(numbers(second), [26, 27, 28, 29, 30]);
  assert.match(second, /Cust 30/);
  const f = (await s.text(`/staff/deals?status=approved&company=${two.id}`)).body;
  assert.deepEqual(numbers(f), [1]);
  assert.match(f, /Cust 30/);
  assert.match(f, new RegExp(`class="ok-chip">Status: Approved<a href="/staff/deals\\?company=${two.id}"`));
  assert.match(f, /class="ok-chip">Partner: Two Ltd<a href="\/staff\/deals\?status=approved"/);
  assert.match((await s.text('/staff/deals?flagged=1')).body, /Cust 05/);
  assert.deepEqual(numbers((await s.text('/staff/deals?flagged=1')).body), [1]);
  // the grouped list counts by status within the other filters
  assert.match((await s.text(`/staff/deals?company=${two.id}`)).body, /<span>Submitted<\/span><span class="ok-n">2<\/span>/);
  const csv = await (await s.go('/staff/deals.csv?status=approved')).text();
  assert.match(csv, /Cust 30/);
  assert.doesNotMatch(csv, /Cust 01/);
});

test('a partner sees only their own deals and customers, in the list, the counts and the CSV', async () => {
  const b = await P.signedIn('sales@two.test');
  const page = (await b.text('/deals')).body;
  assert.deepEqual(numbers(page), [1, 2, 3]);
  assert.doesNotMatch(page, /Cust 01/);
  assert.doesNotMatch(page, /One Ltd/);
  const csv = await (await b.go('/deals.csv')).text();
  assert.doesNotMatch(csv, /Cust 01/);
  await P.db.insert('customers_links', { company_id: one.id, name: 'Initech', name_key: 'initech', source: 'manual', created_at: now(), updated_at: now() });
  await P.db.insert('customers_links', { company_id: two.id, name: 'Hooli', name_key: 'hooli', source: 'manual', created_at: now(), updated_at: now() });
  const cust = (await b.text('/customers')).body;
  assert.match(cust, /Hooli/);
  assert.doesNotMatch(cust, /Initech/);
  const staff = await P.signedIn('pm@x.test');
  assert.match((await staff.text(`/staff/customers?company=${one.id}`)).body, /Initech/);
  assert.doesNotMatch((await staff.text(`/staff/customers?company=${one.id}`)).body, /Hooli/);
});

test('every converted list answers in the kit, with no inline style or script', async () => {
  const s = await P.signedIn('pm@x.test');
  const a = await P.signedIn('admin@one.test');
  for (const [b, path] of [[s, '/staff/companies'], [s, '/staff/applications'], [s, '/staff/deals'], [s, '/staff/customers'], [s, '/staff/people'], [a, '/deals'], [a, '/customers']]) {
    const r = await b.text(path);
    assert.equal(r.status, 200, path);
    assert.match(r.body, /class="ok-page-kit"/, path);
    assert.doesNotMatch(r.body, /\sstyle=/i, `${path}: inline style`);
    assert.doesNotMatch(r.body, /<script(?![^>]*\ssrc=)[^>]*>/i, `${path}: inline script`);
    assert.doesNotMatch(r.body, /\[object Object\]/, path);
  }
  const people = (await s.text('/staff/people?role=partner_admin')).body;
  assert.match(people, /admin@one\.test/);
  assert.doesNotMatch(people, /sales@two\.test/);
  assert.match(people, /<span class="ok-tag">Partner admin<\/span>/);
  assert.match((await s.text('/staff/companies?status=active&q=two')).body, /Two Ltd/);
});

test('who has access: the access module answers for admins, and ACCESS=off takes it away', async () => {
  await P.person('boss@x.test', ['admin']);
  const b = await P.signedIn('boss@x.test');
  const r = await b.text('/admin/access');
  assert.equal(r.status, 200);
  assert.match(r.body, /Who has access/);
  assert.match(r.body, /Portal admin/);
  assert.equal((await b.go('/admin/permissions')).status, 200);
  await checkSwitchedOff('ACCESS', ['/admin/access', '/admin/permissions'], '/staff/companies');
});

test('every menu entry has an icon; built-in roles name their shared role; Register shows when signed out', async () => {
  const { ICON } = await import('@ooa-portals/portal-frame/frame.mjs');
  const { sharedRoleOf } = await import('@ooa-portals/portal-frame/roles.mjs');
  const { STAFF_ROLES, staffRoles } = await import('../src/lib/people.mjs');
  // a person who holds every permission and is partner admin of an active company sees every entry
  const ctx = { user: { access: { grants: { get: () => new Set(['all']) } } }, partner: { role: 'partner_admin', company: { status: 'active' } } };
  for (const m of allModules.filter((x) => typeof x.menu === 'function' && !x.core)) {
    for (const it of m.menu(ctx) ?? []) assert.ok(ICON[it.icon], `${m.id}: ${it.label}`);
  }
  assert.ok(STAFF_ROLES.every((r) => sharedRoleOf(r).code === 'staff'));
  assert.equal(sharedRoleOf(staffRoles().find((r) => r.code === 'member')).code, 'member');
  assert.deepEqual(P.S.config.site.signIn, ['register', 'customer', 'employee']);
});

test('the partner\'s own team in the kit: filters, numbering, chips, and the admin keeps each row\'s forms', async () => {
  const big = await P.partnerCompany('Big Ltd', { people: { partner_admin: 'admin@big.test' } });
  for (let i = 1; i <= 27; i++) {
    const n = String(i).padStart(2, '0');
    await P.db.insert('team_members', { company_id: big.id, email: `p${n}@big.test`, name: `Person ${n}`, role: i % 2 ? 'sales' : 'technical', status: i > 25 ? 'invited' : 'active', created_at: now(), updated_at: now() });
  }
  await P.db.insert('team_members', { company_id: two.id, email: 'other@two.test', name: 'Other', role: 'sales', status: 'active', created_at: now(), updated_at: now() });
  const a = await P.signedIn('admin@big.test');
  const first = (await a.text('/team')).body;
  assert.match(first, /class="ok-page-kit"/);
  assert.deepEqual(numbers(first), Array.from({ length: 25 }, (_, i) => i + 1));
  assert.doesNotMatch(first, /other@two\.test/);
  assert.deepEqual(numbers((await a.text('/team?page=2')).body), [26, 27, 28]);
  // each row keeps its forms: change role, remove (and invite again when .com did not grant access)
  assert.match(first, /action="\/team\/\d+\/role"/);
  assert.match(first, /action="\/team\/\d+\/remove"/);
  assert.match(first, /<h2>Invite a person<\/h2>/);
  assert.doesNotMatch(first, /\sstyle=/i);
  assert.doesNotMatch(first, /<script(?![^>]*\ssrc=)[^>]*>/i);
  const f = (await a.text('/team?role=technical&status=invited')).body;
  assert.deepEqual(numbers(f), [1]);
  assert.match(f, /p26@big\.test/);
  assert.match(f, /class="ok-chip">Partner role: Technical<a href="\/team\?status=invited"/);
  assert.match(f, /class="ok-chip">Status: Invited<a href="\/team\?role=technical"/);
  assert.match((await a.text('/team?status=invited')).body, /<span>Sales<\/span><span class="ok-n">1<\/span>/);
  const csv = await (await a.go('/team.csv?role=technical')).text();
  assert.match(csv, /p02@big\.test/);
  assert.doesNotMatch(csv, /p01@big\.test|two\.test/);
  // a person who is not partner admin sees the list without the forms
  await P.db.run("UPDATE team_members SET user_id = ? WHERE email = 'p03@big.test'", [await P.person('p03@big.test')]);
  const plain = (await (await P.signedIn('p03@big.test')).text('/team')).body;
  assert.match(plain, /class="ok-page-kit"/);
  assert.doesNotMatch(plain, /action="\/team\/\d+\/(role|remove)"/);
});

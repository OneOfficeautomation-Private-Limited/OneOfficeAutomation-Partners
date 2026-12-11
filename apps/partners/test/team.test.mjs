// team: invite (with and without .com, and when the person has no .com account), linking at sign-in, remove/revoke,
// roles, staff roles, scoping, the people API, CSV, audit, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff, fakeService, KEY_COM, KEY_LICENSES } from './helpers.mjs';

let P; let com; let one; let two;
before(async () => {
  com = fakeService((url, body) => {
    if (url.endsWith('/grant')) return body.email.startsWith('noacct') ? [409, { error: 'no_account', detail: 'There is no oneofficeautomation.com account for this address.' }] : [200, { customer: 'cust-1', invited: false, changed: true }];
    if (url.endsWith('/revoke')) return [200, { removed: true }];
    return [404, {}];
  });
  P = await startPortal({ env: { SERVICE_KEY_COM: KEY_COM, SERVICE_KEY_LICENSES: KEY_LICENSES, COM_URL: 'https://com.test' }, fetch: com.fetch });
  await P.person('admin@x.test', ['admin']);
  await P.person('pm@x.test', ['partner_manager']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
});
after(async () => { await P.close(); });

test('a partner admin invites a colleague: .com grants access, the person is linked at their first page', async () => {
  const a = await P.signedIn('admin@one.test');
  const r = await a.post('/team/invite', { email: 'New.Person@one.test', name: 'New Person', role: 'technical' }, '/team');
  assert.equal(r.status, 303);
  const call = com.calls.find((c) => c.url === 'https://com.test/api/service/partners/grant' && c.body.email === 'new.person@one.test');
  assert.ok(call, 'grant called');
  assert.equal(call.auth, `Bearer ${KEY_COM}`);
  assert.deepEqual(call.body.org, { id: one.code, name: 'One Ltd' });
  assert.equal(call.body.role, 'member');
  const m = await P.db.get("SELECT * FROM team_members WHERE email = 'new.person@one.test'");
  assert.equal(m.status, 'invited');
  assert.ok(await P.auditHas('team.invite', m.id));
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE to_addr = 'new.person@one.test' AND template = 'team.invited'"));
  // the person signs in (single sign-on makes them; here: a person and their first page)
  await P.person('new.person@one.test');
  const n = await P.signedIn('new.person@one.test');
  const home = await n.text('/');
  assert.match(home.body, /One Ltd/);
  const linked = await P.db.get('SELECT * FROM team_members WHERE id = ?', [m.id]);
  assert.equal(linked.status, 'active');
  assert.ok(linked.user_id);
  assert.ok(await P.auditHas('team.linked', m.id));
});

test('person.created (first single sign-on) links the invitation too', async () => {
  await P.S.module('team').invite(P.S, { companyId: one.id, email: 'sso@one.test', name: 'Sso', role: 'sales' });
  const uid = await P.person('sso@one.test');
  await P.S.events.emit('person.created', { user: await P.db.get('SELECT * FROM users WHERE id = ?', [uid]) });
  assert.equal(Number((await P.db.get("SELECT user_id FROM team_members WHERE email = 'sso@one.test'")).user_id), uid);
});

test('no .com account: the invitation stays pending, the person gets the sign-up text, staff invite again', async () => {
  const s = await P.signedIn('pm@x.test');
  await s.post(`/staff/companies/${one.id}/team/invite`, { email: 'noacct@one.test', name: 'No Account', role: 'sales' }, `/staff/companies/${one.id}`);
  const m = await P.db.get("SELECT * FROM team_members WHERE email = 'noacct@one.test'");
  assert.equal(m.status, 'invited');
  const inv = await P.db.get('SELECT * FROM team_invites WHERE member_id = ? ORDER BY id DESC', [m.id]);
  assert.equal(inv.com_status, 'no_account');
  const mail = await P.db.get("SELECT * FROM mail_outbox WHERE to_addr = 'noacct@one.test' AND template = 'team.no_account'");
  assert.match(mail.body, /https:\/\/com\.test\/signup/);
  const page = await s.text(`/staff/companies/${one.id}`);
  assert.match(page.body, /Invite again/);
  const before = com.calls.length;
  assert.equal((await s.post(`/staff/team/${m.id}/again`, {}, `/staff/companies/${one.id}`)).status, 303);
  assert.equal(com.calls.length, before + 1);
});

test('without the .com key the invitation is recorded and says to grant access by hand', async () => {
  const p = await startPortal();
  try {
    const c = await p.partnerCompany('Solo Ltd', { people: { partner_admin: 'admin@solo.test' } });
    const a = await p.signedIn('admin@solo.test');
    await a.post('/team/invite', { email: 'x@solo.test', name: 'X', role: 'sales' }, '/team');
    assert.match(await a.flash('/team'), /Not connected to oneofficeautomation.com/);
    assert.equal((await p.db.get("SELECT com_status FROM team_invites WHERE email = 'x@solo.test'")).com_status, 'not_connected');
    assert.ok(c.id);
  } finally { await p.close(); }
});

test('removing a person revokes access on .com; the last partner admin stays', async () => {
  const a = await P.signedIn('admin@one.test');
  const sales = await P.db.get("SELECT * FROM team_members WHERE email = 'sales@one.test'");
  await a.post(`/team/${sales.id}/remove`, {}, '/team');
  assert.equal((await P.db.get('SELECT status FROM team_members WHERE id = ?', [sales.id])).status, 'removed');
  assert.ok(com.calls.some((c) => c.url.endsWith('/revoke') && c.body.email === 'sales@one.test'));
  assert.ok(await P.auditHas('team.remove', sales.id));
  const me = await P.db.get("SELECT * FROM team_members WHERE email = 'admin@one.test'");
  await a.post(`/team/${me.id}/remove`, {}, '/team');
  assert.equal((await P.db.get('SELECT status FROM team_members WHERE id = ?', [me.id])).status, 'active');
  // the removed person no longer reaches partner pages
  const s = await P.signedIn('sales@one.test');
  assert.match((await s.text('/team')).body, /No partner company yet/);
});

test('partners see and change only their own team', async () => {
  const a = await P.signedIn('admin@one.test');
  const theirs = await P.db.get("SELECT * FROM team_members WHERE email = 'admin@two.test'");
  assert.equal((await a.post(`/team/${theirs.id}/remove`, {}, '/team')).status, 404);
  assert.equal((await a.post(`/team/${theirs.id}/role`, { role: 'sales' }, '/team')).status, 404);
  const list = await a.text('/team');
  assert.doesNotMatch(list.body, /admin@two\.test/);
  const csv = await a.text('/team?format=csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.body, /admin@one\.test/);
  assert.doesNotMatch(csv.body, /two\.test/);
  // a non-admin partner person cannot invite
  await P.S.module('team').invite(P.S, { companyId: two.id, email: 'tech@two.test', name: 'Tech', role: 'technical' });
  await P.person('tech@two.test');
  const t = await P.signedIn('tech@two.test');
  assert.equal((await t.post('/team/invite', { email: 'z@two.test', name: 'Z', role: 'sales' }, '/team')).status, 403);
  // one person, one company
  await a.post('/team/invite', { email: 'tech@two.test', name: 'Tech', role: 'sales' }, '/team');
  assert.match(await a.flash('/team'), /another partner company/);
});

test('staff roles: an admin gives a staff role; the person then sees staff pages', async () => {
  const uid = await P.person('newstaff@x.test');
  const b = await P.signedIn('newstaff@x.test');
  assert.equal((await b.go('/staff/people')).status, 403);
  const a = await P.signedIn('admin@x.test');
  await a.post(`/staff/staff-roles/${uid}`, { roles: ['channel_sales'] }, '/staff/staff-roles');
  assert.ok(await P.auditHas('team.staff_roles', uid));
  const b2 = await P.signedIn('newstaff@x.test');
  const people = await b2.text('/staff/people?format=csv');
  assert.equal(people.status, 200);
  assert.match(people.body, /admin@one\.test/);
  assert.equal((await b2.go('/staff/staff-roles')).status, 403);
});

test('GET /api/service/people answers which company a person belongs to (key licenses)', async () => {
  assert.equal((await P.api('/api/service/people?email=admin@one.test')).status, 401);
  assert.equal((await P.api('/api/service/people?email=admin@one.test', { key: KEY_COM })).status, 401);
  const r = await P.api('/api/service/people?email=admin@one.test', { key: KEY_LICENSES });
  assert.deepEqual(r.json, { partner: { code: one.code, name: 'One Ltd' }, roles: ['partner_admin'] });
  assert.deepEqual((await P.api('/api/service/people?email=someone@else.test', { key: KEY_LICENSES })).json, { partner: null, roles: [] });
});

test('TEAM=off: team pages 404, company pages still work; partner pages need team', async () => {
  await checkSwitchedOff('TEAM', ['/staff/people', '/team', '/api/service/people?email=a@b.test'], '/staff/companies');
});

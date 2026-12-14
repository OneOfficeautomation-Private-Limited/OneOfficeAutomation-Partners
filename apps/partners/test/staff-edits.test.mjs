// The edits the other test files do not reach: courses switched off and certificates revoked, webhooks paused and
// failed deliveries sent again, the level history (page and CSV), library files edited and old versions downloaded,
// the partner's deals CSV, company codes and addresses, and team members invited again, re-invited after removal,
// moved between roles and removed by staff (never the last partner admin).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, fakeService, KEY_COM } from './helpers.mjs';
import { today } from '../src/lib/web.mjs';

let P; let com; let one; let two;
before(async () => {
  com = fakeService((url) => {
    if (url.endsWith('/grant')) return [200, { customer: 'cust-1', invited: false, changed: true }];
    if (url.endsWith('/revoke')) return [200, { removed: true }];
    return [404, {}];
  });
  P = await startPortal({ env: { SERVICE_KEY_COM: KEY_COM, COM_URL: 'https://com.test' }, fetch: com.fetch });
  await P.person('admin@x.test', ['admin']);
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
});
after(async () => { await P.close(); });

test('learning: a course is switched off and on; a certificate is revoked and no longer counts', async () => {
  const s = await P.signedIn('pm@x.test');
  await s.post('/staff/learning/courses', { title: 'SE basics', url: 'https://docs.example/se', certifies: 'on' }, '/staff/learning');
  const c = await P.db.get("SELECT * FROM enablement_courses WHERE title = 'SE basics'");
  assert.equal((await s.post(`/staff/learning/courses/${c.id}`, {}, '/staff/learning')).status, 303);
  assert.equal(Number((await P.db.get('SELECT active FROM enablement_courses WHERE id = ?', [c.id])).active), 0);
  assert.equal((await P.auditHas('course.update', c.id)).detail.active.after, 0);
  await s.post(`/staff/learning/courses/${c.id}`, { active: '1' }, '/staff/learning');
  assert.equal(Number((await P.db.get('SELECT active FROM enablement_courses WHERE id = ?', [c.id])).active), 1);
  assert.equal((await s.post('/staff/learning/courses/999999', { active: '1' }, '/staff/learning')).status, 404);

  await s.post('/staff/learning/certificates', { company_id: String(one.id), course_id: String(c.id), member_email: 'sales@one.test', issued_on: today() }, '/staff/learning');
  const cert = await P.db.get("SELECT * FROM enablement_certificates WHERE member_email = 'sales@one.test'");
  assert.equal((await P.S.module('enablement').counts(P.S, one.id)).certificates, 1);
  await s.post(`/staff/learning/certificates/${cert.id}/revoke`, {}, '/staff/learning');
  assert.equal((await P.db.get('SELECT status FROM enablement_certificates WHERE id = ?', [cert.id])).status, 'revoked');
  assert.ok(await P.auditHas('certificate.revoke', cert.id));
  assert.equal((await P.S.module('enablement').counts(P.S, one.id)).certificates, 0);
  assert.equal((await s.post('/staff/learning/certificates/999999/revoke', {}, '/staff/learning')).status, 404);
  const ro = await P.signedIn('ro@x.test');
  assert.equal((await ro.post(`/staff/learning/certificates/${cert.id}/revoke`, {}, '/staff/learning')).status, 403);
});

test('webhooks: paused and resumed; only a failed delivery can be sent again', async () => {
  const a = await P.signedIn('admin@x.test');
  await a.post('/admin/integrations/hooks', { name: 'ERP', url: 'https://erp.example/hook', events: ['level.changed'] }, '/admin/integrations');
  const h = await P.db.get("SELECT * FROM integrations_hooks WHERE name = 'ERP'");
  await a.post(`/admin/integrations/hooks/${h.id}`, {}, '/admin/integrations');
  assert.equal(Number((await P.db.get('SELECT active FROM integrations_hooks WHERE id = ?', [h.id])).active), 0);
  assert.ok(await P.auditHas('webhook.update', h.id));
  await a.post(`/admin/integrations/hooks/${h.id}`, { active: '1' }, '/admin/integrations');
  assert.equal(Number((await P.db.get('SELECT active FROM integrations_hooks WHERE id = ?', [h.id])).active), 1);
  assert.equal((await a.post('/admin/integrations/hooks/999999', { active: '1' }, '/admin/integrations')).status, 404);

  await P.S.module('orgs').setLevel(P.S, two.id, 'certified');
  const d = await P.db.get('SELECT * FROM integrations_deliveries WHERE hook_id = ? ORDER BY id DESC', [h.id]);
  assert.ok(d, 'a delivery was queued');
  assert.equal((await a.post(`/admin/integrations/deliveries/${d.id}/retry`, {}, '/admin/integrations')).status, 404, 'not failed: nothing to retry');
  await P.db.run("UPDATE integrations_deliveries SET status = 'failed', attempts = 5 WHERE id = ?", [d.id]);
  await a.post(`/admin/integrations/deliveries/${d.id}/retry`, {}, '/admin/integrations');
  const again = await P.db.get('SELECT * FROM integrations_deliveries WHERE id = ?', [d.id]);
  assert.equal(again.status, 'queued');
  assert.equal(Number(again.attempts), 0);
  assert.ok(await P.auditHas('webhook.retry', d.id));
  assert.match(await a.flash('/admin/integrations'), /sent again within a minute/);
});

test('levels: the history of reviews as a page and as CSV', async () => {
  const s = await P.signedIn('pm@x.test');
  const year = String(new Date().getUTCFullYear());
  await s.post(`/staff/levels/review/${one.id}`, { level: 'strategic', year, note: 'ISL history note' }, '/staff/levels/review');
  const page = await s.text('/staff/levels/history');
  assert.equal(page.status, 200);
  assert.match(page.body, /Level reviews/);
  assert.match(page.body, /One Ltd/);
  assert.match(page.body, /ISL history note/);
  const csv = await s.text('/staff/levels/history.csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const lines = csv.body.replace(/^﻿/, '').trim().split(/\r?\n/);
  assert.match(lines[0], /^Company,Year,From,To,Suggested,Numbers,Note,When/);
  assert.ok(lines.some((l) => l.startsWith(`One Ltd,${year},`) && l.includes('strategic') && l.includes('ISL history note')));
  const a = await P.signedIn('admin@one.test');
  assert.equal((await a.go('/staff/levels/history')).status, 403);
});

test('library: who sees a file is edited; an old version stays downloadable for staff', async () => {
  const s = await P.signedIn('pm@x.test');
  const r = await s.upload('/staff/library', { title: 'Datasheet', category: 'datasheet' }, 'version one', 'sheet.pdf', '/staff/library');
  const id = Number(r.headers.get('location').split('/').pop());
  await s.upload(`/staff/library/${id}/versions`, { note: 'Fixed typo' }, 'version two', 'sheet.pdf', `/staff/library/${id}`);
  assert.match(await s.flash(`/staff/library/${id}`), /Version 2 added/);
  const bad = await s.upload(`/staff/library/${id}/versions`, {}, 'MZ', 'tool.exe', `/staff/library/${id}`);
  assert.equal(bad.status, 303);
  assert.match(await s.flash(`/staff/library/${id}`), /not accepted/);
  assert.equal((await s.upload('/staff/library/999999/versions', {}, 'x', 'x.pdf', '/staff/library')).status, 404);

  const v1 = await s.go(`/staff/library/${id}/v/1`);
  assert.equal(v1.status, 200);
  assert.equal(await v1.text(), 'version one');
  assert.equal(await (await s.go(`/staff/library/${id}/v/2`)).text(), 'version two');
  assert.equal((await s.go(`/staff/library/${id}/v/9`)).status, 404);
  assert.equal((await s.go('/staff/library/999999/v/1')).status, 404);
  assert.ok(await P.auditHas('library.download', id));

  // only strategic partners now, and renamed; an empty title keeps the old one; unknown levels are dropped
  await s.post(`/staff/library/${id}/edit`, { title: 'Datasheet 2027', levels: ['strategic', 'galactic'], active: 'on' }, `/staff/library/${id}`);
  let f = await P.db.get('SELECT * FROM library_files WHERE id = ?', [id]);
  assert.equal(f.title, 'Datasheet 2027');
  assert.deepEqual(JSON.parse(f.levels), ['strategic']);
  assert.ok(await P.auditHas('library.update', id));
  const partner = await P.signedIn('admin@two.test');
  assert.doesNotMatch((await partner.text('/library')).body, /Datasheet 2027/, 'Two Ltd is certified, not strategic');
  await s.post(`/staff/library/${id}/edit`, { title: '' }, `/staff/library/${id}`);
  f = await P.db.get('SELECT * FROM library_files WHERE id = ?', [id]);
  assert.equal(f.title, 'Datasheet 2027');
  assert.equal(Number(f.active), 0, 'unticked: not in use');
  assert.equal((await s.post('/staff/library/999999/edit', { title: 'x' }, '/staff/library')).status, 404);
  assert.equal((await partner.go(`/staff/library/${id}/v/1`)).status, 403);
});

test('reports: a partner admin downloads its deals as CSV', async () => {
  await P.db.insert('deals_deals', { company_id: one.id, customer_name: 'Initech (report)', customer_key: 'initech report', stage: 'proposal', status: 'approved', value_amount: 1200, currency: 'INR', created_at: '2026-12-01 00:00:00', updated_at: '2026-12-01 00:00:00', clash: 0 });
  const a = await P.signedIn('admin@one.test');
  const page = await a.text('/reports');
  assert.equal(page.status, 200);
  assert.match(page.body, /One Ltd: report/);
  assert.match(page.body, /Pipeline by stage/);
  assert.match(page.body, /href="\/reports\?list=deals&amp;format=csv"/);
  const csv = await a.text('/reports?list=deals&format=csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const head = csv.body.replace(/^﻿/, '').split(/\r?\n/)[0];
  assert.equal(head, 'Customer,Stage,Status,Value,Currency,Registered,Protected until');
  assert.match(csv.body, /Initech \(report\),proposal,approved,1200,INR,/);
  const other = await P.signedIn('admin@two.test');
  assert.doesNotMatch((await other.text('/reports?list=deals&format=csv')).body, /Initech/, 'only its own deals');
});

test('companies: a new code is checked; addresses are added and removed by staff and by the partner', async () => {
  const s = await P.signedIn('admin@x.test');
  const c = await P.S.module('orgs').company(P.S, one.id);
  const base = { name: 'One Ltd', type: 'reseller', level: c.level, website: '', about: '' };
  await s.post(`/staff/companies/${one.id}`, { ...base, code: 'Bad Code!' }, `/staff/companies/${one.id}`);
  assert.match(await s.flash(`/staff/companies/${one.id}`), /small letters, digits and -/);
  await s.post(`/staff/companies/${one.id}`, { ...base, code: two.code }, `/staff/companies/${one.id}`);
  assert.match(await s.flash(`/staff/companies/${one.id}`), /Another company has this code/);
  await s.post(`/staff/companies/${one.id}`, { ...base, code: 'one-renamed' }, `/staff/companies/${one.id}`);
  assert.equal((await P.S.module('orgs').company(P.S, one.id)).code, 'one-renamed');
  one.code = 'one-renamed';

  await s.post(`/staff/companies/${one.id}/addresses`, { kind: 'billing', line1: '2 Park Street', city: 'Kolkata', country: 'IN' }, `/staff/companies/${one.id}`);
  const addr = await P.db.get("SELECT * FROM orgs_addresses WHERE company_id = ? AND line1 = '2 Park Street'", [one.id]);
  assert.equal((await s.post(`/staff/companies/${two.id}/addresses/${addr.id}/delete`, {}, `/staff/companies/${two.id}`)).status, 404, 'not this company\'s address');
  await s.post(`/staff/companies/${one.id}/addresses/${addr.id}/delete`, {}, `/staff/companies/${one.id}`);
  assert.equal(await P.db.get('SELECT id FROM orgs_addresses WHERE id = ?', [addr.id]), undefined);
  assert.ok(await P.auditHas('company.address_remove', one.id));
  assert.equal((await s.go('/staff/companies/999999/logo')).status, 404);
  assert.equal((await s.go(`/staff/companies/${one.id}/logo`)).status, 404, 'no logo yet');

  const a = await P.signedIn('admin@one.test');
  await a.post('/company/addresses', { kind: 'office', line1: '' }, '/company');
  assert.match(await a.flash('/company'), /Give the street/);
  await a.post('/company/addresses', { kind: 'office', line1: '3 Hill Road', city: 'Pune', country: 'IN' }, '/company');
  const mine = await P.db.get("SELECT * FROM orgs_addresses WHERE company_id = ? AND line1 = '3 Hill Road'", [one.id]);
  assert.ok(mine);
  const b = await P.signedIn('admin@two.test');
  assert.equal((await b.post(`/company/addresses/${mine.id}/delete`, {}, '/company')).status, 404, 'another partner cannot remove it');
  await a.post(`/company/addresses/${mine.id}/delete`, {}, '/company');
  assert.equal(await P.db.get('SELECT id FROM orgs_addresses WHERE id = ?', [mine.id]), undefined);
});

test('team: invited again, re-invited after removal, roles changed by staff and partner, the last admin kept', async () => {
  const s = await P.signedIn('pm@x.test');
  const a = await P.signedIn('admin@one.test');
  const sales = await P.db.get("SELECT * FROM team_members WHERE email = 'sales@one.test'");
  // an open member invited again with a new role and name: updated, not duplicated
  await a.post('/team/invite', { email: 'sales@one.test', name: 'Sally Sales', role: 'technical' }, '/team');
  let m = await P.db.get('SELECT * FROM team_members WHERE id = ?', [sales.id]);
  assert.equal(m.role, 'technical');
  assert.equal(m.name, 'Sally Sales');
  assert.ok(await P.auditHas('team.update', sales.id));
  assert.equal(Number((await P.db.get("SELECT COUNT(*) AS n FROM team_members WHERE email = 'sales@one.test'")).n), 1);

  // the partner admin: invite again, change role
  assert.equal((await a.post(`/team/${sales.id}/again`, {}, '/team')).status, 303);
  assert.match(await a.flash('/team'), /Invitation recorded/);
  await a.post(`/team/${sales.id}/role`, { role: 'finance' }, '/team');
  assert.equal((await P.db.get('SELECT role FROM team_members WHERE id = ?', [sales.id])).role, 'finance');
  assert.ok(await P.auditHas('team.role', sales.id));
  await a.post(`/team/${sales.id}/role`, { role: 'emperor' }, '/team');
  assert.match(await a.flash('/team'), /No such person or role/);
  const admin = await P.db.get("SELECT * FROM team_members WHERE email = 'admin@one.test'");
  await a.post(`/team/${admin.id}/role`, { role: 'sales' }, '/team');
  assert.match(await a.flash('/team'), /at least one partner admin/);
  assert.equal((await a.post('/team/999999/again', {}, '/team')).status, 404);

  // staff: change role, invite again, remove, then invite the removed person back
  await s.post(`/staff/team/${sales.id}/role`, { role: 'sales' }, `/staff/companies/${one.id}`);
  assert.equal((await P.db.get('SELECT role FROM team_members WHERE id = ?', [sales.id])).role, 'sales');
  await s.post(`/staff/team/${admin.id}/role`, { role: 'sales' }, `/staff/companies/${one.id}`);
  assert.match(await s.flash(`/staff/companies/${one.id}`), /at least one partner admin/);
  assert.equal((await s.post(`/staff/team/${sales.id}/again`, {}, `/staff/companies/${one.id}`)).status, 303);
  await s.post(`/staff/team/${sales.id}/remove`, {}, `/staff/companies/${one.id}`);
  assert.match(await s.flash(`/staff/companies/${one.id}`), /^Removed\./);
  assert.ok(com.calls.some((c) => c.url.endsWith('/revoke') && c.body.email === 'sales@one.test'));
  assert.equal((await s.post(`/staff/team/${sales.id}/remove`, {}, `/staff/companies/${one.id}`)).status, 303);
  assert.match(await s.flash(`/staff/companies/${one.id}`), /No such person/);
  assert.equal((await s.post(`/staff/team/${sales.id}/again`, {}, `/staff/companies/${one.id}`)).status, 404, 'removed: nothing to send again');
  assert.equal((await s.post(`/staff/team/${sales.id}/role`, { role: 'technical' }, `/staff/companies/${one.id}`)).status, 303);
  assert.match(await s.flash(`/staff/companies/${one.id}`), /No such person or role/);
  for (const p of ['remove', 'again', 'role']) assert.equal((await s.post(`/staff/team/999999/${p}`, { role: 'sales' }, `/staff/companies/${one.id}`)).status, 404);

  await a.post('/team/invite', { email: 'sales@one.test', name: '', role: 'sales' }, '/team');
  m = await P.db.get('SELECT * FROM team_members WHERE id = ?', [sales.id]);
  assert.equal(m.status, 'active', 'they have an account: active again at once');
  assert.equal(m.removed_at, null);
  assert.equal(m.name, 'Sally Sales', 'an empty name keeps the old one');
  // someone in another company cannot be invited until removed there
  await a.post('/team/invite', { email: 'admin@two.test', name: 'X', role: 'sales' }, '/team');
  assert.match(await a.flash('/team'), /belongs to another partner company/);
});

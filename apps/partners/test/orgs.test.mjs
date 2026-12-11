// orgs: companies, the status flow, the directory and its logo, partner scoping, CSV, audit, the import, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff, KEY_COM } from './helpers.mjs';
import { idsChecksum } from '../src/lib/importer.mjs';

let P;
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
before(async () => {
  P = await startPortal({ env: { SERVICE_KEY_COM: KEY_COM } });
  await P.person('admin@x.test', ['admin']);
  await P.person('ro@x.test', ['readonly']);
  await P.person('nobody@x.test');
});
after(async () => { await P.close(); });

test('staff add a company, move it along the status flow; wrong steps are refused; changes are audited', async () => {
  const b = await P.signedIn('admin@x.test');
  let r = await b.post('/staff/companies/new', { name: 'Acme Automation', type: 'reseller', level: 'registered', countries: 'IN', regions: ['apac'], website: 'https://acme.example', about: 'We automate.', listed: 'on' }, '/staff/companies/new');
  assert.equal(r.status, 303);
  const id = Number(r.headers.get('location').split('/').pop());
  const c = await P.S.module('orgs').company(P.S, id);
  assert.equal(c.code, 'acme-automation');
  assert.equal(c.status, 'applied');
  assert.deepEqual(c.countries, ['IN']);
  assert.ok(await P.auditHas('company.create', id));

  const seen = [];
  P.S.events.on('company.activated', (p) => { seen.push(p.company.id); });
  r = await b.post(`/staff/companies/${id}/status`, { status: 'suspended' }, `/staff/companies/${id}`);
  assert.match(await b.flash(`/staff/companies/${id}`), /cannot become suspended/);
  await b.post(`/staff/companies/${id}/status`, { status: 'onboarding' }, `/staff/companies/${id}`);
  await b.post(`/staff/companies/${id}/status`, { status: 'active', note: 'ok' }, `/staff/companies/${id}`);
  assert.equal((await P.S.module('orgs').company(P.S, id)).status, 'active');
  assert.deepEqual(seen, [id]);
  const a = await P.auditHas('company.status', id);
  assert.deepEqual(a.detail.status, { before: 'onboarding', after: 'active' });

  await b.post(`/staff/companies/${id}`, { name: 'Acme Automation', type: 'other', type_other: 'Consultancy', level: 'certified', website: 'https://acme.example', about: 'We automate.', listed: 'on' }, `/staff/companies/${id}`);
  const after2 = await P.S.module('orgs').company(P.S, id);
  assert.equal(after2.type, 'other');
  assert.equal(after2.type_other, 'Consultancy');
  assert.equal(after2.level, 'certified');
  assert.ok(await P.auditHas('company.level', id));

  r = await b.post(`/staff/companies/${id}/addresses`, { kind: 'registered', line1: '1 Main Road', city: 'Pune', country: 'IN' }, `/staff/companies/${id}`);
  assert.equal(r.status, 303);
  assert.ok(await P.auditHas('company.address_add', id));

  const csv = await b.text('/staff/companies?format=csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.body, /Acme Automation/);
});

test('the public directory lists active, listed companies and serves their logo', async () => {
  const b = await P.signedIn('admin@x.test');
  const id = await P.S.module('orgs').createCompany(P.S, { name: 'Listed Co', status: 'active', countries: ['AE'], type: 'reseller', website: 'https://listed.example' });
  await P.S.module('orgs').createCompany(P.S, { name: 'Hidden Co', status: 'active', listed: false });
  await P.S.module('orgs').createCompany(P.S, { name: 'Applied Co', status: 'applied' });
  const r = await b.upload(`/staff/companies/${id}/logo`, {}, PNG, 'logo.png', `/staff/companies/${id}`, 'logo');
  assert.equal(r.status, 303);
  const d = await P.api('/api/directory');
  assert.equal(d.status, 200);
  const names = d.json.partners.map((x) => x.name);
  assert.ok(names.includes('Listed Co'));
  assert.ok(!names.includes('Hidden Co') && !names.includes('Applied Co'));
  const listed = d.json.partners.find((x) => x.name === 'Listed Co');
  assert.deepEqual(listed.countries, ['AE']);
  assert.equal(listed.type, 'reseller');
  assert.match(listed.logo, /\/api\/directory\/listed-co\/logo$/);
  const logo = await globalThis.fetch(`${P.base}/api/directory/listed-co/logo`);
  assert.equal(logo.status, 200);
  assert.equal(Buffer.from(await logo.arrayBuffer()).length, PNG.length);
  assert.equal((await P.api('/api/directory/hidden-co/logo')).status, 404);
  // a logo of a type that is not allowed
  const bad = await b.upload(`/staff/companies/${id}/logo`, {}, 'x', 'logo.svg', `/staff/companies/${id}`, 'logo');
  assert.equal(bad.status, 303);
});

test('a partner edits only its own profile, not its status or level; others are refused', async () => {
  const one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test' } });
  await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  const a = await P.signedIn('admin@one.test');
  const page = await a.text('/company');
  assert.equal(page.status, 200);
  assert.match(page.body, /One Ltd/);
  assert.doesNotMatch(page.body, /Two Ltd/);
  await a.post('/company', { name: 'One Limited', about: 'Hello', level: 'strategic', listed: '', code: 'hacked' }, '/company');
  const c = await P.S.module('orgs').company(P.S, one.id);
  assert.equal(c.name, 'One Limited');
  assert.equal(c.level, 'registered');
  assert.equal(c.code, one.code);
  assert.ok(await P.auditHas('company.update', one.id));
  // sales may look, not change
  const s = await P.signedIn('sales@one.test');
  assert.equal((await s.go('/company')).status, 200);
  assert.equal((await s.post('/company', { name: 'X' }, '/company')).status, 403);
  // staff pages are closed to partners
  assert.equal((await a.go('/staff/companies')).status, 403);
  // read-only staff see, do not change
  const ro = await P.signedIn('ro@x.test');
  assert.equal((await ro.go('/staff/companies')).status, 200);
  assert.equal((await ro.post(`/staff/companies/${one.id}/status`, { status: 'suspended' }, '/staff/companies')).status, 403);
});

test('someone in no company and not on the partner team sees the "no partner company yet" page', async () => {
  const b = await P.signedIn('nobody@x.test');
  const home = await b.text('/');
  assert.match(home.body, /No partner company yet/);
  const r = await b.text('/company');
  assert.equal(r.status, 403);
  assert.match(r.body, /No partner company yet/);
});

test('the import from .com: companies, people, deals, applications; twice makes no duplicates', async () => {
  const data = {
    partner_orgs: [{ id: 'org-1', lead_id: 'lead-1', company: 'Imported Co', country: 'India', type: 'Reseller', level: 'Certified', status: 'active', checklist: '{"agreement":true}', website: 'https://imp.example', about: null, listed: 1, created_at: '2026-10-01T10:00:00Z' },
      { id: 'org-2', lead_id: null, company: 'Old Co', country: 'Atlantis', type: 'Consulting', level: 'Registered', status: 'inactive', checklist: '{}', listed: 0, created_at: '2026-09-01T10:00:00Z' }],
    partner_users: [{ id: 'pu-1', org_id: 'org-1', email: 'Owner@Imp.example', name: 'Owner', role: 'owner', password_hash: 'secret-not-copied', active: 1 },
      { id: 'pu-2', org_id: 'org-1', email: 'member@imp.example', name: 'Member', role: 'member', active: 1 }],
    deals: [{ id: 'deal-1', org_id: 'org-1', created_by: 'Owner', customer: 'Globex', contact: 'Hank', email: 'hank@globex.example', country: 'Germany', value: '25,000', notes: '', status: 'approved', reason: null, protected_until: '2027-01-31', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' }],
    leads: [{ id: 'lead-1', kind: 'partner', status: 'new', payload: JSON.stringify({ pn: 'Owner', pc: 'Imported Co', pe: 'owner@imp.example', pk: 'India', pt: 'Reseller', pm: 'Hi' }), created_at: '2026-09-20T00:00:00Z', stage: 'approved' },
      { id: 'lead-2', kind: 'partner', status: 'new', payload: { pn: 'New', pc: 'New Co', pe: 'new@new.example', pk: 'Qatar', pt: 'Not sure yet' }, created_at: '2026-12-01T00:00:00Z', stage: 'submitted' }],
  };
  assert.equal((await P.api('/api/service/import', { method: 'POST', body: data })).status, 401);
  const one = await P.api('/api/service/import', { method: 'POST', body: data, key: KEY_COM });
  assert.equal(one.status, 200, one.text);
  assert.deepEqual(one.json.counts, { orgs: 2, people: 2, deals: 1, applications: 2 });
  assert.equal(one.json.checksum, idsChecksum(['org-1', 'org-2', 'pu-1', 'pu-2', 'deal-1', 'lead-1', 'lead-2']));
  const two = await P.api('/api/service/import', { method: 'POST', body: data, key: KEY_COM });
  assert.deepEqual(two.json, one.json);
  const orgs = P.S.module('orgs');
  const imp = await orgs.companyByComId(P.S, 'org-1');
  assert.equal(imp.status, 'active');
  assert.equal(imp.level, 'certified');
  assert.deepEqual(imp.countries, ['IN']);
  const old = await orgs.companyByComId(P.S, 'org-2');
  assert.equal(old.status, 'suspended');
  assert.equal(old.type, 'other');
  assert.equal(old.type_other, 'Consulting');
  assert.equal(Number((await P.db.get("SELECT COUNT(*) AS n FROM team_members WHERE com_id IN ('pu-1', 'pu-2')")).n), 2);
  assert.equal((await P.db.get("SELECT role FROM team_members WHERE com_id = 'pu-1'")).role, 'partner_admin');
  assert.equal((await P.db.get("SELECT email FROM team_members WHERE com_id = 'pu-1'")).email, 'owner@imp.example');
  const deal = await P.db.get("SELECT * FROM deals_deals WHERE com_id = 'deal-1'");
  assert.equal(Number(deal.value_amount), 25000);
  assert.equal(deal.customer_country, 'DE');
  assert.equal(deal.customer_domain, 'globex.example');
  const app = await P.db.get("SELECT * FROM onboarding_applications WHERE ref = 'lead-1'");
  assert.equal(app.status, 'approved');
  assert.equal(Number(app.company_id), imp.id);
  assert.equal((await P.api('/api/service/import', { method: 'POST', body: { partner_orgs: 'x' }, key: KEY_COM })).status, 422);
});

test('ORGS=off: its pages and the directory answer 404; the front page still works', async () => {
  await checkSwitchedOff('ORGS', ['/staff/companies', '/company', '/api/directory'], '/admin');
});

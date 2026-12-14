// finder: public without sign-in, only opted-in active listed partners at a listed level and not hidden, filters, the
// JSON for .com, no e-mail addresses, leads match on its skills, scoping, CSV, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';

let P; let one; let two; let three;
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  three = await P.partnerCompany('Three Ltd', { people: { partner_admin: 'admin@three.test' } });
  for (const c of [one, two]) await P.S.module('orgs').setLevel(P.S, c.id, 'certified', null, 'test');
});
after(async () => { await P.close(); });

test('opt in, public pages, filters, hide', async () => {
  const a = await P.signedIn('admin@one.test');
  assert.match((await a.text('/finder')).body, /not chosen to be listed/);
  await a.post('/finder', { opted_in: 'on', headline: 'Banking automation experts', products: ['platform', 'training', 'nonsense'], industries: 'banking', contact_url: 'https://one.example/contact' }, '/finder');
  const prof = await P.S.module('finder').profile(P.S, one.id);
  assert.deepEqual(prof.products, ['platform', 'training']);
  assert.ok(await P.auditHas('finder.update'));
  await (await P.signedIn('admin@two.test')).post('/finder', { opted_in: 'on', headline: 'Factories', industries: 'manufacturing', products: 'support' }, '/finder');
  // registered level: opted in but not listed
  const t = await P.signedIn('admin@three.test');
  await t.post('/finder', { opted_in: 'on', headline: 'Third' }, '/finder');
  assert.match((await t.text('/finder')).body, /level is not yet one/);
  // public, signed out
  const anon = P.browser();
  const page = await anon.text('/find');
  assert.equal(page.status, 200);
  assert.match(page.body, /One Ltd/);
  assert.match(page.body, /Two Ltd/);
  assert.doesNotMatch(page.body, /Three Ltd/);
  assert.doesNotMatch(page.body, /@one\.test/);
  assert.doesNotMatch((await anon.text('/find?industry=banking')).body, /Two Ltd/);
  assert.match((await anon.text('/find?skill=support')).body, /Two Ltd/);
  const one1 = await anon.text(`/find/${one.code}`);
  assert.match(one1.body, /one\.example\/contact/);
  assert.equal((await anon.go(`/find/${three.code}`)).status, 404);
  const api = await P.api('/api/finder?industry=banking');
  assert.deepEqual(api.json.partners.map((x) => x.code), [one.code]);
  assert.deepEqual(api.json.partners[0].skills, ['platform', 'training']);
  // leads use the skills: a platform lead in India goes to One (same level as Two)
  if (P.S.module('leads')) {
    const ranked = await P.S.module('leads').rank(P.S, { country: 'IN', product: 'platform', returned_by: '[]' });
    assert.equal(ranked[0].company.id, one.id);
  }
  // staff hide with a reason; read-only cannot
  assert.equal((await (await P.signedIn('ro@x.test')).post(`/staff/finder/${one.id}`, { hidden: '1', reason: 'x' }, '/staff/finder')).status, 403);
  const pm = await P.signedIn('pm@x.test');
  await pm.post(`/staff/finder/${one.id}`, { hidden: '1' }, '/staff/finder');
  assert.equal((await P.S.module('finder').profile(P.S, one.id)).hidden, false);
  await pm.post(`/staff/finder/${one.id}`, { hidden: '1', reason: 'Out-of-date details' }, '/staff/finder');
  assert.doesNotMatch((await anon.text('/find')).body, /One Ltd/);
  assert.match((await a.text('/finder')).body, /Out-of-date details/);
  assert.match((await pm.text('/staff/finder?format=csv')).body, /Out-of-date details/);
  // only the partner admin edits the listing
  assert.equal((await (await P.signedIn('sales@one.test')).go('/finder')).status, 403);
  // a company taken out of the directory is not listed
  await P.db.run('UPDATE orgs_companies SET listed = 0 WHERE id = ?', [two.id]);
  assert.doesNotMatch((await anon.text('/find')).body, /Two Ltd/);
});

test('FINDER=off: its pages 404; the directory still answers', async () => {
  const S = await checkSwitchedOff('FINDER', ['/find', '/finder', '/staff/finder', '/api/finder'], '/staff/companies');
  assert.ok(S);
});

// The scripts: the sample data (made once, nothing twice, made-up addresses only) and the import sender.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, KEY_COM } from './helpers.mjs';
import { seedSample } from '../scripts/seed-sample.mjs';
import { sendImport } from '../scripts/partners-import.mjs';

let P;
before(async () => { P = await startPortal({ env: { SERVICE_KEY_COM: KEY_COM } }); });
after(async () => { await P.close(); });

test('seed-sample: companies, people and deals; running it again changes nothing; only example.test addresses', async () => {
  const one = await seedSample(P.S, { password: 'sample-pass-12345' });
  assert.equal(one.made, true);
  assert.ok(one.people.every((e) => e.endsWith('.example.test')));
  assert.equal(Number((await P.db.get("SELECT COUNT(*) AS n FROM orgs_companies WHERE code LIKE 'sample-%'")).n), 3);
  assert.ok(Number((await P.db.get('SELECT COUNT(*) AS n FROM deals_deals')).n) >= 4);
  assert.ok(await P.db.get("SELECT id FROM customers_links WHERE name = 'Hooli (sample)'"));
  const two = await seedSample(P.S, { password: 'x' });
  assert.equal(two.made, false);
  assert.equal(Number((await P.db.get("SELECT COUNT(*) AS n FROM orgs_companies WHERE code LIKE 'sample-%'")).n), 3);
});

test('partners-import: sends the export with the .com key and reports counts', async () => {
  const data = { partner_orgs: [{ id: 'org-s1', name: 'Script Co', status: 'active', country: 'India' }], partner_users: [], deals: [], leads: [] };
  const out = await sendImport(data, { url: P.base, key: KEY_COM });
  assert.equal(out.counts.orgs, 1);
  assert.ok(await P.S.module('orgs').companyByComId(P.S, 'org-s1'));
  await assert.rejects(sendImport(data, { url: P.base, key: 'x'.repeat(40) }), /401/);
});

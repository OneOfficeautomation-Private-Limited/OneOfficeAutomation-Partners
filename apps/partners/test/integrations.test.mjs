// integrations: off by default; webhooks for the three events, signed with HMAC-SHA256, retries and the delivery log;
// the read API with hashed keys; audit; CSV.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';
import { startPortal, fakeService } from './helpers.mjs';
import { modulesFor } from '../src/modules/index.mjs';

let P; let hook; let fail = true;
before(async () => {
  hook = fakeService(() => (fail ? [500, { no: true }] : [200, { ok: true }]));
  P = await startPortal({ fetch: hook.fetch });
  await P.person('admin@x.test', ['admin']);
  await P.person('pm@x.test', ['partner_manager']);
});
after(async () => { await P.close(); });

test('off unless INTEGRATIONS=on', () => {
  assert.ok(!modulesFor({}, { warn() {} }).some((m) => m.id === 'integrations'));
  assert.ok(modulesFor({ INTEGRATIONS: 'on' }, { warn() {} }).some((m) => m.id === 'integrations'));
});

test('webhooks: signed deliveries for company.activated, level.changed and deal.approved, with retries', async () => {
  const a = await P.signedIn('admin@x.test');
  await a.post('/admin/integrations/hooks', { name: 'CRM', url: 'https://crm.example/hook', events: ['company.activated', 'level.changed', 'deal.approved'] }, '/admin/integrations');
  const h = await P.db.get('SELECT * FROM integrations_hooks');
  assert.ok(await P.auditHas('webhook.create', h.id));
  assert.equal((await P.auditHas('webhook.create', h.id)).detail.secret.after, '(made)', 'the secret is not in the audit log');
  const orgs = P.S.module('orgs');
  const id = await orgs.createCompany(P.S, { name: 'Hook Co', status: 'applied' });
  await orgs.setStatus(P.S, id, 'active');
  await orgs.setLevel(P.S, id, 'strategic');
  await P.S.events.emit('deal.approved', { deal: { id: 5, company_id: id, customer: { name: 'Globex' } }, by: { secret: 'never sent' } });
  const rows = await P.db.all('SELECT * FROM integrations_deliveries ORDER BY id');
  assert.deepEqual(rows.map((d) => d.event), ['company.activated', 'level.changed', 'deal.approved']);
  await P.S.module('integrations').sendDue(P.S);
  let d = await P.db.get('SELECT * FROM integrations_deliveries WHERE id = ?', [rows[0].id]);
  assert.equal(d.status, 'retry');
  assert.equal(Number(d.attempts), 1);
  assert.equal(Number(d.response_code), 500);
  // due again now
  fail = false;
  await P.db.run("UPDATE integrations_deliveries SET next_try_at = '2000-01-01 00:00:00'");
  await P.S.module('integrations').sendDue(P.S);
  d = await P.db.get('SELECT * FROM integrations_deliveries WHERE id = ?', [rows[0].id]);
  assert.equal(d.status, 'sent');
  const call = hook.calls.at(-1);
  assert.equal(call.url, 'https://crm.example/hook');
  const sent = hook.calls.filter((c) => c.body?.event === 'deal.approved').at(-1);
  assert.equal(sent.body.data.deal.customer.name, 'Globex');
  assert.doesNotMatch(JSON.stringify(sent.body), /never sent/);
  // the signature checks out with the secret
  const raw = JSON.stringify(sent.body);
  const delivery = await P.db.get("SELECT * FROM integrations_deliveries WHERE event = 'deal.approved'");
  assert.equal(raw, delivery.payload);
  assert.equal(`sha256=${createHmac('sha256', h.secret).update(delivery.payload).digest('hex')}`, (await import('../src/modules/integrations/index.mjs')).sign(h.secret, delivery.payload));
  const csv = await a.text('/admin/integrations?format=csv');
  assert.match(csv.body, /level\.changed/);
  assert.equal((await (await P.signedIn('pm@x.test')).go('/admin/integrations')).status, 403);
});

test('the signature header is sent', async () => {
  const seen = [];
  const p = await startPortal({ fetch: async (url, init) => { seen.push(init.headers); return new Response('{}', { status: 200 }); } });
  try {
    await p.db.insert('integrations_hooks', { name: 'X', url: 'https://x.example/h', events: JSON.stringify(['company.activated']), secret: 's3cret', active: 1, created_at: '2026-12-01 00:00:00' });
    await p.S.module('orgs').createCompany(p.S, { name: 'Sig Co', status: 'active' });
    await p.S.module('integrations').sendDue(p.S);
    const d = await p.db.get('SELECT * FROM integrations_deliveries');
    assert.equal(seen[0]['x-ooa-signature'], `sha256=${createHmac('sha256', 's3cret').update(d.payload).digest('hex')}`);
    assert.equal(seen[0]['x-ooa-event'], 'company.activated');
  } finally { await p.close(); }
});

test('read API: keys are stored hashed, shown once, revoked keys stop working', async () => {
  const a = await P.signedIn('admin@x.test');
  await a.post('/admin/integrations/keys', { name: 'CRM' }, '/admin/integrations');
  const flash = await a.flash('/admin/integrations');
  const key = flash.match(/New key: (\S+)/)[1];
  const row = await P.db.get('SELECT * FROM integrations_keys');
  assert.equal(row.key_hash, createHash('sha256').update(key).digest('hex'));
  assert.doesNotMatch(JSON.stringify(await P.db.all('SELECT * FROM integrations_keys')), new RegExp(key));
  assert.equal((await P.api('/api/v1/companies')).status, 401);
  const c = await P.api('/api/v1/companies', { key });
  assert.equal(c.status, 200);
  assert.ok(c.json.companies.some((x) => x.name === 'Hook Co'));
  assert.equal((await P.api('/api/v1/deals', { key })).status, 200);
  await a.post(`/admin/integrations/keys/${row.id}/revoke`, {}, '/admin/integrations');
  assert.equal((await P.api('/api/v1/companies', { key })).status, 401);
  assert.ok(await P.auditHas('apikey.revoke', row.id));
});

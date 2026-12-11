// integrations (off by default: INTEGRATIONS=on): outgoing webhooks for deal.approved, company.activated and
// level.changed, signed with HMAC-SHA256 (header X-OOA-Signature: sha256=<hex of HMAC(secret, body)>), with a delivery log
// and retries; and a read API (GET /api/v1/companies, /api/v1/deals) with keys that are stored only as their SHA-256.
// The place for a CRM and, later, billing (plan 5.2 #13, section 10).
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { html, field } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { form, input, button, table as grid, when, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles } from '../../lib/people.mjs';
import { wantsCsv, apiError, parseJson, many, checks } from '../../lib/web.mjs';
import { csvLink, statusBadge } from '../../lib/look.mjs';

export const EVENTS = [['deal.approved', 'A deal is approved'], ['company.activated', 'A company becomes active'], ['level.changed', 'A company’s level changes']];
const MAX_ATTEMPTS = 8;
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
export const sign = (secret, body) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

const companyOut = (c) => (c ? { id: c.id, code: c.code, name: c.name, status: c.status, level: c.level, type: c.type === 'other' ? c.type_other ?? 'other' : c.type } : null);
/** What a webhook carries for each event (never the request context). */
const DATA = {
  'deal.approved': (p) => ({ deal: p.deal }),
  'company.activated': (p) => ({ company: companyOut(p.company) }),
  'level.changed': (p) => ({ company: companyOut(p.company), from: p.from, to: p.to }),
};

async function sendDue(S, limit = 50) {
  const f = S.config.fetch ?? globalThis.fetch;
  const due = await S.db.all("SELECT d.*, h.url, h.secret, h.active FROM integrations_deliveries d JOIN integrations_hooks h ON h.id = d.hook_id WHERE d.status IN ('queued', 'retry') AND d.next_try_at <= ? ORDER BY d.id LIMIT ?", [now(), limit]);
  for (const d of due) {
    if (!Number(d.active)) { await S.db.update('integrations_deliveries', d.id, { status: 'failed', last_error: 'The webhook is switched off.' }); continue; }
    const body = d.payload;
    let code = 0; let error = null;
    try {
      const res = await f(d.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), body,
        headers: { 'content-type': 'application/json', 'user-agent': 'ONEOFFICEAUTOMATION-partners-webhook', 'x-ooa-event': d.event, 'x-ooa-delivery': String(d.id), 'x-ooa-signature': sign(d.secret, body) },
      });
      code = res.status;
      if (code < 200 || code >= 300) error = `answered ${code}`;
    } catch (e) { error = e.message; }
    const n = Number(d.attempts) + 1;
    await S.db.update('integrations_deliveries', d.id, error
      ? { attempts: n, response_code: code || null, last_error: String(error).slice(0, 500), status: n >= MAX_ATTEMPTS ? 'failed' : 'retry', next_try_at: now(new Date(Date.now() + n * n * 60000)) }
      : { attempts: n, response_code: code, last_error: null, status: 'sent', sent_at: now() });
  }
  return due.length;
}

export const integrationsModule = {
  id: 'integrations',
  name: 'Integrations (webhooks and read API)',
  offByDefault: true,
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      table('integrations_hooks', { id: 'id', name: 'str:100!', url: 'str:500!', events: 'json', secret: 'str:100!', active: 'bool!=1', created_by: 'ref', created_at: 'time!' }),
      table('integrations_keys', { id: 'id', name: 'str:100!', prefix: 'str:12!', key_hash: 'str:64!', created_by: 'ref', created_at: 'time!', last_used_at: 'time', revoked_at: 'time' }, { unique: [['key_hash']] }),
      table('integrations_deliveries', {
        id: 'id', hook_id: 'ref!', event: 'str:60!', payload: 'text!', status: "str:20!='queued'", attempts: 'int!=0', response_code: 'int', last_error: 'str:500', next_try_at: 'time!', created_at: 'time!', sent_at: 'time',
      }, { indexes: [['status', 'next_try_at'], ['hook_id']] }),
    ],
  }],
  permissions: staffPermissions([{ key: 'integrations.manage', label: 'Change webhooks and API keys', group: 'Setup' }]),
  roles: staffRoles({ 'integrations.manage': [] }),
  setupLinks: () => [{ group: 'Connections and records', href: '/admin/integrations', label: 'Webhooks and API keys', perm: 'integrations.manage', icon: 'plug' }],
  sendDue,
  jobs: [{ name: 'webhooks', every: 30000, run: (S) => sendDue(S) }],

  listen(S, on) {
    for (const [event] of EVENTS) {
      on(event, async (p) => {
        const hooks = (await S.db.all('SELECT * FROM integrations_hooks WHERE active = 1')).filter((h) => parseJson(h.events, []).includes(event));
        for (const h of hooks) {
          const id = await S.db.insert('integrations_deliveries', { hook_id: h.id, event, payload: '{}', status: 'queued', attempts: 0, next_try_at: now(), created_at: now() });
          await S.db.update('integrations_deliveries', id, { payload: JSON.stringify({ id, event, at: new Date().toISOString(), data: DATA[event](p) }) });
        }
      });
    }
  },

  routes(r, S) {
    const db = S.db;

    // ---------- the read API ----------
    const needKey = async (req, res, next) => {
      const m = /^Bearer\s+(\S{20,200})$/.exec(req.get('authorization') ?? '');
      const k = m ? await db.get('SELECT * FROM integrations_keys WHERE key_hash = ? AND revoked_at IS NULL', [sha(m[1])]) : null;
      if (!k) return apiError(res, 401, 'unauthorized', 'Send an API key as Authorization: Bearer <key>.');
      await db.update('integrations_keys', k.id, { last_used_at: now() });
      next();
    };
    r.get('/api/v1/companies', needKey, async (req, res) => {
      const list = await S.module('orgs').companies(S);
      res.json({ companies: list.map((c) => ({ ...companyOut(c), countries: c.countries, regions: c.regions, website: c.website, listed: c.listed, created_at: c.created_at, updated_at: c.updated_at })) });
    });
    r.get('/api/v1/deals', needKey, async (req, res) => {
      const deals = S.module('deals');
      if (!deals?.list) return res.json({ deals: [] });
      const codes = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.code]));
      const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.since ?? '')) ? `${req.query.since} 00:00:00` : null;
      const list = (await deals.list(S)).filter((d) => !since || d.updated_at >= since);
      res.json({ deals: list.map((d) => ({ id: d.id, company: codes.get(d.company_id), customer: d.customer_name, domain: d.customer_domain, country: d.customer_country, stage: d.stage, status: d.status, value: d.value_amount, currency: d.currency, protected_until: d.protected_until, created_at: d.created_at, updated_at: d.updated_at })) });
    });

    // ---------- setup ----------
    r.get(['/admin/integrations', '/admin/integrations.csv'], need('integrations.manage'), async (req, res) => {
      const ctx = req.ctx;
      const hooks = await db.all('SELECT * FROM integrations_hooks ORDER BY id');
      const keys = await db.all('SELECT * FROM integrations_keys ORDER BY id DESC');
      const deliveries = await db.all('SELECT * FROM integrations_deliveries ORDER BY id DESC LIMIT 500');
      const hookName = new Map(hooks.map((h) => [h.id, h.name]));
      if (wantsCsv(req)) return sendCsv(res, 'webhook-deliveries', deliveries, [['Id', (d) => d.id], ['Webhook', (d) => hookName.get(d.hook_id)], ['Event', (d) => d.event], ['Status', (d) => d.status], ['Tries', (d) => d.attempts], ['Answer', (d) => d.response_code], ['Error', (d) => d.last_error], ['Made', (d) => d.created_at], ['Sent', (d) => d.sent_at]]);
      const shown = ctx.flash?.kind === 'ok' && /^New key:/.test(ctx.flash.text);
      render(ctx, {
        title: 'Webhooks and API keys', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/admin', 'Setup'], 'Integrations'], title: 'Webhooks and API keys', lead: 'Each webhook POSTs JSON, signed: X-OOA-Signature is sha256= and the HMAC-SHA256 of the body with the webhook’s secret.' }),
        body: html`<section class="card"><h2>Webhooks</h2>${grid(hooks, [{ label: 'Name', cell: (h) => h.name }, { label: 'Address', cell: (h) => html`<span class="mono small">${h.url}</span>` }, { label: 'Events', cell: (h) => parseJson(h.events, []).join(', ') },
  { label: 'Secret', cell: (h) => html`<span class="mono small">${h.secret}</span>` }, { label: 'On', cell: (h) => (Number(h.active) ? 'Yes' : 'No') },
  { label: '', cell: (h) => form(ctx, `/admin/integrations/hooks/${h.id}`, html`<input type="hidden" name="active" value="${Number(h.active) ? '0' : '1'}">${button(Number(h.active) ? 'Switch off' : 'Switch on', { kind: 'secondary small' })}`, { cls: 'inline' }) }], { empty: 'No webhooks yet.' })}
<details><summary>Add a webhook</summary>${form(ctx, '/admin/integrations/hooks', html`<div class="row">${field('Name', input('name', '', { required: true, max: 100 }))} ${field('Address (https)', input('url', '', { type: 'url', required: true, max: 500 }))}</div>${field('Events', checks('events', EVENTS.map(([value, label]) => ({ value, label })), EVENTS.map(([e]) => e)))}<p>${button('Add')}</p>`)}</details></section>
<section class="card"><h2>Deliveries</h2><p class="actions">${csvLink(ctx)}</p>${grid(deliveries.slice(0, 100), [{ label: 'Webhook', cell: (d) => hookName.get(d.hook_id) ?? '' }, { label: 'Event', cell: (d) => d.event }, { label: 'Status', cell: (d) => statusBadge(d.status) }, { label: 'Tries', cell: (d) => d.attempts, num: true },
  { label: 'Answer', cell: (d) => d.response_code ?? d.last_error ?? '' }, { label: 'Made', cell: (d) => when(ctx, d.created_at) },
  { label: '', cell: (d) => (d.status === 'failed' ? form(ctx, `/admin/integrations/deliveries/${d.id}/retry`, button('Try again', { kind: 'secondary small' }), { cls: 'inline' }) : '') }], { empty: 'Nothing sent yet.' })}</section>
<section class="card"><h2>API keys</h2>${shown ? html`<p class="notice">Copy the key now: it is not shown again.</p>` : ''}${grid(keys, [{ label: 'Name', cell: (k) => k.name }, { label: 'Starts with', cell: (k) => html`<span class="mono">${k.prefix}…</span>` }, { label: 'Last used', cell: (k) => when(ctx, k.last_used_at) },
  { label: 'State', cell: (k) => (k.revoked_at ? statusBadge('revoked') : statusBadge('active')) }, { label: '', cell: (k) => (k.revoked_at ? '' : form(ctx, `/admin/integrations/keys/${k.id}/revoke`, button('Revoke', { kind: 'secondary small' }), { cls: 'inline' })) }], { empty: 'No keys yet.' })}
${form(ctx, '/admin/integrations/keys', html`<div class="row">${field('Name of a new key', input('name', '', { required: true, max: 100, placeholder: 'CRM' }))}</div><p>${button('Make a key', { kind: 'secondary' })}</p>`)}
<p class="muted small">Read API: GET /api/v1/companies and GET /api/v1/deals?since=YYYY-MM-DD with Authorization: Bearer &lt;key&gt;.</p></section>`,
      });
    });
    r.post('/admin/integrations/hooks', need('integrations.manage'), async (req, res) => {
      const ctx = req.ctx;
      const url = str(req.body.url, 500);
      const events = many(req.body.events).filter((e) => EVENTS.some(([x]) => x === e));
      if (!str(req.body.name, 100) || !/^https:\/\/[^\s<>"]+$/.test(url) || !events.length) return ctx.redirect('/admin/integrations', 'Give a name, an https address and at least one event.', 'error');
      const row = { name: str(req.body.name, 100), url, events: JSON.stringify(events), secret: randomBytes(24).toString('hex'), active: 1, created_by: ctx.user.id, created_at: now() };
      const id = await db.insert('integrations_hooks', row);
      await ctx.audit('webhook.create', 'webhook', id, changes({}, { ...row, secret: '(made)' }));
      await ctx.redirect('/admin/integrations', 'Webhook added.');
    });
    r.post('/admin/integrations/hooks/:id', need('integrations.manage'), async (req, res) => {
      const ctx = req.ctx;
      const h = await db.get('SELECT * FROM integrations_hooks WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!h) return notFound(ctx);
      const after = { active: req.body.active === '1' ? 1 : 0 };
      await db.update('integrations_hooks', h.id, after);
      await ctx.audit('webhook.update', 'webhook', h.id, changes(h, after));
      await ctx.redirect('/admin/integrations', 'Saved.');
    });
    r.post('/admin/integrations/deliveries/:id/retry', need('integrations.manage'), async (req, res) => {
      const ctx = req.ctx;
      const d = await db.get("SELECT * FROM integrations_deliveries WHERE id = ? AND status = 'failed'", [int(req.params.id) ?? 0]);
      if (!d) return notFound(ctx);
      const after = { status: 'queued', attempts: 0, next_try_at: now() };
      await db.update('integrations_deliveries', d.id, after);
      await ctx.audit('webhook.retry', 'delivery', d.id, changes(d, after));
      await ctx.redirect('/admin/integrations', 'It is sent again within a minute.');
    });
    r.post('/admin/integrations/keys', need('integrations.manage'), async (req, res) => {
      const ctx = req.ctx;
      const name = str(req.body.name, 100);
      if (!name) return ctx.redirect('/admin/integrations', 'Give the key a name.', 'error');
      const key = `ooap_${randomBytes(24).toString('base64url')}`;
      const row = { name, prefix: key.slice(0, 12), key_hash: sha(key), created_by: ctx.user.id, created_at: now() };
      const id = await db.insert('integrations_keys', row);
      await ctx.audit('apikey.create', 'apikey', id, { name, prefix: row.prefix });
      await ctx.redirect('/admin/integrations', `New key: ${key}`);
    });
    r.post('/admin/integrations/keys/:id/revoke', need('integrations.manage'), async (req, res) => {
      const ctx = req.ctx;
      const k = await db.get('SELECT * FROM integrations_keys WHERE id = ? AND revoked_at IS NULL', [int(req.params.id) ?? 0]);
      if (!k) return notFound(ctx);
      await db.update('integrations_keys', k.id, { revoked_at: now() });
      await ctx.audit('apikey.revoke', 'apikey', k.id, { name: k.name, prefix: k.prefix });
      await ctx.redirect('/admin/integrations', 'Key revoked.');
    });
  },
};

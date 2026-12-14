// demo: not-for-resale licences for partners (design: partners portal, addition 1). A partner asks for one per product;
// the number open at once is limited by level (setting demo.limits). Staff approve: the licences portal issues the key
// (POST /api/service/demo-licences, key SERVICE_KEY_LICENSES) or, when it is not connected, staff paste the key. The
// licences portal signs the licence on the owner's PC, so its key usually comes later: a job collects it
// (GET /api/service/demo-licences/:id) and tells the partner. A licence runs demo.days and can be extended
// demo.extensions times. A job reminds before the end and expires it.
import { html, field } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, today, addDays, listChoice, listValue, listLabel, staffWith, callService } from '../../lib/web.mjs';
import { csvLink, statusBadge, stats as statTiles } from '../../lib/look.mjs';

const OPEN = ['submitted', 'approved'];
const DEFAULT_LIMITS = { registered: 1, certified: 3, strategic: 10 };

/** How many demo licences a company of this level may have open at once. */
export async function limitFor(S, level) {
  const l = await S.settings.get('demo.limits');
  const map = l && typeof l === 'object' ? l : DEFAULT_LIMITS;
  return Math.max(0, Number(map[level] ?? 0) || 0);
}
const openCount = async (S, companyId) => Number((await S.db.get(`SELECT COUNT(*) AS n FROM demo_requests WHERE company_id = ? AND status IN ('submitted', 'approved')`, [companyId]))?.n ?? 0);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Asks the licences portal for a demo licence. Returns { key (null while it waits to be signed), ref, ends_on } or { problem }. */
async function issue(S, d, company, days) {
  const k = S.config.serviceKeys?.licenses;
  if (!k) return { problem: 'The licences portal is not connected: paste the key.' };
  const got = await callService(S, `${S.config.links.licenses}/api/service/demo-licences`, { key: k, method: 'POST', body: { partner: company.code, partner_name: company.name, product: d.product === 'other' ? d.product_other : d.product, days, request: d.id } });
  const b = got.body ?? {};
  if (got.status >= 200 && got.status < 300 && (b.key || b.id)) {
    return { key: b.key ? String(b.key).slice(0, 200000) : null, ref: b.id ? String(b.id).slice(0, 60) : null, ends_on: DAY_RE.test(b.ends_on ?? '') ? b.ends_on : null };
  }
  return { problem: `The licences portal did not take the request (${got.status || got.error}): paste the key.` };
}

/** Collects the keys the licences portal has signed since; tells the partner. Returns how many came. */
export async function collectKeys(S) {
  const k = S.config.serviceKeys?.licenses;
  if (!k) return 0;
  let n = 0;
  const team = S.module('team');
  for (const d of await S.db.all("SELECT * FROM demo_requests WHERE status = 'approved' AND issued_by = 'licences' AND licence_key IS NULL AND licence_ref IS NOT NULL")) {
    const got = await callService(S, `${S.config.links.licenses}/api/service/demo-licences/${encodeURIComponent(d.licence_ref)}`, { key: k });
    if (got.status !== 200 || got.body?.status !== 'signed' || !got.body?.key) continue;
    await S.db.update('demo_requests', d.id, { licence_key: String(got.body.key).slice(0, 200000), updated_at: now() });
    await S.audit(null, 'demo.key_collected', 'demo', d.id, { licence: d.licence_ref });
    const product = await listLabel(S, 'demo_products', d.product, d.product_other);
    for (const to of team ? await team.emails(S, d.company_id, ['partner_admin', 'technical']) : []) await S.mail.queue({ to, template: 'demo.key_ready', vars: { product, until: d.ends_on } });
    n += 1;
  }
  return n;
}

export const demoModule = {
  id: 'demo',
  name: 'Demo licences',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [table('demo_requests', {
      id: 'id', company_id: 'ref!', product: 'str:60!', product_other: 'str:100', purpose: 'text!', customer: 'str:200', status: "str:20!='submitted'", reason: 'str:500',
      licence_key: 'text', licence_ref: 'str:60', issued_by: 'str:20', starts_on: 'date', ends_on: 'date', extensions: 'int!=0', extend_asked_at: 'time', reminded_at: 'time',
      requested_by: 'ref', decided_by: 'ref', decided_at: 'time', created_at: 'time!', updated_at: 'time!',
    }, { indexes: [['company_id', 'status'], ['status', 'ends_on']] })],
  }],
  permissions: staffPermissions([
    { key: 'demo.view', label: 'See demo licence requests of every partner', group: 'Partners' },
    { key: 'demo.decide', label: 'Approve, decline, extend and revoke demo licences', group: 'Partners' },
  ]),
  roles: staffRoles({ 'demo.view': ['partner_manager', 'channel_sales', 'readonly'], 'demo.decide': ['partner_manager'] }),
  settings: [
    { key: 'demo.limits', value: DEFAULT_LIMITS, label: 'Demo licences open at once, per level code', group: 'Demo licences', type: 'json' },
    { key: 'demo.days', value: 90, label: 'Days a demo licence runs (and each extension adds)', group: 'Demo licences', type: 'int' },
    { key: 'demo.extensions', value: 1, label: 'Extensions allowed per demo licence', group: 'Demo licences', type: 'int' },
  ],
  lists: [{ name: 'demo_products', label: 'Products for demo licences', items: [{ code: 'platform', label: 'Automation platform' }, { code: 'studio', label: 'Designer' }, { code: 'other', label: 'Other' }] }],
  templates: [
    { key: 'demo.requested', label: 'Demo licence asked for (to the partner team)', subject: 'Demo licence for {{company}}', body: '{{company}} asks for a demo licence of {{product}}.\nDecide: {{site}}/staff/demo\n' },
    { key: 'demo.decided', label: 'Demo licence decided (to the partner)', subject: 'Your demo licence of {{product}}: {{decision}}', body: 'Hello,\n\nYour demo licence of {{product}} is {{decision}}.{{detail}}\nSee it: {{site}}/demo\n' },
    { key: 'demo.key_ready', label: 'Demo licence key ready (to the partner)', subject: 'Your demo licence key for {{product}} is ready', body: 'Hello,\n\nThe key for your demo licence of {{product}} is ready. It runs until {{until}}. Not for resale.\nShow it: {{site}}/demo\n' },
    { key: 'demo.expiring', label: 'Demo licence ends soon', subject: 'Your demo licence of {{product}} ends on {{until}}', body: 'Hello,\n\nYour demo licence of {{product}} ends on {{until}}. Ask to extend it: {{site}}/demo\n' },
  ],
  limitFor,
  collectKeys,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/demo', label: 'Demo licences', icon: 'key', group: 'Sell', perm: 'demo.view', order: 25 }]), ...partnerMenu(ctx, [{ href: '/demo', label: 'Demo licences', icon: 'key', group: 'Sell', what: 'demo', order: 25 }])],
  tiles: (ctx) => [
    has(ctx.user, 'demo.view') && { href: '/staff/demo', icon: 'key', title: 'Demo licences', desc: 'Not-for-resale licences partners asked for.' },
    ctx.partner && ['partner_admin', 'sales', 'technical'].includes(ctx.partner.role) && { href: '/demo', icon: 'key', title: 'Demo licences', desc: 'Licences for demos and trials, not for resale.' },
  ].filter(Boolean),

  jobs: [{
    name: 'demo-expiry', every: 6 * 3600000,
    async run(S) {
      const day = today();
      const team = S.module('team');
      for (const d of await S.db.all("SELECT * FROM demo_requests WHERE status = 'approved' AND reminded_at IS NULL AND ends_on >= ? AND ends_on <= ?", [day, addDays(day, 14)])) {
        for (const to of team ? await team.emails(S, d.company_id, ['partner_admin', 'technical']) : []) await S.mail.queue({ to, template: 'demo.expiring', vars: { product: await listLabel(S, 'demo_products', d.product, d.product_other), until: d.ends_on } });
        await S.db.update('demo_requests', d.id, { reminded_at: now() });
      }
      for (const d of await S.db.all("SELECT * FROM demo_requests WHERE status = 'approved' AND ends_on < ?", [day])) {
        await S.db.update('demo_requests', d.id, { status: 'expired', updated_at: now() });
        await S.audit(null, 'demo.expire', 'demo', d.id, { ends_on: d.ends_on });
      }
    },
  }, { name: 'demo-keys', every: 15 * 60000, run: (S) => collectKeys(S) }],

  routes(r, S) {
    const db = S.db;
    const productOf = (d) => listLabel(S, 'demo_products', d.product, d.product_other);
    const cols = (names, labels) => [['Company', (d) => names.get(d.company_id)], ['Product', (d) => labels.get(d.id)], ['Purpose', (d) => d.purpose], ['Customer', (d) => d.customer], ['Status', (d) => d.status], ['Starts', (d) => d.starts_on], ['Ends', (d) => d.ends_on], ['Extensions', (d) => d.extensions], ['Reason', (d) => d.reason], ['Asked', (d) => d.created_at]];
    const labelsOf = async (rows) => new Map(await Promise.all(rows.map(async (d) => [d.id, await productOf(d)])));

    // ---------- staff ----------
    r.get(['/staff/demo', '/staff/demo.csv'], need('demo.view'), async (req, res) => {
      const ctx = req.ctx;
      const rows = await db.all('SELECT * FROM demo_requests ORDER BY id DESC LIMIT 5000');
      const names = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
      const labels = await labelsOf(rows);
      if (wantsCsv(req)) return sendCsv(res, 'demo-licences', rows, cols(names, labels));
      const decide = has(ctx.user, 'demo.decide');
      const days = Number(await S.settings.get('demo.days')) || 90;
      const connected = Boolean(S.config.serviceKeys?.licenses);
      const count = (s) => rows.filter((d) => d.status === s).length;
      const actions = (d) => {
        if (!decide) return '';
        if (d.status === 'submitted') return form(ctx, `/staff/demo/${d.id}`, html`${input('key', '', { max: 4000, placeholder: connected ? 'Key (only if the licences portal fails)' : 'Paste the key' })} ${input('reason', '', { max: 300, placeholder: 'Reason (for decline)' })} ${button('Approve', { kind: 'small', name: 'decision', value: 'approve' })} ${button('Decline', { kind: 'secondary small', name: 'decision', value: 'decline' })}`, { cls: 'inline' });
        if (d.status === 'approved') return form(ctx, `/staff/demo/${d.id}`, html`${d.extend_asked_at ? html`${input('key', '', { max: 4000, placeholder: 'New key (if one is needed)' })} ${button(`Extend ${days} days`, { kind: 'small', name: 'decision', value: 'extend' })} ` : ''}${button('Revoke', { kind: 'secondary small', name: 'decision', value: 'revoke' })}`, { cls: 'inline' });
        return '';
      };
      render(ctx, {
        title: 'Demo licences', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Demo licences'], title: 'Demo licences', lead: `Not for resale. ${days} days each. ${connected ? 'Keys come from the licences portal.' : 'The licences portal is not connected: paste each key when you approve.'}` }),
        body: html`${statTiles([['to decide', count('submitted')], ['running', count('approved')], ['extensions asked', rows.filter((d) => d.status === 'approved' && d.extend_asked_at).length]])}
<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Request', cell: (d) => html`<strong>${names.get(d.company_id) ?? ''}</strong>: ${labels.get(d.id)}<br><span class="muted small">${d.purpose}${d.customer ? ` · for ${d.customer}` : ''}</span><div>${actions(d)}</div>` },
  { label: 'Status', cell: (d) => html`${statusBadge(d.status)}${d.extend_asked_at && d.status === 'approved' ? html` ${statusBadge('extension asked')}` : ''}${d.ends_on ? html`<br><span class="muted small">ends ${d.ends_on}</span>` : ''}${d.status === 'approved' && !d.licence_key ? html`<br><span class="muted small">key being signed</span>` : ''}` }], { empty: 'No demo licences asked for yet.' })}</section>`,
      });
    });
    r.post('/staff/demo/:id', need('demo.decide'), async (req, res) => {
      const ctx = req.ctx;
      const d = await db.get('SELECT * FROM demo_requests WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!d) return notFound(ctx);
      const decision = String(req.body.decision ?? '');
      const company = await S.module('orgs').company(S, d.company_id);
      const days = Number(await S.settings.get('demo.days')) || 90;
      const pasted = str(req.body.key, 4000);
      let after;
      if (decision === 'approve' && d.status === 'submitted') {
        let got = pasted ? { key: pasted, ref: null, ends_on: null, by: 'hand' } : await issue(S, d, company, days);
        if (got.problem) return ctx.redirect('/staff/demo', got.problem, 'error');
        got = { by: 'licences', ...got };
        after = { status: 'approved', licence_key: got.key, licence_ref: got.ref, issued_by: got.by, starts_on: today(), ends_on: got.ends_on ?? addDays(today(), days), decided_by: ctx.user.id, decided_at: now() };
      } else if (decision === 'decline' && d.status === 'submitted') {
        const reason = str(req.body.reason, 500);
        if (!reason) return ctx.redirect('/staff/demo', 'Give a reason to decline.', 'error');
        after = { status: 'declined', reason, decided_by: ctx.user.id, decided_at: now() };
      } else if (decision === 'extend' && d.status === 'approved' && d.extend_asked_at) {
        after = { ends_on: addDays(d.ends_on > today() ? d.ends_on : today(), days), extensions: Number(d.extensions) + 1, extend_asked_at: null, reminded_at: null, ...(pasted ? { licence_key: pasted, issued_by: 'hand' } : {}) };
      } else if (decision === 'revoke' && d.status === 'approved') {
        after = { status: 'revoked', reason: 'Revoked by the partner team' };
      } else return ctx.redirect('/staff/demo', 'That cannot be done now.', 'error');
      await db.update('demo_requests', d.id, { ...after, updated_at: now() });
      const { licence_key: k, ...shown } = after;
      await ctx.audit(`demo.${decision}`, 'demo', d.id, { ...changes(d, shown), ...(k ? { key: 'set' } : {}) });
      const team = S.module('team');
      const words = { approve: 'approved', decline: 'declined', extend: 'extended', revoke: 'revoked' }[decision];
      const detail = (after.ends_on ? ` It runs until ${after.ends_on}.` : after.reason ? ` Reason: ${after.reason}` : '') + (decision === 'approve' && !after.licence_key ? ' The key is being signed: we will e-mail you when it is ready.' : '');
      for (const to of team ? await team.emails(S, d.company_id, ['partner_admin', 'technical']) : []) await S.mail.queue({ to, template: 'demo.decided', vars: { product: await productOf(d), decision: words, detail } });
      await ctx.redirect('/staff/demo', `Demo licence ${words}.`);
    });

    // ---------- partner ----------
    r.get(['/demo', '/demo.csv'], needPartner('demo'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const rows = await db.all('SELECT * FROM demo_requests WHERE company_id = ? ORDER BY id DESC', [p.company_id]);
      const labels = await labelsOf(rows);
      if (wantsCsv(req)) return sendCsv(res, 'demo-licences', rows, cols(new Map(), labels).slice(1));
      const limit = await limitFor(S, p.company.level);
      const open = await openCount(S, p.company_id);
      const maxExt = Number(await S.settings.get('demo.extensions')) || 0;
      const shown = req.query.key ? rows.find((d) => d.id === int(req.query.key) && d.status === 'approved') ?? null : null;
      render(ctx, {
        title: 'Demo licences', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Demo licences'], title: 'Demo licences', lead: `For demos and trials only, not for resale. Your level allows ${limit} at once; ${open} open now.` }),
        body: html`${shown ? html`<section class="card"><h2>Licence key: ${labels.get(shown.id)}</h2>${shown.licence_key ? html`<textarea readonly rows="4" aria-label="Licence key">${shown.licence_key}</textarea>` : html`<p>The licence is being signed. We will e-mail you when the key is ready.</p>`}<p class="muted small">Not for resale. Runs until ${shown.ends_on}.</p></section>` : ''}
<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Licence', cell: (d) => html`<strong>${labels.get(d.id)}</strong><br><span class="muted small">${d.purpose}</span>
<div>${d.status === 'approved' ? html`<a class="btn secondary small" href="/demo?key=${d.id}">${d.licence_key ? 'Show key' : 'Key: being signed'}</a> ${!d.extend_asked_at && Number(d.extensions) < maxExt ? form(ctx, `/demo/${d.id}/extend`, button('Ask to extend', { kind: 'secondary small' }), { cls: 'inline' }) : d.extend_asked_at ? html`<span class="muted small">Extension asked</span>` : ''}` : d.reason ? html`<span class="small">${d.reason}</span>` : ''}</div>` },
  { label: 'Status', cell: (d) => html`${statusBadge(d.status)}${d.ends_on ? html`<br><span class="muted small">ends ${d.ends_on}</span>` : ''}` }], { empty: 'No demo licences yet.' })}
${open < limit && p.company.status === 'active' ? html`<details><summary>Ask for a demo licence</summary>${form(ctx, '/demo', html`${field('Product', await listChoice(S, 'demo_products', 'product', ''))}${field('What it is for', textarea('purpose', '', { rows: 3, required: true, max: 2000 }))}${field('Customer (if it is for a trial)', input('customer', '', { max: 200 }))}<p>${button('Ask')}</p>`)}</details>` : html`<p class="muted">${p.company.status === 'active' ? 'You have as many open as your level allows.' : 'Your company must be active to ask.'}</p>`}</section>`,
      });
    });
    r.post('/demo', needPartner('demo', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      if (await openCount(S, p.company_id) >= await limitFor(S, p.company.level)) return ctx.redirect('/demo', 'Your level allows no more demo licences at once.', 'error');
      const prod = await listValue(S, 'demo_products', req.body, 'product');
      const purpose = str(req.body.purpose, 2000);
      if (!prod.code || !purpose) return ctx.redirect('/demo', 'Give the product and what it is for.', 'error');
      const row = { company_id: p.company_id, product: prod.code, product_other: prod.other, purpose, customer: str(req.body.customer, 200) || null, status: 'submitted', extensions: 0, requested_by: ctx.user.id, created_at: now(), updated_at: now() };
      const id = await db.insert('demo_requests', row);
      await ctx.audit('demo.request', 'demo', id, changes({}, row));
      for (const to of await staffWith(S, 'demo.decide')) await S.mail.queue({ to, template: 'demo.requested', vars: { company: p.company.name, product: await listLabel(S, 'demo_products', prod.code, prod.other) } });
      await ctx.redirect('/demo', 'Asked. The partner team decides.');
    });
    r.post('/demo/:id/extend', needPartner('demo', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const d = await db.get("SELECT * FROM demo_requests WHERE id = ? AND company_id = ? AND status = 'approved'", [int(req.params.id) ?? 0, ctx.partner.company_id]);
      if (!d) return notFound(ctx);
      if (Number(d.extensions) >= (Number(await S.settings.get('demo.extensions')) || 0) || d.extend_asked_at) return ctx.redirect('/demo', 'No more extensions for this licence.', 'error');
      await db.update('demo_requests', d.id, { extend_asked_at: now(), updated_at: now() });
      await ctx.audit('demo.extend_ask', 'demo', d.id, {});
      await ctx.redirect('/demo', 'Extension asked.');
    });
  },
};

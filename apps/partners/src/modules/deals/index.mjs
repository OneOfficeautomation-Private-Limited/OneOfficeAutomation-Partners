// deals: deal registration (plan 5.2 #4). A partner registers a deal; the clash check flags it for the partner team when
// another open deal (of any partner) has the same customer domain or name. Staff approve (protection for a set number of
// days, setting deals.protection_days) or decline with a reason. Stages are data (list deal_stages, with Other); every
// stage and status change is kept in the history. A daily job e-mails before the protection ends and marks deals expired.
// A won deal becomes a customer: event deal.won (the customers module listens).
import { html, field, select, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, input, button, textarea, table as grid, when, heroSlim, countryName, countrySelect, countries } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { listState, sqlPage, sqlCounts, filterGroup, listPage, cell } from '../../lib/listpage.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, today, addDays, listChoice, listValue, listLabel, num, staffWith, countryCode, CURRENCIES_LIST } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters, stats as statTiles } from '../../lib/look.mjs';

export const STATUSES = ['submitted', 'approved', 'declined', 'won', 'lost', 'expired'];
const OPEN = ['submitted', 'approved'];
const COM_STATUS = { submitted: 'submitted', approved: 'approved', rejected: 'declined', won: 'won', lost: 'lost' };

export const domainOf = (s) => {
  let d = String(s ?? '').trim().toLowerCase();
  if (!d) return '';
  if (d.includes('@')) d = d.split('@').pop();
  d = d.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d.slice(0, 200) : '';
};
const normName = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200);

/** Open deals of any partner with the same customer domain or name (the clash check). */
async function clashes(S, { domain, name, exceptId = 0 }) {
  const parts = []; const args = [];
  if (domain) { parts.push('customer_domain = ?'); args.push(domain); }
  if (name) { parts.push('customer_key = ?'); args.push(name); }
  if (!parts.length) return [];
  return S.db.all(`SELECT * FROM deals_deals WHERE status IN ('submitted', 'approved') AND id <> ? AND (${parts.join(' OR ')}) ORDER BY id`, [exceptId, ...args]);
}

/** Interface (contract.md): numbers for reports and levels. companyId null = every company. since: 'YYYY-MM-DD' or null. */
async function stats(S, companyId = null, { since = null } = {}) {
  const where = []; const args = [];
  if (companyId) { where.push('company_id = ?'); args.push(companyId); }
  if (since) { where.push('created_at >= ?'); args.push(`${since} 00:00:00`); }
  const rows = await S.db.all(`SELECT status, stage, value_amount, company_id FROM deals_deals${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, args);
  const out = { total: rows.length, by_status: {}, by_stage: {}, open_value: 0, won_value: 0, won: 0 };
  for (const d of rows) {
    out.by_status[d.status] = (out.by_status[d.status] ?? 0) + 1;
    if (OPEN.includes(d.status)) { out.by_stage[d.stage ?? 'none'] = (out.by_stage[d.stage ?? 'none'] ?? 0) + 1; out.open_value += Number(d.value_amount ?? 0); }
    if (d.status === 'won') { out.won += 1; out.won_value += Number(d.value_amount ?? 0); }
  }
  return out;
}
/** Interface: the deals of a company (or all), newest first, for reports. */
async function list(S, companyId = null) {
  return S.db.all(`SELECT * FROM deals_deals${companyId ? ' WHERE company_id = ?' : ''} ORDER BY created_at DESC LIMIT 10000`, companyId ? [companyId] : []);
}

/**
 * Interface (contract.md): opens an approved deal another module brings (a renewal). data: { companyId, customer, country?,
 * value?, currency?, protectedUntil, notes?, source }. No clash check: the customer is already the partner's. Returns the id.
 */
async function open(S, data, by = null) {
  const row = {
    company_id: data.companyId, created_by: by?.user?.id ?? null, created_by_name: data.source ? String(data.source).slice(0, 200) : null, customer_name: String(data.customer).slice(0, 200),
    customer_key: normName(data.customer), customer_domain: null, customer_country: /^[A-Z]{2}$/.test(data.country ?? '') ? data.country : null, value_amount: data.value == null ? null : Math.round(Number(data.value)),
    currency: data.currency ?? null, notes: data.notes ? String(data.notes).slice(0, 5000) : null, stage: null, status: 'approved', clash: 0, protected_until: data.protectedUntil ?? null,
    decided_at: now(), created_at: now(), updated_at: now(),
  };
  const id = await S.db.insert('deals_deals', row);
  await history(S, { id }, {}, { status: 'approved' }, by, data.source ? `Opened by ${data.source}` : 'Opened');
  await S.audit(by, 'deal.create', 'deal', id, changes({}, row));
  await S.events.emit('deal.approved', { deal: payload({ ...row, id }), by });
  return id;
}

async function history(S, deal, from, to, by, note = '') {
  await S.db.insert('deals_stage_history', {
    deal_id: deal.id, from_status: from.status ?? null, to_status: to.status ?? from.status ?? null, from_stage: from.stage ?? null, to_stage: to.stage ?? from.stage ?? null,
    by_user: by?.user?.id ?? null, at: now(), note: note ? String(note).slice(0, 500) : null,
  });
}
/** Changes a deal: the row, the history, the audit log. */
async function change(S, deal, after, by, action, note = '') {
  await S.db.update('deals_deals', deal.id, { ...after, updated_at: now() });
  if ((after.status && after.status !== deal.status) || (after.stage !== undefined && after.stage !== deal.stage)) await history(S, deal, deal, after, by, note);
  await S.audit(by, action, 'deal', deal.id, { ...changes(deal, after), ...(note ? { note } : {}) });
  return { ...deal, ...after };
}
const payload = (d) => ({ id: d.id, company_id: d.company_id, customer: { name: d.customer_name, domain: d.customer_domain, country: d.customer_country, contact_name: d.contact_name, contact_email: d.contact_email }, value: d.value_amount, currency: d.currency, status: d.status, protected_until: d.protected_until });

export const dealsModule = {
  id: 'deals',
  name: 'Deal registration',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      table('deals_deals', {
        id: 'id', company_id: 'ref!', created_by: 'ref', created_by_name: 'str:200', customer_name: 'str:200!', customer_key: 'str:200!', customer_domain: 'str:200', customer_country: 'str:2',
        country_text: 'str:100', contact_name: 'str:200', contact_email: 'str:254', value_amount: 'bigint', value_text: 'str:60', currency: 'str:10', currency_other: 'str:30',
        expected_close: 'date', notes: 'text', stage: 'str:60', stage_other: 'str:100', status: "str:20!='submitted'", clash: 'bool!', clash_note: 'str:500', reason: 'str:500',
        protected_until: 'date', reminded_at: 'time', decided_by: 'ref', decided_at: 'time', com_id: 'str:60', created_at: 'time!', updated_at: 'time!',
      }, { unique: [['com_id']], indexes: [['company_id', 'status'], ['status', 'protected_until'], ['customer_domain'], ['customer_key']] }),
      table('deals_stage_history', {
        id: 'id', deal_id: 'ref!', from_status: 'str:20', to_status: 'str:20', from_stage: 'str:60', to_stage: 'str:60', by_user: 'ref', at: 'time!', note: 'str:500',
      }, { indexes: [['deal_id']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'deals.view', label: 'See the deals of every partner', group: 'Partners' },
    { key: 'deals.decide', label: 'Approve and decline deals, mark them won or lost', group: 'Partners' },
  ]),
  roles: staffRoles({ 'deals.view': ['partner_manager', 'channel_sales', 'finance', 'readonly'], 'deals.decide': ['partner_manager', 'channel_sales'] }),
  settings: [
    { key: 'deals.protection_days', value: 90, label: 'Days an approved deal is protected', group: 'Deals', type: 'int' },
    { key: 'deals.remind_days', value: 14, label: 'Days before the protection ends to remind the partner', group: 'Deals', type: 'int' },
  ],
  lists: [
    { name: 'deal_stages', label: 'Deal stages', items: [{ code: 'qualify', label: 'Qualifying' }, { code: 'demo', label: 'Demo or trial' }, { code: 'proposal', label: 'Proposal' }, { code: 'negotiation', label: 'Negotiation' }, { code: 'other', label: 'Other' }] },
    CURRENCIES_LIST,
  ],
  templates: [
    { key: 'deals.registered', label: 'Deal registered (to the partner team)', subject: 'Deal to review: {{customer}} from {{company}}', body: '{{company}} registered a deal with {{customer}}.{{clash}}\nReview it: {{site}}/staff/deals/{{id}}\n' },
    { key: 'deals.decided', label: 'Deal approved or declined (to the partner)', subject: 'Your deal with {{customer}}: {{decision}}', body: 'Hello,\n\nYour deal registration with {{customer}} is {{decision}}.{{detail}}\nSee it: {{site}}/deals/{{id}}\n' },
    { key: 'deals.expiring', label: 'Deal protection ends soon', subject: 'Protection of your deal with {{customer}} ends on {{until}}', body: 'Hello,\n\nThe protection of your deal with {{customer}} ends on {{until}}. Update its stage or mark it won: {{site}}/deals/{{id}}\n' },
  ],
  // the interface (contract.md)
  stats, list, domainOf, open,

  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/deals', label: 'Deals', icon: 'handshake', group: 'Sell', perm: 'deals.view', order: 22 }]), ...partnerMenu(ctx, [{ href: '/deals', label: 'Deals', icon: 'handshake', group: 'Sell', what: 'deals', order: 22 }])],
  tiles: (ctx) => [
    has(ctx.user, 'deals.view') && { href: '/staff/deals', icon: 'flag', title: 'Deals', desc: 'Registrations to review, clashes, protection.' },
    ctx.partner && ['partner_admin', 'sales'].includes(ctx.partner.role) && { href: '/deals', icon: 'flag', title: 'Your deals', desc: 'Register a deal and see its protection.' },
  ].filter(Boolean),

  jobs: [{
    name: 'protection', every: 6 * 3600000,
    async run(S) {
      const day = today();
      const remind = Number(await S.settings.get('deals.remind_days')) || 14;
      const team = S.module('team');
      for (const d of await S.db.all("SELECT * FROM deals_deals WHERE status = 'approved' AND reminded_at IS NULL AND protected_until IS NOT NULL AND protected_until >= ? AND protected_until <= ?", [day, addDays(day, remind)])) {
        const to = new Set(team ? await team.emails(S, d.company_id, ['partner_admin', 'sales']) : []);
        if (d.created_by) { const u = await S.db.get('SELECT email FROM users WHERE id = ?', [d.created_by]); if (u) to.add(u.email); }
        for (const e of to) await S.mail.queue({ to: e, template: 'deals.expiring', vars: { customer: d.customer_name, until: d.protected_until, id: d.id } });
        await S.db.update('deals_deals', d.id, { reminded_at: now() });
        await S.audit(null, 'deal.reminded', 'deal', d.id, { to: [...to].length });
      }
      for (const d of await S.db.all("SELECT * FROM deals_deals WHERE status = 'approved' AND protected_until IS NOT NULL AND protected_until < ?", [day])) {
        await change(S, d, { status: 'expired' }, null, 'deal.expire', 'The protection ended');
        await S.events.emit('deal.expired', { deal: payload({ ...d, status: 'expired' }) });
      }
    },
  }],

  async importFrom(S, data, by) {
    const ids = [];
    const orgs = S.module('orgs');
    for (const d of data.deals ?? []) {
      const comId = String(d.id);
      const company = await orgs.companyByComId(S, String(d.org_id ?? ''));
      if (!company) continue;
      if (!(await S.db.get('SELECT id FROM deals_deals WHERE com_id = ?', [comId]))) {
        const country = String(d.country ?? '').trim();
        const cc = countryCode(country, countries());
        const row = {
          company_id: company.id, created_by_name: String(d.created_by ?? '').slice(0, 200) || null, customer_name: String(d.customer ?? 'Unknown').slice(0, 200), customer_key: normName(d.customer),
          customer_domain: domainOf(d.email) || null, customer_country: cc, country_text: cc ? null : country.slice(0, 100) || null, contact_name: String(d.contact ?? '').slice(0, 200) || null,
          contact_email: String(d.email ?? '').toLowerCase().slice(0, 254) || null, value_amount: num(d.value) == null ? null : Math.round(num(d.value)), value_text: d.value ? String(d.value).slice(0, 60) : null,
          notes: d.notes ?? null, status: COM_STATUS[d.status] ?? 'submitted', reason: d.reason ? String(d.reason).slice(0, 500) : null, protected_until: /^\d{4}-\d{2}-\d{2}/.test(String(d.protected_until ?? '')) ? String(d.protected_until).slice(0, 10) : null,
          clash: 0, com_id: comId, created_at: String(d.created_at ?? '').slice(0, 19).replace('T', ' ') || now(), updated_at: now(),
        };
        const id = await S.db.insert('deals_deals', row);
        await history(S, { id }, {}, { status: row.status }, by, 'Moved from oneofficeautomation.com');
        await S.audit(by, 'deal.import', 'deal', id, changes({}, row));
      }
      ids.push(comId);
    }
    return { counts: { deals: ids.length }, ids };
  },

  async companyPanels(ctx, company) {
    if (!has(ctx.user, 'deals.view')) return null;
    const s = await stats(ctx.S, company.id);
    return html`<section class="card"><h2>Deals</h2>${statTiles([['Registered', s.total], ['Open', (s.by_status.submitted ?? 0) + (s.by_status.approved ?? 0)], ['Won', s.won]])}<p><a href="/staff/deals?company=${company.id}">See the deals</a></p></section>`;
  },

  routes(r, S) {
    const db = S.db;
    const companyNames = async () => new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
    const stageLabels = async () => new Map((await S.lists.items('deal_stages', { all: true })).map((i) => [i.code, i.label]));
    const stageOf = (labels) => (d) => (d.stage === 'other' ? `Other: ${d.stage_other ?? ''}` : labels.get(d.stage) ?? d.stage ?? '');
    const valueOf = (d) => (d.value_amount != null ? `${Number(d.value_amount).toLocaleString('en')} ${d.currency === 'other' ? d.currency_other ?? '' : d.currency ?? ''}`.trim() : d.value_text ?? '');
    const csvCols = (names, labels) => [['Id', (d) => d.id], ['Partner', (d) => names.get(d.company_id)], ['Customer', (d) => d.customer_name], ['Domain', (d) => d.customer_domain], ['Country', (d) => d.customer_country ?? d.country_text],
      ['Contact', (d) => d.contact_name], ['Contact e-mail', (d) => d.contact_email], ['Value', (d) => d.value_amount ?? d.value_text], ['Currency', (d) => (d.currency === 'other' ? d.currency_other : d.currency)], ['Stage', stageOf(labels)],
      ['Status', (d) => d.status], ['Protected until', (d) => d.protected_until], ['Flagged', (d) => (Number(d.clash) ? 'yes' : '')], ['Reason', (d) => d.reason], ['Registered', (d) => d.created_at]];

    const dealView = async (ctx, d, { staff }) => {
      const hist = await db.all('SELECT h.*, u.name AS who FROM deals_stage_history h LEFT JOIN users u ON u.id = h.by_user WHERE h.deal_id = ? ORDER BY h.id', [d.id]);
      const labels = await stageLabels();
      return html`<section class="card"><h2>Deal</h2><dl class="kv"><dt>Customer</dt><dd>${d.customer_name}</dd><dt>Domain</dt><dd>${d.customer_domain ?? ''}</dd>
<dt>Country</dt><dd>${d.customer_country ? countryName(d.customer_country) : d.country_text ?? ''}</dd><dt>Contact</dt><dd>${d.contact_name ?? ''} ${d.contact_email ?? ''}</dd>
<dt>Value</dt><dd>${valueOf(d)}</dd><dt>Expected close</dt><dd>${d.expected_close ?? ''}</dd><dt>Stage</dt><dd>${stageOf(labels)(d)}</dd><dt>Status</dt><dd>${statusBadge(d.status)}</dd>
<dt>Protected until</dt><dd>${d.protected_until ?? ''}</dd>${d.reason ? html`<dt>Reason</dt><dd>${d.reason}</dd>` : ''}
${staff && Number(d.clash) ? html`<dt>Clash</dt><dd>${statusBadge('flagged')} ${d.clash_note ?? ''}</dd>` : ''}</dl>${d.notes ? html`<p>${d.notes}</p>` : ''}</section>
<section class="card"><h2>History</h2>${grid(hist, [{ label: 'When', cell: (h) => when(ctx, h.at) }, { label: 'Status', cell: (h) => (h.from_status !== h.to_status ? `${h.from_status ?? ''} → ${h.to_status}` : h.to_status ?? '') },
  { label: 'Stage', cell: (h) => (h.from_stage !== h.to_stage ? `${labels.get(h.from_stage) ?? h.from_stage ?? ''} → ${labels.get(h.to_stage) ?? h.to_stage ?? ''}` : '') }, { label: 'By', cell: (h) => h.who ?? '' }, { label: 'Note', cell: (h) => h.note ?? '' }])}</section>`;
    };
    const stageForm = async (ctx, action, d) => form(ctx, action, html`${field('Stage', await listChoice(S, 'deal_stages', 'stage', d.stage, d.stage_other))}${field('Note', input('note', '', { max: 500 }))}<p>${button('Change the stage', { kind: 'secondary' })}</p>`);
    const readStage = async (ctx, d, body) => {
      const s = await listValue(S, 'deal_stages', body, 'stage');
      if (!s.code || (s.code === d.stage && s.other === d.stage_other)) return false;
      await change(S, d, { stage: s.code, stage_other: s.other }, ctx, 'deal.stage', str(body.note, 500));
      return true;
    };
    const markWon = async (ctx, d, won, note) => {
      const after = await change(S, d, { status: won ? 'won' : 'lost' }, ctx, won ? 'deal.won' : 'deal.lost', note);
      if (won) await S.events.emit('deal.won', { deal: payload(after), by: ctx });
      else await S.events.emit('deal.lost', { deal: payload(after) });
    };

    // ---------- staff ----------
    // The deal lists (page kit, look A): search, status / partner / stage / flagged filters, sort, grouped by status,
    // numbered, paged in SQL. The partner's own list is the same with company_id fixed to their company.
    const STATUS = STATUSES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }));
    const DEAL_ORDER = { new: 'created_at DESC, id DESC', old: 'created_at, id', customer: 'customer_name, id', protected: 'protected_until, id' };
    const dealSort = { name: 'sort', label: 'Sort', options: [{ value: 'new', label: 'Newest first' }, { value: 'old', label: 'Oldest first' }, { value: 'customer', label: 'Customer' }, { value: 'protected', label: 'Protection ends first' }] };
    const dealList = async (req, { base, scope, scopeArgs, extraFilters = [], apply = () => {} }) => {
      const stageItems = await S.lists.items('deal_stages', { all: true });
      const filters = [{ name: 'status', label: 'Status', options: STATUS }, ...extraFilters, { name: 'stage', label: 'Stage', options: stageItems.map((s) => ({ value: s.code, label: s.label })) }];
      const state = listState(req.query, { filters, sort: dealSort });
      const q = str(state.q, 100).toLowerCase().replace(/[%_\\]/g, '');
      const where = [...scope]; const args = [...scopeArgs];
      if (q) { where.push('(LOWER(customer_name) LIKE ? OR LOWER(customer_domain) LIKE ? OR LOWER(contact_email) LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
      if (state.filters.stage) { where.push('stage = ?'); args.push(state.filters.stage); }
      apply(state, where, args);
      const counts = await sqlCounts(db, { from: 'deals_deals', where, params: args, col: 'status' });
      if (state.filters.status) { where.push('status = ?'); args.push(state.filters.status); }
      return { filters, state, where, args, counts, groups: [filterGroup(base, req.query, state, { label: 'Status', name: 'status', options: STATUS, counts })] };
    };
    r.get(['/staff/deals', '/staff/deals.csv'], need('deals.view'), async (req, res) => {
      const ctx = req.ctx;
      const names = await companyNames();
      const labels = await stageLabels();
      const L = await dealList(req, {
        base: '/staff/deals', scope: ['1 = 1'], scopeArgs: [],
        extraFilters: [{ name: 'company', label: 'Partner', options: [...names].map(([value, label]) => ({ value: String(value), label })) }, { name: 'flagged', label: 'Flagged', options: [{ value: '1', label: 'Flagged only' }] }],
        apply: (state, where, args) => {
          if (state.filters.company) { where.push('company_id = ?'); args.push(Number(state.filters.company)); }
          if (state.filters.flagged) where.push("clash = 1 AND status IN ('submitted', 'approved')");
        },
      });
      if (wantsCsv(req)) return sendCsv(res, 'deals', await db.all(`SELECT * FROM deals_deals WHERE ${L.where.join(' AND ')} ORDER BY ${DEAL_ORDER[L.state.sort]} LIMIT 20000`, L.args), csvCols(names, labels));
      const result = await sqlPage(db, { from: 'deals_deals', where: L.where, params: L.args, order: DEAL_ORDER[L.state.sort], state: L.state });
      render(ctx, {
        title: 'Deals', wide: true,
        body: listPage(ctx, {
          base: '/staff/deals', eyebrow: 'Sell', title: 'Deals', intro: 'Deal registrations of every partner. Flagged: another open deal has the same customer.',
          badges: [`${L.counts.submitted ?? 0} waiting for review`], actions: cell(csvLink(ctx)),
          search: { placeholder: 'Customer, domain or contact' }, filters: L.filters, sort: dealSort, state: L.state, result, groups: L.groups, groupsLabel: 'Status',
          columns: [
            { key: 'customer_name', label: 'Customer', width: 24, html: (d) => cell(html`<a href="/staff/deals/${d.id}">${d.customer_name}</a>${Number(d.clash) && OPEN.includes(d.status) ? html` ${statusBadge('flagged')}` : ''}`) },
            { key: 'company_id', label: 'Partner', width: 16, html: (d) => cell(names.get(d.company_id) ?? '') },
            { key: 'value', label: 'Value', width: 12, cls: 'num', html: (d) => cell(valueOf(d)) },
            { key: 'stage', label: 'Stage', width: 12, html: (d) => cell(stageOf(labels)(d)) },
            { key: 'status', label: 'Status', width: 10, html: (d) => cell(statusBadge(d.status)) },
            { key: 'protected_until', label: 'Protected until', width: 12, html: (d) => cell(d.protected_until ?? '') },
            { key: 'created_at', label: 'Registered', width: 10, html: (d) => cell(when(ctx, d.created_at)) },
          ],
          empty: { title: 'No deals.' },
        }),
      });
    });
    r.get('/staff/deals/:id', need('deals.view'), async (req, res) => {
      const ctx = req.ctx;
      const d = await db.get('SELECT * FROM deals_deals WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!d) return notFound(ctx);
      const names = await companyNames();
      const others = Number(d.clash) ? await clashes(S, { domain: d.customer_domain, name: d.customer_key, exceptId: d.id }) : [];
      const decide = has(ctx.user, 'deals.decide');
      render(ctx, {
        title: d.customer_name, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/deals', 'Deals'], d.customer_name], title: d.customer_name, meta: html`${statusBadge(d.status)} <a href="/staff/companies/${d.company_id}">${names.get(d.company_id) ?? ''}</a>` }),
        body: html`<div class="split"><div class="main">${await dealView(ctx, d, { staff: true })}
${others.length ? html`<section class="card"><h2>Other open deals with this customer</h2>${grid(others, [{ label: 'Deal', cell: (o) => html`<a href="/staff/deals/${o.id}">${o.customer_name}</a>` }, { label: 'Partner', cell: (o) => names.get(o.company_id) ?? '' }, { label: 'Status', cell: (o) => statusBadge(o.status) }, { label: 'Registered', cell: (o) => when(ctx, o.created_at) }])}</section>` : ''}
</div><aside class="side">${decide && d.status === 'submitted' ? html`
<section class="card"><h2>Approve</h2>${form(ctx, `/staff/deals/${d.id}/approve`, html`${field('Protected for (days)', input('days', String(await S.settings.get('deals.protection_days') ?? 90), { type: 'number', max: 4 }))}<p>${button('Approve')}</p>`)}</section>
<section class="card"><h2>Decline</h2>${form(ctx, `/staff/deals/${d.id}/decline`, html`${field('Reason (the partner sees it)', textarea('reason', '', { rows: 3, required: true, max: 500 }))}<p>${button('Decline', { kind: 'secondary' })}</p>`)}</section>` : ''}
${decide && d.status === 'approved' ? html`<section class="card"><h2>Stage</h2>${await stageForm(ctx, `/staff/deals/${d.id}/stage`, d)}</section>
<section class="card"><h2>Close</h2>${form(ctx, `/staff/deals/${d.id}/close`, html`${field('Note', input('note', '', { max: 500 }))}<p class="actions">${button('Won: make it a customer', { name: 'result', value: 'won' })} ${button('Lost', { kind: 'secondary', name: 'result', value: 'lost' })}</p>`)}</section>` : ''}
</aside></div>`,
      });
    });
    const getStaffDeal = async (req) => db.get('SELECT * FROM deals_deals WHERE id = ?', [int(req.params.id) ?? 0]);
    const tellPartner = async (d, decision, detail) => {
      const team = S.module('team');
      const to = new Set(team ? await team.emails(S, d.company_id, ['partner_admin', 'sales']) : []);
      if (d.created_by) { const u = await db.get('SELECT email FROM users WHERE id = ?', [d.created_by]); if (u) to.add(u.email); }
      for (const e of to) await S.mail.queue({ to: e, template: 'deals.decided', vars: { customer: d.customer_name, decision, detail, id: d.id } });
    };
    r.post('/staff/deals/:id/approve', need('deals.decide'), async (req, res) => {
      const ctx = req.ctx;
      const d = await getStaffDeal(req);
      if (!d || d.status !== 'submitted') return notFound(ctx);
      const days = Math.min(730, Math.max(1, int(req.body.days) ?? (Number(await S.settings.get('deals.protection_days')) || 90)));
      const after = await change(S, d, { status: 'approved', protected_until: addDays(today(), days), decided_by: ctx.user.id, decided_at: now(), reason: null }, ctx, 'deal.approve', `Protected for ${days} days`);
      await tellPartner(after, 'approved', ` It is protected until ${after.protected_until}.`);
      await S.events.emit('deal.approved', { deal: payload(after), by: ctx });
      await ctx.redirect(`/staff/deals/${d.id}`, `Approved; protected until ${after.protected_until}.`);
    });
    r.post('/staff/deals/:id/decline', need('deals.decide'), async (req, res) => {
      const ctx = req.ctx;
      const d = await getStaffDeal(req);
      if (!d || d.status !== 'submitted') return notFound(ctx);
      const reason = str(req.body.reason, 500);
      if (!reason) return ctx.redirect(`/staff/deals/${d.id}`, 'Give a reason.', 'error');
      const after = await change(S, d, { status: 'declined', reason, decided_by: ctx.user.id, decided_at: now() }, ctx, 'deal.decline', reason);
      await tellPartner(after, 'declined', ` Reason: ${reason}`);
      await S.events.emit('deal.declined', { deal: payload(after), reason });
      await ctx.redirect(`/staff/deals/${d.id}`, 'Declined.');
    });
    r.post('/staff/deals/:id/stage', need('deals.decide'), async (req, res) => {
      const ctx = req.ctx;
      const d = await getStaffDeal(req);
      if (!d || !OPEN.includes(d.status)) return notFound(ctx);
      await ctx.redirect(`/staff/deals/${d.id}`, (await readStage(ctx, d, req.body)) ? 'Stage changed.' : 'Nothing changed.');
    });
    r.post('/staff/deals/:id/close', need('deals.decide'), async (req, res) => {
      const ctx = req.ctx;
      const d = await getStaffDeal(req);
      if (!d || d.status !== 'approved') return notFound(ctx);
      await markWon(ctx, d, req.body.result === 'won', str(req.body.note, 500));
      await ctx.redirect(`/staff/deals/${d.id}`, req.body.result === 'won' ? 'Won: the customer is added.' : 'Marked lost.');
    });

    // ---------- the partner's deals ----------
    r.get(['/deals', '/deals.csv'], needPartner('deals'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const labels = await stageLabels();
      const L = await dealList(req, { base: '/deals', scope: ['company_id = ?'], scopeArgs: [p.company_id] });
      if (wantsCsv(req)) {
        const rows = await db.all(`SELECT * FROM deals_deals WHERE ${L.where.join(' AND ')} ORDER BY ${DEAL_ORDER[L.state.sort]} LIMIT 20000`, L.args);
        return sendCsv(res, 'deals', rows, csvCols(new Map([[p.company_id, p.company.name]]), labels).filter(([h]) => h !== 'Flagged'));
      }
      const s = await stats(S, p.company_id);
      const result = await sqlPage(db, { from: 'deals_deals', where: L.where, params: L.args, order: DEAL_ORDER[L.state.sort], state: L.state });
      render(ctx, {
        title: 'Deals', wide: true,
        body: listPage(ctx, {
          base: '/deals', eyebrow: 'Sell', title: 'Your deals', intro: `An approved deal is protected for ${await S.settings.get('deals.protection_days')} days.`,
          badges: [`Waiting for review: ${s.by_status.submitted ?? 0}`, `Approved: ${s.by_status.approved ?? 0}`, `Won: ${s.won}`],
          actions: cell(html`${p.company.status === 'active' ? html`<a class="btn" href="/deals/new">Register a deal</a> ` : ''}${csvLink(ctx)}`),
          search: { placeholder: 'Customer, domain or contact' }, filters: L.filters, sort: dealSort, state: L.state, result, groups: L.groups, groupsLabel: 'Status',
          columns: [
            { key: 'customer_name', label: 'Customer', width: 28, href: (d) => `/deals/${d.id}` },
            { key: 'value', label: 'Value', width: 14, cls: 'num', html: (d) => cell(valueOf(d)) },
            { key: 'stage', label: 'Stage', width: 14, html: (d) => cell(stageOf(labels)(d)) },
            { key: 'status', label: 'Status', width: 12, html: (d) => cell(statusBadge(d.status)) },
            { key: 'protected_until', label: 'Protected until', width: 12, html: (d) => cell(d.protected_until ?? '') },
            { key: 'created_at', label: 'Registered', width: 12, html: (d) => cell(when(ctx, d.created_at)) },
          ],
          empty: { title: p.company.status === 'active' ? 'No deals yet. Register your first one.' : 'You can register deals once your company is active.' },
        }),
      });
    });
    r.get('/deals/new', needPartner('deals', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      render(ctx, {
        title: 'Register a deal', hero: heroSlim({ crumbs: [['/', 'Home'], ['/deals', 'Deals'], 'Register'], title: 'Register a deal', lead: 'The partner team checks it and answers by e-mail.' }),
        body: html`<section class="card">${form(ctx, '/deals/new', html`<div class="row">${field('Customer (company name)', input('customer', '', { required: true }))} ${field('Customer website or e-mail domain', input('domain', '', { max: 200, placeholder: 'example.com' }))}</div>
<div class="row">${field('Country', countrySelect('country', ''))} ${field('Contact name', input('contact_name', ''))} ${field('Contact e-mail', input('contact_email', '', { type: 'email', max: 254 }))}</div>
<div class="row">${field('Value (estimate)', input('value', '', { max: 30, placeholder: '25000' }))} ${field('Currency', await listChoice(S, 'currencies', 'currency', 'USD'))} ${field('Expected close', input('expected_close', '', { type: 'date', max: 10 }))}</div>
${field('Stage', await listChoice(S, 'deal_stages', 'stage', 'qualify'))}
${field('Notes', textarea('notes', '', { rows: 4, max: 5000 }))}<p>${button('Register the deal')}</p>`)}</section>`,
      });
    });
    r.post('/deals/new', needPartner('deals', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const b = req.body;
      const customer = str(b.customer, 200);
      const contactEmail = str(b.contact_email, 254).toLowerCase();
      if (!customer) return ctx.redirect('/deals/new', 'Give the customer.', 'error');
      if (contactEmail && !validEmail(contactEmail)) return ctx.redirect('/deals/new', 'The contact e-mail is not valid.', 'error');
      const domain = domainOf(b.domain) || domainOf(contactEmail);
      const cur = await listValue(S, 'currencies', b, 'currency');
      const stage = await listValue(S, 'deal_stages', b, 'stage');
      const value = num(b.value);
      const close = /^\d{4}-\d{2}-\d{2}$/.test(String(b.expected_close ?? '')) ? b.expected_close : null;
      const others = await clashes(S, { domain, name: normName(customer) });
      const row = {
        company_id: p.company_id, created_by: ctx.user.id, created_by_name: ctx.user.name, customer_name: customer, customer_key: normName(customer), customer_domain: domain || null,
        customer_country: countries().some((c) => c.value === b.country) ? b.country : null, contact_name: str(b.contact_name, 200) || null, contact_email: contactEmail || null,
        value_amount: value == null ? null : Math.round(value), value_text: str(b.value, 60) || null, currency: cur.code, currency_other: cur.other, expected_close: close,
        notes: str(b.notes, 5000) || null, stage: stage.code, stage_other: stage.other, status: 'submitted', clash: others.length ? 1 : 0,
        clash_note: others.length ? `Same customer as open deal(s) ${others.map((o) => `#${o.id}`).join(', ')}` : null, created_at: now(), updated_at: now(),
      };
      const id = await db.insert('deals_deals', row);
      await history(S, { id }, {}, { status: 'submitted', stage: row.stage }, ctx, 'Registered');
      await ctx.audit('deal.register', 'deal', id, changes({}, row));
      for (const o of others) if (!Number(o.clash)) { await db.update('deals_deals', o.id, { clash: 1, clash_note: `Same customer as deal #${id}` }); await ctx.audit('deal.flag', 'deal', o.id, changes({ clash: 0 }, { clash: 1 })); }
      for (const to of await staffWith(S, 'deals.decide')) await S.mail.queue({ to, template: 'deals.registered', vars: { company: p.company.name, customer, id, clash: others.length ? ' It is flagged: another open deal has the same customer.' : '' } });
      await S.events.emit('deal.registered', { deal: payload({ ...row, id }), flagged: others.length > 0 });
      await ctx.redirect(`/deals/${id}`, 'Deal registered. The partner team checks it.');
    });
    const ownDeal = async (ctx, id) => db.get('SELECT * FROM deals_deals WHERE id = ? AND company_id = ?', [int(id) ?? 0, ctx.partner.company_id]);
    r.get('/deals/:id', needPartner('deals'), async (req, res) => {
      const ctx = req.ctx;
      const d = await ownDeal(ctx, req.params.id);
      if (!d) return notFound(ctx);
      render(ctx, {
        title: d.customer_name, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/deals', 'Deals'], d.customer_name], title: d.customer_name, meta: statusBadge(d.status) }),
        body: html`<div class="split"><div class="main">${await dealView(ctx, d, { staff: false })}</div><aside class="side">
${d.status === 'submitted' ? html`<section class="card"><p>The partner team checks this deal.</p></section>` : ''}
${d.status === 'approved' ? html`<section class="card"><h2>Stage</h2>${await stageForm(ctx, `/deals/${d.id}/stage`, d)}</section>
<section class="card"><h2>Close</h2>${form(ctx, `/deals/${d.id}/close`, html`${field('Note', input('note', '', { max: 500 }))}<p class="actions">${button('Won', { name: 'result', value: 'won' })} ${button('Lost', { kind: 'secondary', name: 'result', value: 'lost' })}</p>`)}</section>` : ''}
</aside></div>`,
      });
    });
    r.post('/deals/:id/stage', needPartner('deals'), async (req, res) => {
      const ctx = req.ctx;
      const d = await ownDeal(ctx, req.params.id);
      if (!d || d.status !== 'approved') return notFound(ctx);
      await ctx.redirect(`/deals/${d.id}`, (await readStage(ctx, d, req.body)) ? 'Stage changed.' : 'Nothing changed.');
    });
    r.post('/deals/:id/close', needPartner('deals'), async (req, res) => {
      const ctx = req.ctx;
      const d = await ownDeal(ctx, req.params.id);
      if (!d || d.status !== 'approved') return notFound(ctx);
      await markWon(ctx, d, req.body.result === 'won', str(req.body.note, 500));
      await ctx.redirect(`/deals/${d.id}`, req.body.result === 'won' ? 'Well done: the customer is added to your customers.' : 'Marked lost.');
    });
  },
};

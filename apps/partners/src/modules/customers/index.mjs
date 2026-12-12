// customers: the end customers each partner looks after (plan 5.2 #5). A won deal adds its customer (event deal.won); a
// partner may also add one by hand. The licence summary of a partner's customers comes from licenses.
// (GET /api/service/partner-customers, API 3.1, key SERVICE_KEY_LICENSES), kept for 10 minutes; without the key the page
// says it is not connected.
import { html, field, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, input, button, table as grid, when, heroSlim, countryName, countrySelect, countries } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { listState, sqlPage, sqlCounts, filterGroup, listPage, cell } from '../../lib/listpage.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu, partnerCan } from '../../lib/people.mjs';
import { wantsCsv, callService } from '../../lib/web.mjs';
import { csvLink, filters } from '../../lib/look.mjs';

const CACHE_MS = 10 * 60000;
const key = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200);

/** Interface (contract.md): a company's customers. */
async function list(S, companyId) {
  return S.db.all(`SELECT * FROM customers_links${companyId ? ' WHERE company_id = ?' : ''} ORDER BY name`, companyId ? [companyId] : []);
}
async function count(S, companyId) { return Number((await S.db.get(`SELECT COUNT(*) AS n FROM customers_links${companyId ? ' WHERE company_id = ?' : ''}`, companyId ? [companyId] : [])).n); }

/** Interface: licence summaries of a partner's customers from licenses.: { connected, customers?, problem?, at }. */
function licenceReader() {
  const cache = new Map();
  return async function licences(S, code) {
    const k = S.config.serviceKeys?.licenses;
    if (!k) return { connected: false, problem: 'Not connected to the licenses portal.' };
    const hit = cache.get(code);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
    const got = await callService(S, `${S.config.links.licenses}/api/service/partner-customers?partner=${encodeURIComponent(code)}`, { key: k });
    const data = got.status === 200 && Array.isArray(got.body?.customers)
      ? { connected: true, customers: got.body.customers, at: new Date().toISOString() }
      : { connected: true, customers: null, problem: `The licenses portal did not answer (${got.status || got.error}).` };
    if (data.customers) cache.set(code, { at: Date.now(), data });
    return data;
  };
}

export function createCustomersModule() {
  const licences = licenceReader();
  return {
    id: 'customers',
    name: 'Partner customers',
    depends: ['orgs'],
    migrations: [{
      id: '001',
      tables: [table('customers_links', {
        id: 'id', company_id: 'ref!', name: 'str:200!', name_key: 'str:200!', domain: 'str:200', country: 'str:2', contact_name: 'str:200', contact_email: 'str:254',
        source: "str:20!='manual'", deal_id: 'ref', notes: 'str:500', created_by: 'ref', created_at: 'time!', updated_at: 'time!',
      }, { unique: [['deal_id']], indexes: [['company_id', 'name_key'], ['domain']] })],
    }],
    permissions: staffPermissions([{ key: 'customers.view', label: 'See the customers of every partner', group: 'Partners' }]),
    roles: staffRoles({ 'customers.view': ['partner_manager', 'channel_sales', 'finance', 'readonly'] }),
    // the interface (contract.md)
    list, count, licences,

    menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/customers', label: 'Customers', icon: 'grid', group: 'Sell', perm: 'customers.view', order: 23 }]), ...partnerMenu(ctx, [{ href: '/customers', label: 'Customers', icon: 'grid', group: 'Sell', what: 'customers', order: 23 }])],
    tiles: (ctx) => [
      has(ctx.user, 'customers.view') && { href: '/staff/customers', icon: 'user', title: 'Customers', desc: 'The end customers of every partner.' },
      ctx.partner && partnerCan(ctx.partner, 'customers') && { href: '/customers', icon: 'user', title: 'Your customers', desc: 'Customers you look after, and their licences.' },
    ].filter(Boolean),

    listen(S, on) {
      on('deal.won', async ({ deal, by }) => {
        if (!deal?.id || (await S.db.get('SELECT id FROM customers_links WHERE deal_id = ?', [deal.id]))) return;
        const c = deal.customer ?? {};
        const same = await S.db.get('SELECT * FROM customers_links WHERE company_id = ? AND (name_key = ? OR (domain IS NOT NULL AND domain = ?))', [deal.company_id, key(c.name), c.domain || '-']);
        if (same) {
          if (!same.deal_id) { await S.db.update('customers_links', same.id, { deal_id: deal.id, updated_at: now() }); await S.audit(by ?? null, 'customer.link_deal', 'customer', same.id, changes({ deal_id: null }, { deal_id: deal.id })); }
          return;
        }
        const row = { company_id: deal.company_id, name: String(c.name ?? 'Customer').slice(0, 200), name_key: key(c.name), domain: c.domain || null, country: c.country || null, contact_name: c.contact_name || null, contact_email: c.contact_email || null, source: 'deal', deal_id: deal.id, created_by: by?.user?.id ?? null, created_at: now(), updated_at: now() };
        const id = await S.db.insert('customers_links', row);
        await S.audit(by ?? null, 'customer.create', 'customer', id, changes({}, row));
        await S.events.emit('customer.added', { customer_id: id, company_id: deal.company_id, deal_id: deal.id });
      });
    },

    async companyPanels(ctx, company) {
      if (!has(ctx.user, 'customers.view')) return null;
      const rows = await list(ctx.S, company.id);
      return html`<section class="card"><h2>Customers (${rows.length})</h2>${grid(rows.slice(0, 20), [{ label: 'Customer', cell: (c) => c.name }, { label: 'Country', cell: (c) => countryName(c.country) }, { label: 'From', cell: (c) => c.source }])}${rows.length > 20 ? html`<p><a href="/staff/customers?company=${company.id}">All ${rows.length}</a></p>` : ''}</section>`;
    },

    routes(r, S) {
      const db = S.db;
      const cols = (names) => [['Partner', (c) => names.get(c.company_id)], ['Customer', (c) => c.name], ['Domain', (c) => c.domain], ['Country', (c) => c.country], ['Contact', (c) => c.contact_name], ['Contact e-mail', (c) => c.contact_email], ['From', (c) => c.source], ['Deal', (c) => c.deal_id], ['Added', (c) => c.created_at]];
      const licenceTable = (ctx, lic) => {
        if (!lic.connected) return html`<p class="notice">${lic.problem} Licence numbers show here once it is connected.</p>`;
        if (!lic.customers) return html`<p class="notice">${lic.problem}</p>`;
        return grid(lic.customers, [
          { label: 'Customer', cell: (c) => c.name }, { label: 'Country', cell: (c) => countryName(c.country) },
          { label: 'Active', cell: (c) => c.licences?.active ?? 0, num: true }, { label: 'Ending in 30 days', cell: (c) => c.licences?.expiring_30 ?? 0, num: true },
          { label: 'Expired', cell: (c) => c.licences?.expired ?? 0, num: true }, { label: 'Next end date', cell: (c) => c.next_expiry ?? '' },
        ], { empty: 'No licences for your customers yet.' });
      };

      // The lists (page kit, look A): search, partner / country / source filters, sort, grouped by source (or partner),
      // numbered, paged in SQL. The partner's list is the same with company_id fixed to their company.
      const SOURCE_LABEL = (s) => (s === 'manual' ? 'Added by hand' : s === 'deal' ? 'Won deal' : String(s ?? '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()));
      const CUST_ORDER = { name: 'name, id', new: 'created_at DESC, id DESC', country: 'country, name, id' };
      const custSort = { name: 'sort', label: 'Sort', options: [{ value: 'name', label: 'Name' }, { value: 'new', label: 'Newest first' }, { value: 'country', label: 'Country' }] };
      const custList = async (req, { base, scope, scopeArgs, extraFilters = [], apply = () => {} }) => {
        const sw = scope.join(' AND ');
        const sources = (await db.all(`SELECT DISTINCT source AS v FROM customers_links WHERE ${sw} AND source IS NOT NULL ORDER BY source`, scopeArgs)).map((x) => x.v);
        const cc = (await db.all(`SELECT DISTINCT country AS v FROM customers_links WHERE ${sw} AND country IS NOT NULL AND country <> '' ORDER BY country`, scopeArgs)).map((x) => x.v);
        const SOURCES = sources.map((s) => ({ value: s, label: SOURCE_LABEL(s) }));
        const filters = [{ name: 'source', label: 'From', options: SOURCES }, ...extraFilters, { name: 'country', label: 'Country', options: cc.map((c) => ({ value: c, label: countryName(c) || c })) }];
        const state = listState(req.query, { filters, sort: custSort });
        const q = str(state.q, 100).toLowerCase().replace(/[%_\\]/g, '');
        const where = [...scope]; const args = [...scopeArgs];
        if (q) { where.push('(name_key LIKE ? OR domain LIKE ? OR LOWER(contact_email) LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
        if (state.filters.country) { where.push('country = ?'); args.push(state.filters.country); }
        apply(state, where, args);
        const counts = await sqlCounts(db, { from: 'customers_links', where, params: args, col: 'source' });
        if (state.filters.source) { where.push('source = ?'); args.push(state.filters.source); }
        const result = await sqlPage(db, { from: 'customers_links', where, params: args, order: CUST_ORDER[state.sort], state });
        return { filters, state, where, args, result, groups: [filterGroup(base, req.query, state, { label: 'From', name: 'source', options: SOURCES, counts })] };
      };

      r.get(['/staff/customers', '/staff/customers.csv'], need('customers.view'), async (req, res) => {
        const ctx = req.ctx;
        const names = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
        const L = await custList(req, {
          base: '/staff/customers', scope: ['1 = 1'], scopeArgs: [],
          extraFilters: [{ name: 'company', label: 'Partner', options: [...names].map(([value, label]) => ({ value: String(value), label })) }],
          apply: (state, where, args) => { if (state.filters.company) { where.push('company_id = ?'); args.push(Number(state.filters.company)); } },
        });
        if (wantsCsv(req)) return sendCsv(res, 'partner-customers', await db.all(`SELECT * FROM customers_links WHERE ${L.where.join(' AND ')} ORDER BY ${CUST_ORDER[L.state.sort]} LIMIT 20000`, L.args), cols(names));
        render(ctx, {
          title: 'Customers', wide: true,
          body: listPage(ctx, {
            base: '/staff/customers', eyebrow: 'Sell', title: 'Partner customers', intro: 'The end customers each partner looks after.', actions: cell(csvLink(ctx)),
            search: { placeholder: 'Customer, domain or contact e-mail' }, filters: L.filters, sort: custSort, state: L.state, result: L.result, groups: L.groups, groupsLabel: 'From',
            columns: [
              { key: 'name', label: 'Customer', width: 28, html: (c) => cell(html`${c.name} <span class="muted small">${c.domain ?? ''}</span>`) },
              { key: 'company_id', label: 'Partner', width: 20, html: (c) => cell(html`<a href="/staff/companies/${c.company_id}">${names.get(c.company_id) ?? ''}</a>`) },
              { key: 'country', label: 'Country', width: 14, html: (c) => cell(countryName(c.country)) },
              { key: 'source', label: 'From', width: 12, html: (c) => cell(c.deal_id ? html`<a href="/staff/deals/${c.deal_id}">deal</a>` : c.source) },
              { key: 'created_at', label: 'Added', width: 12, html: (c) => cell(when(ctx, c.created_at)) },
            ],
            empty: { title: 'No customers yet.' },
          }),
        });
      });

      r.get(['/customers', '/customers.csv'], needPartner('customers'), async (req, res) => {
        const ctx = req.ctx;
        const p = ctx.partner;
        const L = await custList(req, { base: '/customers', scope: ['company_id = ?'], scopeArgs: [p.company_id] });
        if (wantsCsv(req)) {
          const rows = await db.all(`SELECT * FROM customers_links WHERE ${L.where.join(' AND ')} ORDER BY ${CUST_ORDER[L.state.sort]} LIMIT 20000`, L.args);
          return sendCsv(res, 'customers', rows, cols(new Map([[p.company_id, p.company.name]])).slice(1));
        }
        const lic = await licences(S, p.company.code);
        const list = listPage(ctx, {
          base: '/customers', eyebrow: 'Sell', title: 'Your customers', intro: 'Customers come from your won deals, or add one here.', actions: cell(csvLink(ctx)),
          search: { placeholder: 'Customer, domain or contact e-mail' }, filters: L.filters, sort: custSort, state: L.state, result: L.result, groups: L.groups, groupsLabel: 'From',
          columns: [
            { key: 'name', label: 'Customer', width: 26, html: (c) => cell(html`${c.name} <span class="muted small">${c.domain ?? ''}</span>`) },
            { key: 'country', label: 'Country', width: 14, html: (c) => cell(countryName(c.country)) },
            { key: 'contact', label: 'Contact', width: 26, cls: 'wrap', html: (c) => cell(html`${c.contact_name ?? ''} <span class="muted small">${c.contact_email ?? ''}</span>`) },
            { key: 'source', label: 'From', width: 12, html: (c) => cell(c.deal_id ? html`<a href="/deals/${c.deal_id}">won deal</a>` : 'added by hand') },
            { key: 'act', label: 'Action', width: 10, html: (c) => (partnerCan(p, 'deals') && c.source === 'manual' ? cell(form(ctx, `/customers/${c.id}/delete`, button('Remove', { kind: 'secondary small' }), { cls: 'inline' })) : '') },
          ],
          empty: { title: 'No customers yet.' },
        });
        render(ctx, {
          title: 'Customers', wide: true,
          body: html`${list}
<section class="card"><h2>Licences</h2>${licenceTable(ctx, lic)}</section>
${partnerCan(p, 'deals') ? html`<section class="card"><h2>Add a customer</h2>${form(ctx, '/customers', html`<div class="row">${field('Customer', input('name', '', { required: true }))} ${field('Website or domain', input('domain', '', { max: 200 }))} ${field('Country', countrySelect('country', ''))}</div>
<div class="row">${field('Contact name', input('contact_name', ''))} ${field('Contact e-mail', input('contact_email', '', { type: 'email', max: 254 }))}</div><p>${button('Add')}</p>`)}</section>` : ''}`,
        });
      });
      r.post('/customers', needPartner('deals'), async (req, res) => {
        const ctx = req.ctx;
        const b = req.body;
        const name = str(b.name, 200);
        const email = str(b.contact_email, 254).toLowerCase();
        if (!name) return ctx.redirect('/customers', 'Give the customer.', 'error');
        if (email && !validEmail(email)) return ctx.redirect('/customers', 'The contact e-mail is not valid.', 'error');
        if (await db.get('SELECT id FROM customers_links WHERE company_id = ? AND name_key = ?', [ctx.partner.company_id, key(name)])) return ctx.redirect('/customers', 'You have this customer already.', 'error');
        const domain = S.module('deals')?.domainOf?.(b.domain) ?? (str(b.domain, 200).toLowerCase() || null);
        const row = { company_id: ctx.partner.company_id, name, name_key: key(name), domain: domain || null, country: countries().some((c) => c.value === b.country) ? b.country : null, contact_name: str(b.contact_name, 200) || null, contact_email: email || null, source: 'manual', created_by: ctx.user.id, created_at: now(), updated_at: now() };
        const id = await db.insert('customers_links', row);
        await ctx.audit('customer.create', 'customer', id, changes({}, row));
        await S.events.emit('customer.added', { customer_id: id, company_id: row.company_id, deal_id: null });
        await ctx.redirect('/customers', 'Customer added.');
      });
      r.post('/customers/:id/delete', needPartner('deals'), async (req, res) => {
        const ctx = req.ctx;
        const c = await db.get("SELECT * FROM customers_links WHERE id = ? AND company_id = ? AND source = 'manual'", [int(req.params.id) ?? 0, ctx.partner.company_id]);
        if (!c) return notFound(ctx);
        await db.run('DELETE FROM customers_links WHERE id = ?', [c.id]);
        await ctx.audit('customer.delete', 'customer', c.id, changes(c, {}));
        await ctx.redirect('/customers', 'Customer removed.');
      });
    },
  };
}
export const customersModule = createCustomersModule();

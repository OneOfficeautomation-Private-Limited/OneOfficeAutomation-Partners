// finder: the public partner finder (design: partners portal, addition 7). Anyone, signed in or not, finds a partner by
// region, country, industry, skill and level at /find; .com can read the same list from GET /api/finder. A partner is
// listed only when it chose to be (its partner admin opts in), it is active and in the directory (orgs' listed flag),
// its level is in finder.levels, and staff have not hidden it. Built on the directory: the logo is the directory's.
import { html, field, select, raw } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, heroSlim, checkbox, countryName, countries } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, parseJson, many, listChecks, urlOk } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters } from '../../lib/look.mjs';

const shape = (p) => (p ? { ...p, industries: parseJson(p.industries, []), products: parseJson(p.products, []), opted_in: Number(p.opted_in) === 1, hidden: Number(p.hidden) === 1 } : null);

/** Interface (contract.md): a company's finder profile { listed, products, industries, headline } or null. */
async function profile(S, companyId) {
  return shape(await S.db.get('SELECT * FROM finder_profiles WHERE company_id = ?', [companyId]));
}

/** Every partner the public may see, with its profile, filtered. Exported for tests. */
export async function listed(S, { region, country, industry, skill, level } = {}) {
  const levels = await S.settings.get('finder.levels');
  const allowed = Array.isArray(levels) ? levels : ['certified', 'strategic'];
  const profiles = new Map((await S.db.all('SELECT * FROM finder_profiles WHERE opted_in = 1 AND hidden = 0')).map((p) => [Number(p.company_id), shape(p)]));
  const order = (await S.lists.items('partner_levels')).map((l) => l.code);
  return (await S.module('orgs').companies(S, { status: 'active' }))
    .filter((c) => c.listed && allowed.includes(c.level) && profiles.has(c.id))
    .map((c) => ({ company: c, profile: profiles.get(c.id) }))
    .filter(({ company: c, profile: p }) => (!region || c.regions.includes(region)) && (!country || c.countries.includes(country)) && (!industry || p.industries.includes(industry)) && (!skill || p.products.includes(skill)) && (!level || c.level === level))
    .sort((a, b) => order.indexOf(b.company.level) - order.indexOf(a.company.level) || a.company.name.localeCompare(b.company.name));
}

export const finderModule = {
  id: 'finder',
  name: 'Partner finder',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [table('finder_profiles', {
      id: 'id', company_id: 'ref!', opted_in: 'bool!', headline: 'str:200', industries: 'json', products: 'json', contact_url: 'str:300', hidden: 'bool!', hidden_reason: 'str:300', updated_by: 'ref', updated_at: 'time!',
    }, { unique: [['company_id']] })],
  }],
  permissions: staffPermissions([
    { key: 'finder.view', label: 'See every partner finder listing', group: 'Partners' },
    { key: 'finder.manage', label: 'Hide or show a partner finder listing', group: 'Partners' },
  ]),
  roles: staffRoles({ 'finder.view': ['partner_manager', 'channel_sales', 'readonly'], 'finder.manage': ['partner_manager'] }),
  settings: [{ key: 'finder.levels', value: ['certified', 'strategic'], label: 'Level codes that may be listed in the partner finder', group: 'Partner finder', type: 'json' }],
  lists: [
    { name: 'finder_industries', label: 'Industries (partner finder)', items: [{ code: 'banking', label: 'Banking and finance' }, { code: 'insurance', label: 'Insurance' }, { code: 'health', label: 'Healthcare' }, { code: 'manufacturing', label: 'Manufacturing' }, { code: 'retail', label: 'Retail' }, { code: 'public', label: 'Public sector' }, { code: 'other', label: 'Other' }] },
    { name: 'finder_skills', label: 'Skills (partner finder and leads)', items: [{ code: 'platform', label: 'Automation platform' }, { code: 'studio', label: 'Designer' }, { code: 'implementation', label: 'Implementation' }, { code: 'training', label: 'Training' }, { code: 'support', label: 'Support and managed services' }] },
  ],
  profile,
  menu: (ctx) => [{ href: '/find', label: 'Find a partner', icon: 'globe', group: 'Partners', public: true, order: 90 }, ...staffMenu(ctx, [{ href: '/staff/finder', label: 'Partner finder', icon: 'globe', group: 'Grow', perm: 'finder.view', order: 36 }]), ...partnerMenu(ctx, [{ href: '/finder', label: 'Your listing', icon: 'globe', group: 'Company', what: 'finder', order: 15 }])],
  tiles: (ctx) => [
    has(ctx.user, 'finder.view') && { href: '/staff/finder', icon: 'globe', title: 'Partner finder', desc: 'Who is listed publicly, and hiding a listing.' },
    ctx.partner?.role === 'partner_admin' && { href: '/finder', icon: 'globe', title: 'Your public listing', desc: 'Choose whether customers can find you, and what they see.' },
  ].filter(Boolean),

  routes(r, S) {
    const db = S.db;
    const labelMap = async (list) => new Map((await S.lists.items(list, { all: true })).map((i) => [i.code, i.label]));
    const opts = async (list, empty) => [{ value: '', label: empty }, ...(await S.lists.items(list)).map((i) => ({ value: i.code, label: i.label }))];
    const readQuery = async (q) => {
      const known = async (list, v) => ((await S.lists.items(list)).some((i) => i.code === v) ? v : '');
      return { region: await known('partner_regions', q.region), country: countries().some((c) => c.value === q.country) ? q.country : '', industry: await known('finder_industries', q.industry), skill: await known('finder_skills', q.skill), level: await known('partner_levels', q.level) };
    };
    const logo = (c) => (c.logo_file_id ? `/api/directory/${c.code}/logo` : null);
    const website = (c, p) => p.contact_url || c.website || '';

    // ---------- public ----------
    r.get('/find', async (req, res) => {
      const ctx = req.ctx;
      const q = await readQuery(req.query);
      const rows = await listed(S, q);
      const [ind, sk, lv] = [await labelMap('finder_industries'), await labelMap('finder_skills'), await labelMap('partner_levels')];
      const cc = [...new Set((await listed(S)).flatMap((x) => x.company.countries))].map((v) => ({ value: v, label: countryName(v) })).sort((a, b) => a.label.localeCompare(b.label));
      render(ctx, {
        title: 'Find a partner', wide: true,
        hero: heroSlim({ title: 'Find a partner', lead: 'Certified partners who sell, set up and support ONEOFFICEAUTOMATION near you.' }),
        body: html`${filters('/find', html`${select('region', await opts('partner_regions', 'Any region'), q.region)} ${select('country', [{ value: '', label: 'Any country' }, ...cc], q.country)} ${select('industry', await opts('finder_industries', 'Any industry'), q.industry)} ${select('skill', await opts('finder_skills', 'Any skill'), q.skill)} ${select('level', await opts('partner_levels', 'Any level'), q.level)}`)}
<section class="card"><p class="muted">${rows.length} ${rows.length === 1 ? 'partner' : 'partners'}</p>${grid(rows, [{ label: 'Partner', cell: ({ company: c, profile: p }) => html`${logo(c) ? html`<img src="${logo(c)}" alt="" width="40" height="40" loading="lazy"> ` : ''}<a href="/find/${c.code}"><strong>${c.name}</strong></a>${p.headline ? html`<br>${p.headline}` : ''}
<br><span class="muted small">${c.countries.map(countryName).join(', ')}${p.products.length ? ` · ${p.products.map((x) => sk.get(x) ?? x).join(', ')}` : ''}${p.industries.length ? ` · ${p.industries.map((x) => ind.get(x) ?? x).join(', ')}` : ''}</span>` },
  { label: 'Level', cell: ({ company: c }) => lv.get(c.level) ?? c.level }], { empty: 'No partner matches. Try fewer filters.' })}</section>`,
      });
    });
    r.get('/find/:code', async (req, res) => {
      const ctx = req.ctx;
      const x = (await listed(S)).find((y) => y.company.code === str(req.params.code, 60));
      if (!x) return notFound(ctx);
      const { company: c, profile: p } = x;
      const [ind, sk, lv] = [await labelMap('finder_industries'), await labelMap('finder_skills'), await labelMap('partner_levels')];
      const site = website(c, p);
      render(ctx, {
        title: c.name,
        hero: heroSlim({ crumbs: [['/find', 'Find a partner'], c.name], title: c.name, lead: p.headline ?? '' }),
        body: html`<section class="card">${logo(c) ? html`<p><img src="${logo(c)}" alt="${c.name} logo" width="96" height="96"></p>` : ''}${c.about ? html`<p>${c.about}</p>` : ''}
<dl><dt>Level</dt><dd>${lv.get(c.level) ?? c.level}</dd><dt>Countries</dt><dd>${c.countries.map(countryName).join(', ')}</dd><dt>Skills</dt><dd>${p.products.map((y) => sk.get(y) ?? y).join(', ')}</dd><dt>Industries</dt><dd>${p.industries.map((y) => ind.get(y) ?? y).join(', ')}</dd></dl>
${site ? html`<p><a class="btn" href="${site}" rel="noopener nofollow">Contact ${c.name}</a></p>` : ''}</section>`,
      });
    });
    r.get('/api/finder', async (req, res) => {
      const q = await readQuery(req.query);
      const base = S.config.baseUrl;
      res.set('Cache-Control', 'public, max-age=600').json({
        partners: (await listed(S, q)).map(({ company: c, profile: p }) => ({ code: c.code, name: c.name, level: c.level, countries: c.countries, regions: c.regions, headline: p.headline ?? '', industries: p.industries, skills: p.products, website: website(c, p), logo: logo(c) ? `${base}${logo(c)}` : null, page: `${base}/find/${c.code}` })),
      });
    });

    // ---------- partner admin ----------
    r.get('/finder', needPartner('finder'), async (req, res) => {
      const ctx = req.ctx;
      const c = ctx.partner.company;
      const p = await profile(S, c.id) ?? { opted_in: false, industries: [], products: [] };
      const levels = await S.settings.get('finder.levels');
      const why = !c.listed ? 'The partner team has taken your company out of the directory.' : !(Array.isArray(levels) ? levels : []).includes(c.level) ? 'Your level is not yet one that is listed.' : c.status !== 'active' ? 'Your company is not active yet.' : p.hidden ? `The partner team hid your listing${p.hidden_reason ? `: ${p.hidden_reason}` : ''}.` : null;
      render(ctx, {
        title: 'Your listing', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Your listing'], title: 'Your public listing', lead: 'Customers find partners at /find. You choose whether you are listed and what it says.' }),
        body: html`<section class="card"><p>${p.opted_in && !why ? html`${statusBadge('listed')} <a href="/find/${c.code}">See your listing</a>` : html`${statusBadge('not listed')} ${why ?? (p.opted_in ? '' : 'You have not chosen to be listed.')}`}</p>
${form(ctx, '/finder', html`${checkbox('opted_in', p.opted_in, 'List us in the public partner finder')}${field('One line about you', input('headline', p.headline ?? '', { max: 200 }))}
${field('Skills', await listChecks(S, 'finder_skills', 'products', p.products))}${field('Industries', await listChecks(S, 'finder_industries', 'industries', p.industries))}
${field('Contact page (https://…)', input('contact_url', p.contact_url ?? '', { type: 'url', max: 300 }), 'Empty: your website from the company profile.')}<p>${button('Save')}</p>`)}</section>`,
      });
    });
    r.post('/finder', needPartner('finder'), async (req, res) => {
      const ctx = req.ctx;
      const c = ctx.partner.company;
      const b = req.body;
      const codes = async (list) => (await S.lists.items(list)).map((i) => i.code);
      const url = str(b.contact_url, 300);
      if (!urlOk(url)) return ctx.redirect('/finder', 'The contact page must start with https://.', 'error');
      const row = { opted_in: checked(b.opted_in) ? 1 : 0, headline: str(b.headline, 200) || null, industries: '[]', products: '[]', contact_url: url || null, updated_by: ctx.user.id, updated_at: now() };
      const inds = await codes('finder_industries'); const sks = await codes('finder_skills');
      row.industries = JSON.stringify(many(b.industries).filter((x) => inds.includes(x)));
      row.products = JSON.stringify(many(b.products).filter((x) => sks.includes(x)));
      const had = await db.get('SELECT * FROM finder_profiles WHERE company_id = ?', [c.id]);
      if (had) await db.update('finder_profiles', had.id, row);
      const id = had?.id ?? await db.insert('finder_profiles', { company_id: c.id, hidden: 0, ...row });
      await ctx.audit('finder.update', 'finder', id, changes(had ?? {}, row));
      await ctx.redirect('/finder', 'Saved.');
    });

    // ---------- staff ----------
    r.get(['/staff/finder', '/staff/finder.csv'], need('finder.view'), async (req, res) => {
      const ctx = req.ctx;
      const all = await S.module('orgs').companies(S);
      const names = new Map(all.map((c) => [c.id, c]));
      const rows = (await db.all('SELECT * FROM finder_profiles ORDER BY company_id')).map(shape);
      const shown = new Set((await listed(S)).map((x) => x.company.id));
      const state = (p) => (shown.has(Number(p.company_id)) ? 'listed' : p.hidden ? 'hidden' : p.opted_in ? 'not listed' : 'opted out');
      if (wantsCsv(req)) return sendCsv(res, 'partner-finder', rows, [['Company', (p) => names.get(Number(p.company_id))?.name], ['State', state], ['Headline', (p) => p.headline], ['Skills', (p) => p.products.join(' ')], ['Industries', (p) => p.industries.join(' ')], ['Hidden reason', (p) => p.hidden_reason]]);
      const manage = has(ctx.user, 'finder.manage');
      render(ctx, {
        title: 'Partner finder', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Partner finder'], title: 'Partner finder', lead: html`${shown.size} partners listed at <a href="/find">/find</a>. A partner is listed when it opts in, is active and in the directory, at a listed level, and not hidden.` }),
        body: html`<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Listing', cell: (p) => html`<strong>${names.get(Number(p.company_id))?.name ?? ''}</strong>${p.headline ? html`<br><span class="muted small">${p.headline}</span>` : ''}${p.hidden_reason ? html`<br><span class="small">Hidden: ${p.hidden_reason}</span>` : ''}
${manage ? html`<div>${form(ctx, `/staff/finder/${p.company_id}`, p.hidden ? html`<input type="hidden" name="hidden" value="0">${button('Show', { kind: 'secondary small' })}` : html`<input type="hidden" name="hidden" value="1">${input('reason', '', { max: 300, placeholder: 'Reason' })} ${button('Hide', { kind: 'secondary small' })}`, { cls: 'inline' })}</div>` : ''}` },
  { label: 'State', cell: (p) => statusBadge(state(p)) }], { empty: 'No partner has a listing yet.' })}</section>`,
      });
    });
    r.post('/staff/finder/:id', need('finder.manage'), async (req, res) => {
      const ctx = req.ctx;
      const p = await db.get('SELECT * FROM finder_profiles WHERE company_id = ?', [int(req.params.id) ?? 0]);
      if (!p) return notFound(ctx);
      const hide = req.body.hidden === '1';
      const reason = str(req.body.reason, 300);
      if (hide && !reason) return ctx.redirect('/staff/finder', 'Give a reason to hide a listing.', 'error');
      const after = { hidden: hide ? 1 : 0, hidden_reason: hide ? reason : null, updated_at: now() };
      await db.update('finder_profiles', p.id, after);
      await ctx.audit(hide ? 'finder.hide' : 'finder.show', 'finder', p.id, changes(p, after));
      await ctx.redirect('/staff/finder', hide ? 'Listing hidden.' : 'Listing shown.');
    });
  },
};

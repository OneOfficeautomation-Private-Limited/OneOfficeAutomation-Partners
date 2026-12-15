// orgs: the partner companies (plan 5.2 #1). Profile (legal name, type, level, countries, regions, website, about, logo,
// addresses), the status flow applied -> onboarding -> active -> suspended -> ended, the `listed` flag and the public
// directory for oneofficeautomation.com (API 2.1). Other modules reach companies only through the interface below.
import { html, field, textBlock, select, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, collect, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, when, heroSlim, emptyState, countries, countryName, countrySelect, checkbox } from '@ooa-portals/portal-core/ui.mjs';
import { parseMultipart, storeFiles, dropTemp, sendFile } from '@ooa-portals/portal-core/files.mjs';
import { needService } from '../../lib/servicekeys.mjs';
import { listState, sqlPage, sqlCounts, filterGroup, listPage, cell } from '../../lib/listpage.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu, partnerCan } from '../../lib/people.mjs';
import { wantsCsv, apiError, jsonBody, parseJson, slugify, many, listChoice, listValue, listLabel, listChecks, urlOk, countryCode as countryCodeOf } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters } from '../../lib/look.mjs';
import { runImport } from '../../lib/importer.mjs';

export const STATUSES = ['applied', 'onboarding', 'active', 'suspended', 'ended'];
/** Which status may follow which. */
export const NEXT = { applied: ['onboarding', 'active', 'ended'], onboarding: ['active', 'ended'], active: ['suspended', 'ended'], suspended: ['active', 'ended'], ended: ['onboarding'] };
const CODE_RE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const LOGO_TYPES = new Set(['png', 'jpg', 'jpeg', 'webp']);

const shape = (c) => (c ? { ...c, countries: parseJson(c.countries, []), regions: parseJson(c.regions, []), listed: Number(c.listed) === 1 } : null);

async function uniqueCode(db, base) {
  let code = slugify(base) || 'partner';
  if (code.length < 2) code = `${code}-p`;
  for (let n = 2; await db.get('SELECT id FROM orgs_companies WHERE code = ?', [code]); n++) code = `${slugify(base).slice(0, 55) || 'partner'}-${n}`;
  return code;
}

/** Interface (contract.md): a company by id. */
async function company(S, id) { return shape(await S.db.get('SELECT * FROM orgs_companies WHERE id = ?', [int(id) ?? 0])); }
async function companyByCode(S, code) { return shape(await S.db.get('SELECT * FROM orgs_companies WHERE code = ?', [String(code ?? '')])); }
async function companyByComId(S, comId) { return shape(await S.db.get('SELECT * FROM orgs_companies WHERE com_id = ?', [String(comId ?? '')])); }
async function companies(S, { status } = {}) {
  const rows = status ? await S.db.all(`SELECT * FROM orgs_companies WHERE status IN (${[].concat(status).map(() => '?').join(', ')}) ORDER BY name`, [].concat(status))
    : await S.db.all('SELECT * FROM orgs_companies ORDER BY name');
  return rows.map(shape);
}

/** Interface: makes a company. data: { name, legal_name?, code?, type?, type_other?, level?, countries?, regions?, website?, about?, status?, listed?, com_id? }. */
async function createCompany(S, data, by = null) {
  const db = S.db;
  const status = STATUSES.includes(data.status) ? data.status : 'applied';
  const row = {
    code: data.code && CODE_RE.test(data.code) && !(await db.get('SELECT id FROM orgs_companies WHERE code = ?', [data.code])) ? data.code : await uniqueCode(db, data.code || data.name),
    name: str(data.name, 200) || 'Unnamed partner', legal_name: str(data.legal_name ?? '', 200) || null, type: data.type ?? null, type_other: data.type_other ?? null,
    level: data.level ?? (await S.lists.items('partner_levels'))[0]?.code ?? null, countries: JSON.stringify(data.countries ?? []), regions: JSON.stringify(data.regions ?? []),
    website: urlOk(data.website) ? data.website || null : null, about: str(data.about ?? '', 5000) || null, listed: data.listed === false ? 0 : 1, status,
    com_id: data.com_id ?? null, created_at: now(), updated_at: now(), status_at: now(),
  };
  const id = await db.insert('orgs_companies', row);
  await S.audit(by, 'company.create', 'company', id, changes({}, row));
  const c = await company(S, id);
  await S.events.emit('company.created', { company: c });
  if (status === 'active') await S.events.emit('company.activated', { company: c });
  return id;
}

/** Interface: moves a company along the status flow. Throws on a step the flow does not allow. */
async function setStatus(S, id, to, by = null, note = '') {
  const c = await company(S, id);
  if (!c) throw new Error('No such company.');
  if (c.status === to) return c;
  if (!(NEXT[c.status] ?? []).includes(to)) throw new Error(`A company that is ${c.status} cannot become ${to}.`);
  await S.db.update('orgs_companies', c.id, { status: to, status_at: now(), updated_at: now() });
  await S.audit(by, 'company.status', 'company', c.id, { ...changes({ status: c.status }, { status: to }), note: note || null });
  const after = await company(S, c.id);
  await S.events.emit('company.status_changed', { company: after, from: c.status, to, note });
  if (to === 'active') await S.events.emit('company.activated', { company: after, from: c.status });
  return after;
}

/** Interface: changes a company's level (the levels module calls it after a review). */
async function setLevel(S, id, level, by = null, note = '') {
  const c = await company(S, id);
  if (!c) throw new Error('No such company.');
  if (!(await S.lists.items('partner_levels', { all: true })).some((l) => l.code === level)) throw new Error('Unknown level.');
  if (c.level === level) return c;
  await S.db.update('orgs_companies', c.id, { level, updated_at: now() });
  await S.audit(by, 'company.level', 'company', c.id, { ...changes({ level: c.level }, { level }), note: note || null });
  const after = await company(S, c.id);
  await S.events.emit('level.changed', { company: after, from: c.level, to: level, note });
  return after;
}

// .com's values (server/_lib/workflow.ts) to ours
const COM_STATUS = { onboarding: 'onboarding', active: 'active', inactive: 'suspended' };
function countryCode(text) {
  return countryCodeOf(text, countries());
}

export const orgsModule = {
  id: 'orgs',
  name: 'Partner companies',
  migrations: [{
    id: '001',
    tables: [
      table('orgs_companies', {
        id: 'id', code: 'str:60!', name: 'str:200!', legal_name: 'str:200', type: 'str:60', type_other: 'str:100', level: 'str:60', countries: 'json', regions: 'json',
        website: 'str:300', about: 'text', logo_file_id: 'ref', listed: 'bool!=1', status: "str:20!='applied'", com_id: 'str:60', notes: 'text',
        created_at: 'time!', updated_at: 'time!', status_at: 'time',
      }, { unique: [['code'], ['com_id']], indexes: [['status'], ['level']] }),
      table('orgs_addresses', {
        id: 'id', company_id: 'ref!', kind: 'str:60', kind_other: 'str:100', line1: 'str:200!', line2: 'str:200', city: 'str:100', region: 'str:100', postcode: 'str:30',
        country: 'str:2', created_at: 'time!',
      }, { indexes: [['company_id']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'orgs.view', label: 'See all partner companies', group: 'Partners' },
    { key: 'orgs.manage', label: 'Add and change partner companies, their status and listing', group: 'Partners' },
  ]),
  roles: staffRoles({ 'orgs.view': ['partner_manager', 'channel_sales', 'finance', 'readonly'], 'orgs.manage': ['partner_manager'] }),
  lists: [
    { name: 'partner_types', label: 'Partner types', items: [{ code: 'reseller', label: 'Reseller' }, { code: 'referral', label: 'Referral' }, { code: 'implementation', label: 'Implementation' }, { code: 'technology', label: 'Technology' }, { code: 'other', label: 'Other' }] },
    { name: 'partner_levels', label: 'Partner levels (lowest first)', items: [{ code: 'registered', label: 'Registered' }, { code: 'certified', label: 'Certified' }, { code: 'strategic', label: 'Strategic' }] },
    { name: 'partner_regions', label: 'Partner regions', items: [{ code: 'apac', label: 'Asia Pacific' }, { code: 'emea', label: 'Europe, Middle East and Africa' }, { code: 'americas', label: 'Americas' }, { code: 'other', label: 'Other' }] },
    { name: 'address_kinds', label: 'Address kinds', items: [{ code: 'registered', label: 'Registered office' }, { code: 'billing', label: 'Billing' }, { code: 'office', label: 'Office' }, { code: 'other', label: 'Other' }] },
  ],
  // the interface (contract.md)
  company, companyByCode, companyByComId, companies, createCompany, setStatus, setLevel,

  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/companies', label: 'Companies', icon: 'building', group: 'Partners', perm: 'orgs.view', order: 20 }]), ...partnerMenu(ctx, [{ href: '/company', label: 'Company', icon: 'building', group: 'Company', what: 'team', order: 20 }])],
  tiles: (ctx) => [
    has(ctx.user, 'orgs.view') && { href: '/staff/companies', icon: 'grid', title: 'Partner companies', desc: 'Profiles, status, levels and the public directory.' },
    ctx.partner && { href: '/company', icon: 'grid', title: ctx.partner.company.name, desc: 'Your company profile, addresses and logo.' },
  ].filter(Boolean),

  async importFrom(S, data, by) {
    const ids = [];
    for (const o of data.partner_orgs ?? []) {
      const comId = String(o.id);
      const have = await companyByComId(S, comId);
      if (!have) {
        const typeItems = await S.lists.items('partner_types', { all: true });
        const t = String(o.type ?? '').trim();
        const typeHit = typeItems.find((i) => i.code === t.toLowerCase() || i.label.toLowerCase() === t.toLowerCase());
        const lvl = String(o.level ?? '').trim().toLowerCase();
        const levelHit = (await S.lists.items('partner_levels', { all: true })).find((i) => i.code === lvl || i.label.toLowerCase() === lvl);
        const cc = countryCode(o.country);
        const id = await createCompany(S, {
          name: o.company ?? o.name, type: t ? (typeHit && typeHit.code !== 'other' ? typeHit.code : 'other') : null, type_other: t && (!typeHit || typeHit.code === 'other') ? t.slice(0, 100) : null,
          level: levelHit?.code, countries: cc ? [cc] : [], website: o.website ?? null, about: o.about ?? null, listed: Number(o.listed ?? 1) === 1,
          status: COM_STATUS[o.status] ?? 'onboarding', com_id: comId,
        }, by);
        const notes = [`Moved from oneofficeautomation.com (${comId}).`, cc || !o.country ? '' : `Country on .com: ${o.country}.`, o.checklist && o.checklist !== '{}' ? `Checklist on .com: ${o.checklist}` : ''].filter(Boolean).join(' ');
        await S.db.update('orgs_companies', id, { notes, created_at: String(o.created_at ?? '').slice(0, 19).replace('T', ' ') || now() });
      }
      ids.push(comId);
    }
    return { counts: { orgs: ids.length }, ids };
  },

  routes(r, S) {
    const db = S.db;

    // ---------- the public directory (API 2.1) ----------
    r.get('/api/directory', async (req, res) => {
      const rows = (await db.all("SELECT * FROM orgs_companies WHERE status = 'active' AND listed = 1 ORDER BY name")).map(shape);
      const base = S.config.baseUrl;
      res.set('Cache-Control', 'public, max-age=600').json({
        partners: rows.map((c) => ({
          code: c.code, name: c.name, type: c.type === 'other' ? (c.type_other || 'other') : c.type, level: c.level, countries: c.countries, website: c.website ?? '', about: c.about ?? '',
          logo: c.logo_file_id ? `${base}/api/directory/${c.code}/logo` : null,
        })),
      });
    });
    r.get('/api/directory/:code/logo', async (req, res) => {
      const c = await db.get("SELECT * FROM orgs_companies WHERE code = ? AND status = 'active' AND listed = 1", [str(req.params.code, 60)]);
      const f = c?.logo_file_id ? await db.get('SELECT * FROM files WHERE id = ?', [c.logo_file_id]) : null;
      if (!f) return apiError(res, 404, 'not_found');
      sendFile(res, S, f);
      res.set('Cache-Control', 'public, max-age=3600');
    });

    // ---------- the move from .com (API 2.4) ----------
    r.post('/api/service/import', needService(S.config.serviceKeys, 'com'), jsonBody, async (req, res) => {
      try { res.json(await runImport(S, req.body, { ip: req.ip, user: null })); } catch (e) {
        if (e.status === 422) return apiError(res, 422, 'format', e.message);
        throw e;
      }
    });

    // ---------- shared pieces ----------
    const profileForm = async (ctx, action, c, { staff }) => html`${form(ctx, action, html`
<div class="row">${field('Name', input('name', c?.name, { required: true }))} ${field('Legal name', input('legal_name', c?.legal_name))}</div>
${staff ? html`<div class="row">${field('Code (in addresses and the directory)', input('code', c?.code, { max: 60, placeholder: 'made from the name' }))}
${field('Partner type', await listChoice(S, 'partner_types', 'type', c?.type, c?.type_other))}
${field('Level', select('level', (await S.lists.items('partner_levels')).map((l) => ({ value: l.code, label: l.label })), c?.level))}</div>` : ''}
${field('Countries', select('countries', countries(), '', { empty: 'Add a country…' }), html`Now: ${(c?.countries ?? []).map(countryName).join(', ') || 'none'}. ${(c?.countries ?? []).length ? html`<label class="check"><input type="checkbox" name="countries_clear"> remove all</label>` : ''}`)}
${field('Regions', await listChecks(S, 'partner_regions', 'regions', c?.regions ?? []))}
${field('Website', input('website', c?.website, { type: 'url', max: 300, placeholder: 'https://' }))}
${field('About (shown in the public directory)', textarea('about', c?.about, { rows: 5, max: 5000 }))}
${staff ? checkbox('listed', c ? c.listed : true, 'Show in the public directory on oneofficeautomation.com (when active)') : ''}
<p>${button(c ? 'Save' : 'Add the company')}</p>`)}`;

    const readProfile = async (ctx, body, c, { staff }) => {
      const out = { name: str(body.name, 200), legal_name: str(body.legal_name, 200) || null, website: str(body.website, 300) || null, about: str(body.about, 5000) || null };
      const add = str(body.countries, 2);
      let list = checked(body.countries_clear) ? [] : [...(c?.countries ?? [])];
      if (add && countries().some((x) => x.value === add) && !list.includes(add)) list.push(add);
      out.countries = JSON.stringify(list);
      const regionCodes = (await S.lists.items('partner_regions')).map((i) => i.code);
      out.regions = JSON.stringify(many(body.regions).filter((x) => regionCodes.includes(x)));
      if (staff) {
        const t = await listValue(S, 'partner_types', body, 'type');
        out.type = t.code; out.type_other = t.other;
        out.listed = checked(body.listed) ? 1 : 0;
        const code = str(body.code, 60).toLowerCase();
        if (code && code !== c?.code) {
          if (!CODE_RE.test(code)) return { problem: 'The code uses small letters, digits and -, 2 to 60 characters.' };
          if (await db.get('SELECT id FROM orgs_companies WHERE code = ?', [code])) return { problem: 'Another company has this code.' };
          out.code = code;
        }
      }
      if (!out.name) return { problem: 'Give the name.' };
      if (!urlOk(out.website)) return { problem: 'The website must start with https://.' };
      return { values: out };
    };

    const addressList = async (ctx, c, canEdit, base) => {
      const rows = await db.all('SELECT * FROM orgs_addresses WHERE company_id = ? ORDER BY id', [c.id]);
      const labels = new Map((await S.lists.items('address_kinds', { all: true })).map((i) => [i.code, i.label]));
      return html`<section class="card"><h2>Addresses</h2>${grid(rows, [
        { label: 'Kind', cell: (a) => (a.kind === 'other' ? `Other: ${a.kind_other ?? ''}` : labels.get(a.kind) ?? a.kind ?? '') },
        { label: 'Address', cell: (a) => [a.line1, a.line2, a.city, a.region, a.postcode, countryName(a.country)].filter(Boolean).join(', ') },
        { label: '', cell: (a) => (canEdit ? form(ctx, `${base}/addresses/${a.id}/delete`, button('Remove', { kind: 'secondary small' }), { cls: 'inline' }) : '') },
      ], { empty: 'No address yet.' })}
${canEdit ? html`<details><summary>Add an address</summary>${form(ctx, `${base}/addresses`, html`${field('Kind', await listChoice(S, 'address_kinds', 'kind', 'office'))}
<div class="row">${field('Street and number', input('line1', '', { required: true }))} ${field('More', input('line2', ''))}</div>
<div class="row">${field('City', input('city', '', { max: 100 }))} ${field('State or region', input('region', '', { max: 100 }))} ${field('Postcode', input('postcode', '', { max: 30 }))} ${field('Country', countrySelect('country', ''))}</div>
<p>${button('Add')}</p>`)}</details>` : ''}</section>`;
    };
    const addAddress = async (ctx, c, body) => {
      const k = await listValue(S, 'address_kinds', body, 'kind');
      const row = { company_id: c.id, kind: k.code, kind_other: k.other, line1: str(body.line1, 200), line2: str(body.line2, 200) || null, city: str(body.city, 100) || null, region: str(body.region, 100) || null, postcode: str(body.postcode, 30) || null, country: countries().some((x) => x.value === body.country) ? body.country : null, created_at: now() };
      if (!row.line1) return false;
      const id = await db.insert('orgs_addresses', row);
      await ctx.audit('company.address_add', 'company', c.id, { address: id, ...changes({}, row) });
      return true;
    };
    const removeAddress = async (ctx, c, aid) => {
      const a = await db.get('SELECT * FROM orgs_addresses WHERE id = ? AND company_id = ?', [int(aid) ?? 0, c.id]);
      if (!a) return false;
      await db.run('DELETE FROM orgs_addresses WHERE id = ?', [a.id]);
      await ctx.audit('company.address_remove', 'company', c.id, { address: a.id, ...changes(a, {}) });
      return true;
    };
    const uploadLogo = async (req, c) => {
      const ctx = req.ctx;
      const got = await parseMultipart(req, { tmpDir: `${S.config.dataDir}/tmp`, maxBytes: 1048576, maxFiles: 1, allowed: LOGO_TYPES });
      if (!ctx.checkCsrf(got.fields._csrf)) { await dropTemp(got.files); return 'The form was too old. Open the page again.'; }
      if (got.problems.length || !got.files.length) { await dropTemp(got.files); return got.problems.join(' ') || 'Choose a PNG, JPG or WebP file (at most 1 MB).'; }
      const { kept, problems } = await storeFiles(S, got.files, ctx.user.id);
      if (!kept.length) return problems.join(' ');
      await db.update('orgs_companies', c.id, { logo_file_id: kept[0].id, updated_at: now() });
      await ctx.audit('company.logo', 'company', c.id, changes({ logo_file_id: c.logo_file_id }, { logo_file_id: kept[0].id }));
      return null;
    };
    const logoForm = (ctx, action) => form(ctx, action, html`${field('Logo (PNG, JPG or WebP, at most 1 MB)', html`<input type="file" name="logo" accept=".png,.jpg,.jpeg,.webp" required>`)}<p>${button('Upload the logo', { kind: 'secondary' })}</p>`, { multipart: true });
    const profileView = async (c) => html`<dl class="kv"><dt>Code</dt><dd class="mono">${c.code}</dd><dt>Status</dt><dd>${statusBadge(c.status)}</dd>
<dt>Type</dt><dd>${await listLabel(S, 'partner_types', c.type, c.type_other)}</dd><dt>Level</dt><dd>${await listLabel(S, 'partner_levels', c.level)}</dd>
<dt>Countries</dt><dd>${c.countries.map(countryName).join(', ')}</dd><dt>Regions</dt><dd>${(await Promise.all(c.regions.map((x) => listLabel(S, 'partner_regions', x)))).join(', ')}</dd>
<dt>Website</dt><dd>${c.website ? html`<a href="${c.website}" rel="noopener nofollow">${c.website}</a>` : ''}</dd><dt>In the directory</dt><dd>${c.listed ? 'Yes' : 'No'}</dd>
<dt>Logo</dt><dd>${c.logo_file_id ? 'Uploaded' : 'None'}</dd></dl>${c.about ? html`<div class="prose">${textBlock(c.about)}</div>` : ''}`;

    // ---------- staff pages ----------
    // The list (page kit, look A): search, status / type / level / country filters, sort, grouped by status, numbered,
    // paged in SQL; the CSV keeps the filters.
    r.get(['/staff/companies', '/staff/companies.csv'], need('orgs.view'), async (req, res) => {
      const ctx = req.ctx;
      const levelItems = await S.lists.items('partner_levels', { all: true });
      const typeItems = await S.lists.items('partner_types', { all: true });
      const levels = new Map(levelItems.map((l) => [l.code, l.label]));
      const types = new Map(typeItems.map((l) => [l.code, l.label]));
      const typeOf = (c) => (c.type === 'other' ? `Other: ${c.type_other ?? ''}` : types.get(c.type) ?? c.type ?? '');
      const STATUS = STATUSES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }));
      const used = new Set();
      for (const x of await db.all('SELECT countries AS v FROM orgs_companies')) for (const c of parseJson(x.v, [])) used.add(c);
      const filters = [
        { name: 'status', label: 'Status', options: STATUS },
        { name: 'type', label: 'Type', options: typeItems.map((t) => ({ value: t.code, label: t.label })) },
        { name: 'level', label: 'Level', options: levelItems.map((l) => ({ value: l.code, label: l.label })) },
        { name: 'country', label: 'Country', options: [...used].filter((c) => /^[A-Z]{2}$/.test(c)).sort().map((c) => ({ value: c, label: countryName(c) || c })) },
      ];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'name', label: 'Name' }, { value: 'new', label: 'Newest first' }] };
      const ORDER = { name: 'name, id', new: 'created_at DESC, id DESC' };
      const state = listState(req.query, { filters, sort });
      const q = str(state.q, 100).toLowerCase().replace(/[%_\\]/g, '');
      const where = ['1 = 1']; const args = [];
      if (q) { where.push('(LOWER(name) LIKE ? OR LOWER(code) LIKE ? OR LOWER(legal_name) LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
      if (state.filters.type) { where.push('type = ?'); args.push(state.filters.type); }
      if (state.filters.level) { where.push('level = ?'); args.push(state.filters.level); }
      if (state.filters.country) { where.push('countries LIKE ?'); args.push(`%"${state.filters.country}"%`); }
      const counts = await sqlCounts(db, { from: 'orgs_companies', where, params: args, col: 'status' });
      if (state.filters.status) { where.push('status = ?'); args.push(state.filters.status); }
      if (wantsCsv(req)) {
        const rows = (await db.all(`SELECT * FROM orgs_companies WHERE ${where.join(' AND ')} ORDER BY ${ORDER[state.sort]} LIMIT 20000`, args)).map(shape);
        return sendCsv(res, 'partner-companies', rows, [['Code', (c) => c.code], ['Name', (c) => c.name], ['Legal name', (c) => c.legal_name], ['Type', typeOf], ['Level', (c) => levels.get(c.level) ?? c.level],
          ['Status', (c) => c.status], ['Countries', (c) => c.countries.join(' ')], ['Website', (c) => c.website], ['Listed', (c) => (c.listed ? 'yes' : 'no')], ['Added', (c) => c.created_at]]);
      }
      const result = await sqlPage(db, { from: 'orgs_companies', where, params: args, order: ORDER[state.sort], state });
      result.rows = result.rows.map(shape);
      render(ctx, {
        title: 'Partner companies', wide: true,
        body: listPage(ctx, {
          base: '/staff/companies', eyebrow: 'Partners', title: 'Partner companies', intro: 'Every partner company, its status and level.',
          badges: [`${Object.values(counts).reduce((a, b) => a + b, 0)} companies`],
          actions: cell(html`${has(ctx.user, 'orgs.manage') ? html`<a class="btn" href="/staff/companies/new">Add a company</a> ` : ''}${csvLink(ctx)}`),
          search: { placeholder: 'Name or code' }, filters, sort, state, result,
          groups: [filterGroup('/staff/companies', req.query, state, { label: 'Status', name: 'status', options: STATUS, counts })], groupsLabel: 'Status',
          columns: [
            { key: 'name', label: 'Company', width: 28, html: (c) => cell(html`<a href="/staff/companies/${c.id}">${c.name}</a> <span class="muted small mono">${c.code}</span>`) },
            { key: 'type', label: 'Type', width: 14, html: (c) => cell(typeOf(c)) },
            { key: 'level', label: 'Level', width: 12, html: (c) => cell(levels.get(c.level) ?? c.level ?? '') },
            { key: 'countries', label: 'Countries', width: 16, cls: 'wrap', html: (c) => cell(c.countries.join(', ')) },
            { key: 'status', label: 'Status', width: 12, html: (c) => cell(statusBadge(c.status)) },
            { key: 'listed', label: 'Listed', width: 8, html: (c) => (c.listed ? 'Yes' : 'No') },
          ],
          empty: { title: 'No partner companies yet.' },
        }),
      });
    });

    r.get('/staff/companies/new', need('orgs.manage'), async (req, res) => {
      const ctx = req.ctx;
      render(ctx, { title: 'Add a company', hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/companies', 'Companies'], 'Add'], title: 'Add a partner company', lead: 'It starts as applied; move it along when it is ready.' }), body: html`<section class="card">${await profileForm(ctx, '/staff/companies/new', null, { staff: true })}</section>` });
    });
    r.post('/staff/companies/new', need('orgs.manage'), async (req, res) => {
      const ctx = req.ctx;
      const got = await readProfile(ctx, req.body, null, { staff: true });
      if (got.problem) return ctx.redirect('/staff/companies/new', got.problem, 'error');
      const v = got.values;
      const levelCodes = (await S.lists.items('partner_levels')).map((l) => l.code);
      const id = await createCompany(S, { ...v, countries: JSON.parse(v.countries), regions: JSON.parse(v.regions), listed: v.listed === 1, level: levelCodes.includes(req.body.level) ? req.body.level : undefined, status: 'applied' }, ctx);
      await ctx.redirect(`/staff/companies/${id}`, 'Company added.');
    });

    r.get('/staff/companies/:id', need('orgs.view'), async (req, res) => {
      const ctx = req.ctx;
      const c = await company(S, req.params.id);
      if (!c) return notFound(ctx);
      const manage = has(ctx.user, 'orgs.manage');
      const panels = await collect(ctx, 'companyPanels', c);
      render(ctx, {
        title: c.name, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/companies', 'Companies'], c.name], title: c.name, meta: html`${statusBadge(c.status)} <span class="mono">${c.code}</span>` }),
        body: html`<div class="split"><div class="main">
<section class="card"><h2>Profile</h2>${manage ? await profileForm(ctx, `/staff/companies/${c.id}`, c, { staff: true }) : await profileView(c)}</section>
${await addressList(ctx, c, manage, `/staff/companies/${c.id}`)}
${panels}
</div><aside class="side">
<section class="card"><h2>Status</h2><p>${statusBadge(c.status)} since ${when(ctx, c.status_at)}</p>
${manage && NEXT[c.status]?.length ? form(ctx, `/staff/companies/${c.id}/status`, html`${field('Move to', select('status', NEXT[c.status].map((s) => ({ value: s, label: s })), NEXT[c.status][0]))}${field('Note', input('note', '', { max: 500 }))}<p>${button('Change the status', { kind: 'secondary' })}</p>`) : ''}</section>
<section class="card"><h2>Logo</h2>${c.logo_file_id ? html`<p><img src="/staff/companies/${c.id}/logo" alt="Logo of ${c.name}" style="max-width:160px;max-height:80px"></p>` : html`<p class="muted">No logo yet.</p>`}${manage ? logoForm(ctx, `/staff/companies/${c.id}/logo`) : ''}</section>
${c.notes ? html`<section class="card"><h2>Notes</h2><p class="small">${textBlock(c.notes)}</p></section>` : ''}
</aside></div>`,
      });
    });
    r.get('/staff/companies/:id/logo', need('orgs.view'), async (req, res) => {
      const c = await company(S, req.params.id);
      const f = c?.logo_file_id ? await db.get('SELECT * FROM files WHERE id = ?', [c.logo_file_id]) : null;
      if (!f) return notFound(req.ctx);
      sendFile(res, S, f);
    });
    r.post('/staff/companies/:id', need('orgs.manage'), async (req, res) => {
      const ctx = req.ctx;
      const c = await company(S, req.params.id);
      if (!c) return notFound(ctx);
      const got = await readProfile(ctx, req.body, c, { staff: true });
      if (got.problem) return ctx.redirect(`/staff/companies/${c.id}`, got.problem, 'error');
      const before = await db.get('SELECT * FROM orgs_companies WHERE id = ?', [c.id]);
      await db.update('orgs_companies', c.id, { ...got.values, updated_at: now() });
      await ctx.audit('company.update', 'company', c.id, changes(before, got.values));
      const level = str(req.body.level, 60);
      if (level && level !== c.level) {
        try { await setLevel(S, c.id, level, ctx, 'Changed on the company page'); } catch (e) { return ctx.redirect(`/staff/companies/${c.id}`, e.message, 'error'); }
      }
      await ctx.redirect(`/staff/companies/${c.id}`, 'Saved.');
    });
    r.post('/staff/companies/:id/status', need('orgs.manage'), async (req, res) => {
      const ctx = req.ctx;
      try { await setStatus(S, req.params.id, str(req.body.status, 20), ctx, str(req.body.note, 500)); } catch (e) { return ctx.redirect(`/staff/companies/${int(req.params.id)}`, e.message, 'error'); }
      await ctx.redirect(`/staff/companies/${int(req.params.id)}`, 'Status changed.');
    });
    r.post('/staff/companies/:id/addresses', need('orgs.manage'), async (req, res) => {
      const ctx = req.ctx;
      const c = await company(S, req.params.id);
      if (!c) return notFound(ctx);
      await ctx.redirect(`/staff/companies/${c.id}`, (await addAddress(ctx, c, req.body)) ? 'Address added.' : 'Give the street.', undefined);
    });
    r.post('/staff/companies/:id/addresses/:aid/delete', need('orgs.manage'), async (req, res) => {
      const ctx = req.ctx;
      const c = await company(S, req.params.id);
      if (!c || !(await removeAddress(ctx, c, req.params.aid))) return notFound(ctx);
      await ctx.redirect(`/staff/companies/${c.id}`, 'Address removed.');
    });
    r.post('/staff/companies/:id/logo', need('orgs.manage'), async (req, res) => {
      const ctx = req.ctx;
      const c = await company(S, req.params.id);
      if (!c) return notFound(ctx);
      const problem = await uploadLogo(req, c);
      await ctx.redirect(`/staff/companies/${c.id}`, problem ?? 'Logo uploaded.', problem ? 'error' : 'ok');
    });

    // ---------- the partner's own company ----------
    r.get('/company', needPartner('team'), async (req, res) => {
      const ctx = req.ctx;
      const c = ctx.partner.company;
      const edit = partnerCan(ctx.partner, 'company.edit');
      const panels = await collect(ctx, 'ownCompanyPanels', c);
      render(ctx, {
        title: c.name, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Company'], title: c.name, lead: edit ? 'Your company profile. The partner team sets the type, level and status.' : 'Your company profile. Your partner admin changes it.', meta: statusBadge(c.status) }),
        body: html`<div class="split"><div class="main">
<section class="card"><h2>Profile</h2>${edit ? await profileForm(ctx, '/company', c, { staff: false }) : await profileView(c)}</section>
${await addressList(ctx, c, edit, '/company')}
${panels}
</div><aside class="side"><section class="card"><h2>At a glance</h2>${await profileView({ ...c, about: null })}</section>
${edit ? html`<section class="card"><h2>Logo</h2>${logoForm(ctx, '/company/logo')}</section>` : ''}</aside></div>`,
      });
    });
    r.post('/company', needPartner('company.edit'), async (req, res) => {
      const ctx = req.ctx;
      const c = ctx.partner.company;
      const got = await readProfile(ctx, req.body, c, { staff: false });
      if (got.problem) return ctx.redirect('/company', got.problem, 'error');
      const before = await db.get('SELECT * FROM orgs_companies WHERE id = ?', [c.id]);
      await db.update('orgs_companies', c.id, { ...got.values, updated_at: now() });
      await ctx.audit('company.update', 'company', c.id, changes(before, got.values));
      await ctx.redirect('/company', 'Saved.');
    });
    r.post('/company/addresses', needPartner('company.edit'), async (req, res) => {
      const ctx = req.ctx;
      await ctx.redirect('/company', (await addAddress(ctx, ctx.partner.company, req.body)) ? 'Address added.' : 'Give the street.');
    });
    r.post('/company/addresses/:aid/delete', needPartner('company.edit'), async (req, res) => {
      const ctx = req.ctx;
      if (!(await removeAddress(ctx, ctx.partner.company, req.params.aid))) return notFound(ctx);
      await ctx.redirect('/company', 'Address removed.');
    });
    r.post('/company/logo', needPartner('company.edit'), async (req, res) => {
      const ctx = req.ctx;
      const problem = await uploadLogo(req, ctx.partner.company);
      await ctx.redirect('/company', problem ?? 'Logo uploaded.', problem ? 'error' : 'ok');
    });
  },
};

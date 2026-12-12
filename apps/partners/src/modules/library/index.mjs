// library: sales kits, logos, price lists for partners (plan 5.2 #9). Each file keeps its versions; partners see the
// newest version of the files meant for their level and partner type (none ticked: every partner). Files are stored by
// portal-core (files.mjs: type allowlist, size limit, virus scan when clamd is set). Every download is audited.
import { html, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, when, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { parseMultipart, storeFiles, dropTemp, sendFile, showSize } from '@ooa-portals/portal-core/files.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, parseJson, many, listChoice, listValue, listChecks } from '../../lib/web.mjs';
import { csvLink, statusBadge } from '../../lib/look.mjs';

const visibleTo = (f, company) => (!f.levels.length || f.levels.includes(company.level)) && (!f.types.length || f.types.includes(company.type));
const shape = (f) => ({ ...f, levels: parseJson(f.levels, []), types: parseJson(f.types, []) });

export const libraryModule = {
  id: 'library',
  name: 'Partner library',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      table('library_files', {
        id: 'id', title: 'str:200!', description: 'text', category: 'str:60', category_other: 'str:100', levels: 'json', types: 'json', active: 'bool!=1', current_version_id: 'ref',
        created_by: 'ref', created_at: 'time!', updated_at: 'time!',
      }, { indexes: [['active']] }),
      table('library_versions', { id: 'id', library_file_id: 'ref!', version: 'int!', file_id: 'ref!', note: 'str:300', created_by: 'ref', created_at: 'time!' }, { unique: [['library_file_id', 'version']] }),
    ],
  }],
  permissions: staffPermissions([{ key: 'library.manage', label: 'Add and change library files', group: 'Partners' }]),
  roles: staffRoles({ 'library.manage': ['partner_manager'] }),
  settings: [{ key: 'library.max_mb', value: 50, label: 'Largest library file (MB)', group: 'Library', type: 'int' }],
  lists: [{ name: 'library_categories', label: 'Library categories', items: [{ code: 'sales_kit', label: 'Sales kit' }, { code: 'logos', label: 'Logos and brand' }, { code: 'price_list', label: 'Price list' }, { code: 'presentation', label: 'Presentation' }, { code: 'other', label: 'Other' }] }],
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/library', label: 'Library', icon: 'doc', group: 'Grow', perm: 'library.manage', order: 33 }]), ...partnerMenu(ctx, [{ href: '/library', label: 'Library', icon: 'doc', group: 'Grow', what: 'library', order: 33 }])],
  tiles: (ctx) => [
    has(ctx.user, 'library.manage') && { href: '/staff/library', icon: 'layers', title: 'Library', desc: 'Files for partners, their versions and who sees them.' },
    ctx.partner && { href: '/library', icon: 'layers', title: 'Library', desc: 'Sales kits, logos and price lists.' },
  ].filter(Boolean),

  routes(r, S) {
    const db = S.db;
    const files = async (all) => (await db.all(`SELECT * FROM library_files${all ? '' : ' WHERE active = 1'} ORDER BY title`)).map(shape);
    const catLabel = async () => { const m = new Map((await S.lists.items('library_categories', { all: true })).map((i) => [i.code, i.label])); return (f) => (f.category === 'other' ? `Other: ${f.category_other ?? ''}` : m.get(f.category) ?? f.category ?? ''); };
    const upload = async (req) => {
      const ctx = req.ctx;
      const maxMb = Number(await S.settings.get('library.max_mb')) || 50;
      const got = await parseMultipart(req, { tmpDir: `${S.config.dataDir}/tmp`, maxBytes: maxMb * 1048576, maxFiles: 1 });
      if (!ctx.checkCsrf(got.fields._csrf)) { await dropTemp(got.files); return { problem: 'The form was too old. Open the page again.' }; }
      if (got.problems.length || !got.files.length) { await dropTemp(got.files); return { problem: got.problems.join(' ') || 'Choose a file.' }; }
      const { kept, problems } = await storeFiles(S, got.files, ctx.user.id);
      if (!kept.length) return { problem: problems.join(' ') };
      return { fields: got.fields, stored: kept[0] };
    };
    const addVersion = async (ctx, lf, stored, note) => {
      const n = Number((await db.get('SELECT MAX(version) AS n FROM library_versions WHERE library_file_id = ?', [lf.id]))?.n ?? 0) + 1;
      const vid = await db.insert('library_versions', { library_file_id: lf.id, version: n, file_id: stored.id, note: note || null, created_by: ctx.user.id, created_at: now() });
      await db.update('library_files', lf.id, { current_version_id: vid, updated_at: now() });
      await ctx.audit('library.version', 'library_file', lf.id, { version: n, file: stored.id, name: stored.name, ...changes({ current_version_id: lf.current_version_id }, { current_version_id: vid }) });
      await S.events.emit('library.updated', { library_file_id: lf.id, version: n });
      return n;
    };
    const versionsOf = async (ids) => (ids.length ? db.all(`SELECT v.*, f.name, f.size FROM library_versions v JOIN files f ON f.id = v.file_id WHERE v.library_file_id IN (${ids.map(() => '?').join(', ')}) ORDER BY v.version DESC`, ids) : []);

    r.get(['/staff/library', '/staff/library.csv'], need('library.manage'), async (req, res) => {
      const ctx = req.ctx;
      const list = await files(true);
      const cl = await catLabel();
      const vers = await versionsOf(list.map((f) => f.id));
      const cur = (f) => vers.find((v) => v.id === f.current_version_id);
      if (wantsCsv(req)) return sendCsv(res, 'library', list, [['Title', (f) => f.title], ['Category', cl], ['Levels', (f) => f.levels.join(' ')], ['Partner types', (f) => f.types.join(' ')], ['Version', (f) => cur(f)?.version], ['File', (f) => cur(f)?.name], ['In use', (f) => (Number(f.active) ? 'yes' : 'no')], ['Changed', (f) => f.updated_at]]);
      render(ctx, {
        title: 'Library', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Library'], title: 'Partner library', lead: 'Files partners can download. Leave levels and types empty for every partner.' }),
        body: html`<p class="actions">${csvLink(ctx)}</p>${grid(list, [{ label: 'File', cell: (f) => html`<a href="/staff/library/${f.id}">${f.title}</a>` }, { label: 'Category', cell: cl }, { label: 'Version', cell: (f) => cur(f)?.version ?? '' },
  { label: 'For', cell: (f) => [f.levels.join(', ') || 'all levels', f.types.join(', ') || 'all types'].join('; ') }, { label: 'In use', cell: (f) => (Number(f.active) ? 'Yes' : statusBadge('hidden')) }, { label: 'Changed', cell: (f) => when(ctx, f.updated_at) }], { empty: 'No files yet.' })}
<section class="card"><h2>Add a file</h2>${form(ctx, '/staff/library', html`<div class="row">${field('Title', input('title', '', { required: true }))} ${field('Category', await listChoice(S, 'library_categories', 'category', 'sales_kit'))}</div>
${field('About', textarea('description', '', { rows: 2, max: 2000 }))}${field('For levels', await listChecks(S, 'partner_levels', 'levels', []))}${field('For partner types', await listChecks(S, 'partner_types', 'types', []))}
${field('File', html`<input type="file" name="file" required>`)}<p>${button('Add')}</p>`, { multipart: true })}</section>`,
      });
    });
    r.post('/staff/library', need('library.manage'), async (req, res) => {
      const ctx = req.ctx;
      const up = await upload(req);
      if (up.problem) return ctx.redirect('/staff/library', up.problem, 'error');
      const b = up.fields;
      const cat = await listValue(S, 'library_categories', b, 'category');
      const levelCodes = (await S.lists.items('partner_levels')).map((x) => x.code);
      const typeCodes = (await S.lists.items('partner_types')).map((x) => x.code);
      const row = { title: str(b.title, 200) || up.stored.name, description: str(b.description, 2000) || null, category: cat.code, category_other: cat.other, levels: JSON.stringify(many(b.levels).filter((x) => levelCodes.includes(x))), types: JSON.stringify(many(b.types).filter((x) => typeCodes.includes(x))), active: 1, created_by: ctx.user.id, created_at: now(), updated_at: now() };
      const id = await db.insert('library_files', row);
      await ctx.audit('library.create', 'library_file', id, changes({}, row));
      await addVersion(ctx, { id, current_version_id: null }, up.stored, 'First version');
      await ctx.redirect(`/staff/library/${id}`, 'File added.');
    });
    r.get('/staff/library/:id', need('library.manage'), async (req, res) => {
      const ctx = req.ctx;
      const f = shape(await db.get('SELECT * FROM library_files WHERE id = ?', [int(req.params.id) ?? 0]) ?? {});
      if (!f.id) return notFound(ctx);
      const vers = await versionsOf([f.id]);
      render(ctx, {
        title: f.title, wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/library', 'Library'], f.title], title: f.title }),
        body: html`<section class="card"><h2>Who sees it</h2>${form(ctx, `/staff/library/${f.id}/edit`, html`${field('Title', input('title', f.title, { required: true }))}${field('For levels', await listChecks(S, 'partner_levels', 'levels', f.levels))}${field('For partner types', await listChecks(S, 'partner_types', 'types', f.types))}
<label class="check"><input type="checkbox" name="active"${Number(f.active) ? html` checked` : ''}> In use (partners see it)</label><p>${button('Save')}</p>`)}</section>
<section class="card"><h2>Versions</h2>${grid(vers, [{ label: 'Version', cell: (v) => v.version }, { label: 'File', cell: (v) => html`<a href="/staff/library/${f.id}/v/${v.version}">${v.name}</a> <span class="muted small">${showSize(Number(v.size))}</span>` }, { label: 'Note', cell: (v) => v.note ?? '' }, { label: 'Added', cell: (v) => when(ctx, v.created_at) }])}
${form(ctx, `/staff/library/${f.id}/versions`, html`${field('New version', html`<input type="file" name="file" required>`)}${field('What changed', input('note', '', { max: 300 }))}<p>${button('Upload the new version', { kind: 'secondary' })}</p>`, { multipart: true })}</section>`,
      });
    });
    r.post('/staff/library/:id/edit', need('library.manage'), async (req, res) => {
      const ctx = req.ctx;
      const f = await db.get('SELECT * FROM library_files WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!f) return notFound(ctx);
      const levelCodes = (await S.lists.items('partner_levels')).map((x) => x.code);
      const typeCodes = (await S.lists.items('partner_types')).map((x) => x.code);
      const after = { title: str(req.body.title, 200) || f.title, levels: JSON.stringify(many(req.body.levels).filter((x) => levelCodes.includes(x))), types: JSON.stringify(many(req.body.types).filter((x) => typeCodes.includes(x))), active: checked(req.body.active) ? 1 : 0 };
      await db.update('library_files', f.id, { ...after, updated_at: now() });
      await ctx.audit('library.update', 'library_file', f.id, changes(f, after));
      await ctx.redirect(`/staff/library/${f.id}`, 'Saved.');
    });
    r.post('/staff/library/:id/versions', need('library.manage'), async (req, res) => {
      const ctx = req.ctx;
      const f = await db.get('SELECT * FROM library_files WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!f) { req.resume(); return notFound(ctx); }
      const up = await upload(req);
      if (up.problem) return ctx.redirect(`/staff/library/${f.id}`, up.problem, 'error');
      const n = await addVersion(ctx, f, up.stored, str(up.fields.note, 300));
      await ctx.redirect(`/staff/library/${f.id}`, `Version ${n} added.`);
    });
    const download = async (ctx, lf, version) => {
      const v = version ? await db.get('SELECT * FROM library_versions WHERE library_file_id = ? AND version = ?', [lf.id, version]) : await db.get('SELECT * FROM library_versions WHERE id = ?', [lf.current_version_id ?? 0]);
      const file = v ? await db.get('SELECT * FROM files WHERE id = ?', [v.file_id]) : null;
      if (!file) return notFound(ctx);
      await ctx.audit('library.download', 'library_file', lf.id, { version: v.version, company: ctx.partner?.company_id ?? null });
      sendFile(ctx.res, S, file);
    };
    r.get('/staff/library/:id/v/:version', need('library.manage'), async (req, res) => {
      const f = await db.get('SELECT * FROM library_files WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!f) return notFound(req.ctx);
      await download(req.ctx, f, int(req.params.version));
    });

    // ---------- partners ----------
    r.get('/library', needPartner('library'), async (req, res) => {
      const ctx = req.ctx;
      const list = (await files(false)).filter((f) => visibleTo(f, ctx.partner.company));
      const cl = await catLabel();
      const vers = await versionsOf(list.map((f) => f.id));
      const cur = (f) => vers.find((v) => v.id === f.current_version_id);
      render(ctx, {
        title: 'Library', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], 'Library'], title: 'Library', lead: 'Sales kits, logos and price lists for partners.' }),
        body: grid(list, [{ label: 'File', cell: (f) => html`<a href="/library/${f.id}/download">${f.title}</a>${f.description ? html` <span class="muted small">${f.description}</span>` : ''}` }, { label: 'Category', cell: cl },
          { label: 'Version', cell: (f) => cur(f)?.version ?? '' }, { label: 'Size', cell: (f) => (cur(f) ? showSize(Number(cur(f).size)) : '') }, { label: 'Changed', cell: (f) => when(ctx, f.updated_at) }], { empty: 'Nothing here yet.' }),
      });
    });
    r.get('/library/:id/download', needPartner('library'), async (req, res) => {
      const ctx = req.ctx;
      const f = await db.get('SELECT * FROM library_files WHERE id = ? AND active = 1', [int(req.params.id) ?? 0]);
      if (!f || !visibleTo(shape(f), ctx.partner.company)) return notFound(ctx);
      await download(ctx, f, null);
    });
  },
};

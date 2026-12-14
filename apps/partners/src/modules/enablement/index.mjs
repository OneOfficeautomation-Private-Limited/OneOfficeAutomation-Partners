// enablement: courses (links to docs. and other places) and certificates per person with an expiry date (plan 5.2 #8).
// The number of certified people of a company feeds the levels module through counts() (contract.md).
import { html, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, input, button, textarea, table as grid, heroSlim, checkbox } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, today, isDay, urlOk, parseJson, many, listChecks } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters } from '../../lib/look.mjs';

const certState = (c, day = today()) => (c.status === 'revoked' ? 'revoked' : c.expires_on && c.expires_on < day ? 'expired' : 'valid');

/** Interface (contract.md): { certified_people, certificates } valid on the day, for one company (or all). */
async function counts(S, companyId = null, { day = today() } = {}) {
  const rows = await S.db.all(`SELECT member_email, status, expires_on FROM enablement_certificates${companyId ? ' WHERE company_id = ?' : ''}`, companyId ? [companyId] : []);
  const valid = rows.filter((c) => certState(c, day) === 'valid');
  return { certified_people: new Set(valid.map((c) => c.member_email)).size, certificates: valid.length };
}

/**
 * Interface (contract.md): records a certificate earned elsewhere (an exam of the certs module). data: { companyId, email,
 * name?, title, certNo?, issuedOn, expiresOn? }. Returns its id; sends certificate.recorded.
 */
async function record(S, data, by = null) {
  const row = {
    company_id: data.companyId, member_email: String(data.email).toLowerCase().slice(0, 254), person_name: data.name ? String(data.name).slice(0, 200) : null, course_id: null,
    cert_no: data.certNo ? String(data.certNo).slice(0, 60) : null, issued_on: data.issuedOn, expires_on: data.expiresOn ?? null, status: 'valid', note: String(data.title ?? '').slice(0, 300) || null,
    created_by: by?.user?.id ?? null, created_at: now(),
  };
  const id = await S.db.insert('enablement_certificates', row);
  await S.audit(by, 'certificate.create', 'certificate', id, changes({}, row));
  await S.events.emit('certificate.recorded', { certificate_id: id, company_id: row.company_id });
  return id;
}

export const enablementModule = {
  id: 'enablement',
  name: 'Courses and certificates',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      table('enablement_courses', { id: 'id', title: 'str:200!', url: 'str:500!', description: 'text', levels: 'json', certifies: 'bool!=1', active: 'bool!=1', sort: 'int!=0', created_at: 'time!', updated_at: 'time!' }, { indexes: [['active']] }),
      table('enablement_certificates', {
        id: 'id', company_id: 'ref!', member_email: 'str:254!', person_name: 'str:200', course_id: 'ref', cert_no: 'str:60', issued_on: 'date!', expires_on: 'date', status: "str:20!='valid'",
        note: 'str:300', created_by: 'ref', created_at: 'time!',
      }, { indexes: [['company_id'], ['member_email'], ['expires_on']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'enablement.view', label: 'See the certificates of every partner', group: 'Partners' },
    { key: 'enablement.manage', label: 'Change courses and record certificates', group: 'Partners' },
  ]),
  roles: staffRoles({ 'enablement.view': ['partner_manager', 'channel_sales', 'readonly'], 'enablement.manage': ['partner_manager'] }),
  counts, record,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/learning', label: 'Learning', icon: 'book', group: 'Grow', perm: 'enablement.view', order: 30 }]), ...partnerMenu(ctx, [{ href: '/learning', label: 'Learning', icon: 'book', group: 'Grow', what: 'enablement', order: 30 }])],
  tiles: (ctx) => [
    has(ctx.user, 'enablement.view') && { href: '/staff/learning', icon: 'book', title: 'Courses and certificates', desc: 'Courses for partners and who is certified.' },
    ctx.partner && { href: '/learning', icon: 'book', title: 'Learning', desc: 'Courses and your team’s certificates.' },
  ].filter(Boolean),
  async companyPanels(ctx, company) {
    if (!has(ctx.user, 'enablement.view')) return null;
    const n = await counts(ctx.S, company.id);
    return html`<section class="card"><h2>Certificates</h2><p>${n.certified_people} certified people, ${n.certificates} valid certificates. <a href="/staff/learning?company=${company.id}">See them</a></p></section>`;
  },

  routes(r, S) {
    const db = S.db;
    const courses = async (all = false) => (await db.all(`SELECT * FROM enablement_courses${all ? '' : ' WHERE active = 1'} ORDER BY sort, title`)).map((c) => ({ ...c, levels: parseJson(c.levels, []) }));
    const certCols = (names, titles) => [['Company', (c) => names.get(c.company_id)], ['Person', (c) => c.person_name], ['E-mail', (c) => c.member_email], ['Course', (c) => titles.get(c.course_id) ?? c.note], ['Certificate', (c) => c.cert_no],
      ['Issued', (c) => c.issued_on], ['Expires', (c) => c.expires_on], ['State', (c) => certState(c)]];
    const certTable = (ctx, rows, names, titles, staff) => grid(rows, [
      ...(staff ? [{ label: 'Company', cell: (c) => names.get(c.company_id) ?? '' }] : []),
      { label: 'Person', cell: (c) => html`${c.person_name ?? ''} <span class="muted small">${c.member_email}</span>` }, { label: 'Course', cell: (c) => titles.get(c.course_id) ?? c.note ?? '' },
      { label: 'Issued', cell: (c) => c.issued_on }, { label: 'Expires', cell: (c) => c.expires_on ?? '' }, { label: 'State', cell: (c) => statusBadge(certState(c)) },
      ...(staff && has(ctx.user, 'enablement.manage') ? [{ label: '', cell: (c) => (c.status !== 'revoked' ? form(ctx, `/staff/learning/certificates/${c.id}/revoke`, button('Revoke', { kind: 'secondary small' }), { cls: 'inline' }) : '') }] : []),
    ], { empty: 'No certificates yet.' });
    const courseList = (list) => grid(list, [{ label: 'Course', cell: (c) => html`<a href="${c.url}" rel="noopener">${c.title}</a>` }, { label: 'About', cell: (c) => c.description ?? '' }], { empty: 'No courses yet.' });

    r.get(['/staff/learning', '/staff/learning.csv'], need('enablement.view'), async (req, res) => {
      const ctx = req.ctx;
      const company = int(req.query.company);
      const rows = await db.all(`SELECT * FROM enablement_certificates${company ? ' WHERE company_id = ?' : ''} ORDER BY issued_on DESC LIMIT 5000`, company ? [company] : []);
      const all = await S.module('orgs').companies(S);
      const names = new Map(all.map((c) => [c.id, c.name]));
      const list = await courses(true);
      const titles = new Map(list.map((c) => [c.id, c.title]));
      if (wantsCsv(req)) return sendCsv(res, 'certificates', rows, certCols(names, titles));
      const manage = has(ctx.user, 'enablement.manage');
      render(ctx, {
        title: 'Learning', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Learning'], title: 'Courses and certificates', lead: 'Courses are links; certificates count towards partner levels while they are valid.' }),
        body: html`<section class="card"><h2>Courses</h2>${grid(list, [{ label: 'Course', cell: (c) => html`<a href="${c.url}" rel="noopener">${c.title}</a>` }, { label: 'Certifies', cell: (c) => (Number(c.certifies) ? 'Yes' : '') }, { label: 'In use', cell: (c) => (Number(c.active) ? 'Yes' : 'No') },
  ...(manage ? [{ label: '', cell: (c) => form(ctx, `/staff/learning/courses/${c.id}`, html`<input type="hidden" name="active" value="${Number(c.active) ? '0' : '1'}">${button(Number(c.active) ? 'Hide' : 'Show', { kind: 'secondary small' })}`, { cls: 'inline' }) }] : [])], { empty: 'No courses yet.' })}
${manage ? html`<details><summary>Add a course</summary>${form(ctx, '/staff/learning/courses', html`<div class="row">${field('Title', input('title', '', { required: true }))} ${field('Link', input('url', '', { type: 'url', required: true, max: 500, placeholder: 'https://…' }))}</div>
${field('About', textarea('description', '', { rows: 3, max: 2000 }))}${field('For levels (none ticked: everyone)', await listChecks(S, 'partner_levels', 'levels', []))}${checkbox('certifies', true, 'Passing it gives a certificate')}<p>${button('Add')}</p>`)}</details>` : ''}</section>
<section class="card"><h2>Certificates</h2>${filters('/staff/learning', select('company', [{ value: '', label: 'Any partner' }, ...all.map((c) => ({ value: c.id, label: c.name }))], company ?? ''))}<p class="actions">${csvLink(ctx)}</p>${certTable(ctx, rows, names, titles, true)}
${manage ? html`<details><summary>Record a certificate</summary>${form(ctx, '/staff/learning/certificates', html`<div class="row">${field('Company', select('company_id', all.map((c) => ({ value: c.id, label: c.name })), company ?? ''))} ${field('Course', select('course_id', list.map((c) => ({ value: c.id, label: c.title })), ''))}</div>
<div class="row">${field('Person e-mail', input('member_email', '', { type: 'email', required: true, max: 254 }))} ${field('Name', input('person_name', ''))} ${field('Certificate number', input('cert_no', '', { max: 60 }))}</div>
<div class="row">${field('Issued', input('issued_on', today(), { type: 'date', required: true, max: 10 }))} ${field('Expires', input('expires_on', '', { type: 'date', max: 10 }))}</div><p>${button('Record')}</p>`)}</details>` : ''}</section>`,
      });
    });
    r.post('/staff/learning/courses', need('enablement.manage'), async (req, res) => {
      const ctx = req.ctx;
      const levelCodes = (await S.lists.items('partner_levels')).map((l) => l.code);
      const row = { title: str(req.body.title, 200), url: str(req.body.url, 500), description: str(req.body.description, 2000) || null, levels: JSON.stringify(many(req.body.levels).filter((x) => levelCodes.includes(x))), certifies: checked(req.body.certifies) ? 1 : 0, active: 1, sort: 0, created_at: now(), updated_at: now() };
      if (!row.title || !row.url || !urlOk(row.url)) return ctx.redirect('/staff/learning', 'Give a title and a link starting with https://.', 'error');
      const id = await db.insert('enablement_courses', row);
      await ctx.audit('course.create', 'course', id, changes({}, row));
      await ctx.redirect('/staff/learning', 'Course added.');
    });
    r.post('/staff/learning/courses/:id', need('enablement.manage'), async (req, res) => {
      const ctx = req.ctx;
      const c = await db.get('SELECT * FROM enablement_courses WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!c) return notFound(ctx);
      const after = { active: req.body.active === '1' ? 1 : 0, updated_at: now() };
      await db.update('enablement_courses', c.id, after);
      await ctx.audit('course.update', 'course', c.id, changes(c, { active: after.active }));
      await ctx.redirect('/staff/learning', 'Saved.');
    });
    r.post('/staff/learning/certificates', need('enablement.manage'), async (req, res) => {
      const ctx = req.ctx;
      const b = req.body;
      const company = await S.module('orgs').company(S, b.company_id);
      const course = await db.get('SELECT id FROM enablement_courses WHERE id = ?', [int(b.course_id) ?? 0]);
      const email = str(b.member_email, 254).toLowerCase();
      if (!company || !course || !validEmail(email) || !isDay(b.issued_on) || (b.expires_on && !isDay(b.expires_on))) return ctx.redirect('/staff/learning', 'Give the company, course, e-mail address and dates.', 'error');
      const row = { company_id: company.id, member_email: email, person_name: str(b.person_name, 200) || null, course_id: course.id, cert_no: str(b.cert_no, 60) || null, issued_on: b.issued_on, expires_on: b.expires_on || null, status: 'valid', created_by: ctx.user.id, created_at: now() };
      const id = await db.insert('enablement_certificates', row);
      await ctx.audit('certificate.create', 'certificate', id, changes({}, row));
      await S.events.emit('certificate.recorded', { certificate_id: id, company_id: company.id });
      await ctx.redirect(`/staff/learning?company=${company.id}`, 'Certificate recorded.');
    });
    r.post('/staff/learning/certificates/:id/revoke', need('enablement.manage'), async (req, res) => {
      const ctx = req.ctx;
      const c = await db.get('SELECT * FROM enablement_certificates WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!c) return notFound(ctx);
      await db.update('enablement_certificates', c.id, { status: 'revoked' });
      await ctx.audit('certificate.revoke', 'certificate', c.id, changes(c, { status: 'revoked' }));
      await ctx.redirect('/staff/learning', 'Certificate revoked.');
    });

    r.get(['/learning', '/learning.csv'], needPartner('enablement'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const rows = await db.all('SELECT * FROM enablement_certificates WHERE company_id = ? ORDER BY issued_on DESC', [p.company_id]);
      const all = await courses(true);
      const titles = new Map(all.map((c) => [c.id, c.title]));
      if (wantsCsv(req)) return sendCsv(res, 'certificates', rows, certCols(new Map([[p.company_id, p.company.name]]), titles).slice(1));
      const mine = (await courses()).filter((c) => !c.levels.length || c.levels.includes(p.company.level));
      const n = await counts(S, p.company_id);
      render(ctx, {
        title: 'Learning', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Learning'], title: 'Learning', lead: `${n.certified_people} people of ${p.company.name} are certified.` }),
        body: html`<section class="card"><h2>Courses</h2>${courseList(mine)}</section><section class="card"><h2>Your certificates</h2><p class="actions">${csvLink(ctx)}</p>${certTable(ctx, rows, new Map(), titles, false)}</section>`,
      });
    });
  },
};

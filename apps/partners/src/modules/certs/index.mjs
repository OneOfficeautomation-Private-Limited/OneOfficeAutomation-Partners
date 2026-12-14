// certs: exams per person with a pass mark and a limit on tries (design: partners portal, addition 6). A pass records a
// certificate through the enablement interface (record, its contract.md), so it counts toward the partner's level.
// Questions are written by staff as plain text: a question line, then its answers, "*" before the right one, "-" before
// the others, a blank line between questions. The right answers never leave the server.
import { html, field, raw } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, heroSlim, checkbox } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, today, parseJson, many, listChecks } from '../../lib/web.mjs';
import { csvLink, statusBadge, stats as statTiles } from '../../lib/look.mjs';

/** Questions from the staff text: [{ q, options: [..], right }] or an error text. */
export function parseQuestions(text) {
  const blocks = String(text ?? '').replace(/\r/g, '').split(/\n\s*\n/).map((b) => b.split('\n').map((l) => l.trim()).filter(Boolean)).filter((b) => b.length);
  const out = [];
  for (const [n, b] of blocks.entries()) {
    const [q, ...lines] = b;
    const options = []; let right = -1;
    for (const l of lines) {
      if (/^\*\s*/.test(l)) { if (right >= 0) return `Question ${n + 1} has more than one right answer.`; right = options.length; options.push(l.replace(/^\*\s*/, '')); } else if (/^-\s*/.test(l)) options.push(l.replace(/^-\s*/, '')); else return `Question ${n + 1}: start each answer with * (right) or - (wrong).`;
    }
    if (/^[*-]/.test(q)) return `Question ${n + 1} has no question line.`;
    if (options.length < 2 || right < 0) return `Question ${n + 1} needs at least two answers and one right answer (*).`;
    out.push({ q: q.slice(0, 500), options: options.map((o) => o.slice(0, 300)), right });
  }
  return out.length ? out : 'Write at least one question.';
}
/** The score in whole percent. */
export const score = (questions, answers) => (questions.length ? Math.round((100 * questions.filter((q, i) => Number(answers[i]) === q.right).length) / questions.length) : 0);
const addYears = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + n); return d.toISOString().slice(0, 10); };
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 19).replace('T', ' ');

async function rules(S, exam) {
  return {
    pass: Number(exam?.pass_mark) || Number(await S.settings.get('certs.pass_mark')) || 70,
    tries: Number(await S.settings.get('certs.tries')) || 3,
    years: Number(exam?.valid_years) || Number(await S.settings.get('certs.valid_years')) || 2,
  };
}
/** Tries a person used on an exam in the last 30 days. */
const triesUsed = async (S, examId, userId) => Number((await S.db.get('SELECT COUNT(*) AS n FROM certs_attempts WHERE exam_id = ? AND user_id = ? AND at >= ?', [examId, userId, daysAgo(30)]))?.n ?? 0);

/** Interface (contract.md): passes per company (or all) in a period. */
async function passes(S, companyId = null, { since = null } = {}) {
  const where = ['passed = 1']; const args = [];
  if (companyId) { where.push('company_id = ?'); args.push(companyId); }
  if (since) { where.push('at >= ?'); args.push(`${since} 00:00:00`); }
  return Number((await S.db.get(`SELECT COUNT(*) AS n FROM certs_attempts WHERE ${where.join(' AND ')}`, args))?.n ?? 0);
}

export const certsModule = {
  id: 'certs',
  name: 'Exams and certifications',
  depends: ['orgs', 'enablement'],
  migrations: [{
    id: '001',
    tables: [
      table('certs_exams', { id: 'id', title: 'str:200!', description: 'text', questions: 'json!', pass_mark: 'int', valid_years: 'int', levels: 'json', active: 'bool!=1', created_by: 'ref', created_at: 'time!', updated_at: 'time!' }, { indexes: [['active']] }),
      table('certs_attempts', { id: 'id', exam_id: 'ref!', company_id: 'ref!', user_id: 'ref!', email: 'str:254!', score: 'int!', passed: 'bool!', answers: 'json', certificate_id: 'ref', at: 'time!' }, { indexes: [['exam_id', 'user_id'], ['company_id']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'certs.view', label: 'See exams and every attempt', group: 'Partners' },
    { key: 'certs.manage', label: 'Write exams and change their pass marks', group: 'Partners' },
  ]),
  roles: staffRoles({ 'certs.view': ['partner_manager', 'channel_sales', 'readonly'], 'certs.manage': ['partner_manager'] }),
  settings: [
    { key: 'certs.pass_mark', value: 70, label: 'Pass mark of an exam (percent), unless the exam sets its own', group: 'Exams', type: 'int' },
    { key: 'certs.tries', value: 3, label: 'Tries per person and exam in 30 days', group: 'Exams', type: 'int' },
    { key: 'certs.valid_years', value: 2, label: 'Years a certificate from an exam is valid, unless the exam sets its own', group: 'Exams', type: 'int' },
  ],
  passes,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/exams', label: 'Exams', icon: 'badge', group: 'Grow', perm: 'certs.view', order: 31 }]), ...partnerMenu(ctx, [{ href: '/exams', label: 'Exams', icon: 'badge', group: 'Grow', what: 'exams', order: 31 }])],
  tiles: (ctx) => [
    has(ctx.user, 'certs.view') && { href: '/staff/exams', icon: 'star', title: 'Exams', desc: 'Exams, pass marks and who passed.' },
    ctx.partner && { href: '/exams', icon: 'star', title: 'Exams', desc: 'Take an exam; a pass counts toward your level.' },
  ].filter(Boolean),

  routes(r, S) {
    const db = S.db;
    const exams = async (all = false) => (await db.all(`SELECT * FROM certs_exams${all ? '' : ' WHERE active = 1'} ORDER BY title`)).map((e) => ({ ...e, questions: parseJson(e.questions, []), levels: parseJson(e.levels, []) }));
    const exam = async (id, all = false) => (await exams(all)).find((e) => e.id === (int(id) ?? 0)) ?? null;
    const attemptCols = (names, titles) => [['Company', (a) => names.get(a.company_id)], ['Person', (a) => a.email], ['Exam', (a) => titles.get(a.exam_id)], ['Score', (a) => a.score], ['Passed', (a) => (Number(a.passed) ? 'yes' : 'no')], ['When', (a) => a.at]];

    // ---------- staff ----------
    r.get(['/staff/exams', '/staff/exams.csv'], need('certs.view'), async (req, res) => {
      const ctx = req.ctx;
      const list = await exams(true);
      const titles = new Map(list.map((e) => [e.id, e.title]));
      const names = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
      const attempts = await db.all('SELECT * FROM certs_attempts ORDER BY id DESC LIMIT 5000');
      if (wantsCsv(req)) return sendCsv(res, 'exam-attempts', attempts, attemptCols(names, titles));
      const manage = has(ctx.user, 'certs.manage');
      const rl = await rules(S, null);
      const passed = attempts.filter((a) => Number(a.passed)).length;
      render(ctx, {
        title: 'Exams', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Exams'], title: 'Exams', lead: `A pass (${rl.pass}% unless the exam says otherwise) records a certificate in Learning, valid ${rl.years} years.` }),
        body: html`${statTiles([['exams in use', list.filter((e) => Number(e.active)).length], ['attempts', attempts.length], ['passed', passed]])}
<section class="card"><h2>Exams</h2>${grid(list, [{ label: 'Exam', cell: (e) => e.title }, { label: 'Questions', cell: (e) => e.questions.length, num: true }, { label: 'Pass mark', cell: (e) => `${e.pass_mark ?? rl.pass}%` }, { label: 'In use', cell: (e) => (Number(e.active) ? 'Yes' : 'No') },
  ...(manage ? [{ label: '', cell: (e) => form(ctx, `/staff/exams/${e.id}`, html`<input type="hidden" name="active" value="${Number(e.active) ? '0' : '1'}">${button(Number(e.active) ? 'Hide' : 'Show', { kind: 'secondary small' })}`, { cls: 'inline' }) }] : [])], { empty: 'No exams yet.' })}
${manage ? html`<details><summary>Write an exam</summary>${form(ctx, '/staff/exams', html`<div class="row">${field('Title', input('title', '', { required: true }))} ${field('Pass mark (%)', input('pass_mark', '', { type: 'number', max: 3, placeholder: String(rl.pass) }))} ${field('Valid (years)', input('valid_years', '', { type: 'number', max: 2, placeholder: String(rl.years) }))}</div>
${field('About', textarea('description', '', { rows: 2, max: 2000 }))}${field('For levels (none ticked: everyone)', await listChecks(S, 'partner_levels', 'levels', []))}
${field('Questions', textarea('questions', '', { rows: 10, required: true, max: 50000 }), 'A question line, then its answers: * before the right one, - before the others. A blank line between questions.')}<p>${button('Save the exam')}</p>`)}</details>` : ''}</section>
<section class="card"><h2>Attempts</h2><p class="actions">${csvLink(ctx)}</p>${grid(attempts.slice(0, 200), [{ label: 'Company', cell: (a) => names.get(a.company_id) ?? '' }, { label: 'Person', cell: (a) => a.email }, { label: 'Exam', cell: (a) => titles.get(a.exam_id) ?? '' }, { label: 'Score', cell: (a) => `${a.score}%`, num: true }, { label: 'Result', cell: (a) => statusBadge(Number(a.passed) ? 'passed' : 'failed') }], { empty: 'No attempts yet.' })}</section>`,
      });
    });
    r.post('/staff/exams', need('certs.manage'), async (req, res) => {
      const ctx = req.ctx;
      const b = req.body;
      const questions = parseQuestions(b.questions);
      if (typeof questions === 'string') return ctx.redirect('/staff/exams', questions, 'error');
      const pass = int(b.pass_mark); const years = int(b.valid_years);
      if (!str(b.title, 200) || (pass != null && (pass < 1 || pass > 100)) || (years != null && (years < 1 || years > 10))) return ctx.redirect('/staff/exams', 'Give a title; a pass mark from 1 to 100 and 1 to 10 years.', 'error');
      const levelCodes = (await S.lists.items('partner_levels')).map((l) => l.code);
      const row = { title: str(b.title, 200), description: str(b.description, 2000) || null, questions: JSON.stringify(questions), pass_mark: pass, valid_years: years, levels: JSON.stringify(many(b.levels).filter((x) => levelCodes.includes(x))), active: 1, created_by: ctx.user.id, created_at: now(), updated_at: now() };
      const id = await db.insert('certs_exams', row);
      await ctx.audit('exam.create', 'exam', id, changes({}, { ...row, questions: `${questions.length} questions` }));
      await ctx.redirect('/staff/exams', 'Exam saved.');
    });
    r.post('/staff/exams/:id', need('certs.manage'), async (req, res) => {
      const ctx = req.ctx;
      const e = await db.get('SELECT * FROM certs_exams WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!e) return notFound(ctx);
      const after = { active: req.body.active === '1' ? 1 : 0, updated_at: now() };
      await db.update('certs_exams', e.id, after);
      await ctx.audit('exam.update', 'exam', e.id, changes(e, { active: after.active }));
      await ctx.redirect('/staff/exams', 'Saved.');
    });

    // ---------- partner people ----------
    const forLevel = (e, p) => !e.levels.length || e.levels.includes(p.company.level);
    r.get(['/exams', '/exams.csv'], needPartner('exams'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const list = (await exams()).filter((e) => forLevel(e, p));
      const titles = new Map((await exams(true)).map((e) => [e.id, e.title]));
      const mine = await db.all('SELECT * FROM certs_attempts WHERE user_id = ? ORDER BY id DESC', [ctx.user.id]);
      if (wantsCsv(req)) return sendCsv(res, 'my-exams', mine, attemptCols(new Map(), titles).slice(1));
      const rl = await rules(S, null);
      const left = new Map();
      for (const e of list) left.set(e.id, Math.max(0, rl.tries - await triesUsed(S, e.id, ctx.user.id)));
      render(ctx, {
        title: 'Exams', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Exams'], title: 'Exams', lead: `Pass an exam to earn a certificate; it counts toward ${p.company.name}’s level. ${rl.tries} tries in 30 days.` }),
        body: html`<section class="card"><h2>Exams for you</h2>${grid(list, [{ label: 'Exam', cell: (e) => html`<strong>${e.title}</strong>${e.description ? html`<br><span class="muted small">${e.description}</span>` : ''}` }, { label: 'Questions', cell: (e) => e.questions.length, num: true }, { label: 'Tries left', cell: (e) => left.get(e.id), num: true },
  { label: '', cell: (e) => (left.get(e.id) > 0 && p.company.status === 'active' ? html`<a class="btn small" href="/exams/${e.id}">Start</a>` : '') }], { empty: 'No exams for your level yet.' })}</section>
<section class="card"><h2>Your results</h2><p class="actions">${csvLink(ctx)}</p>${grid(mine, [{ label: 'Exam', cell: (a) => titles.get(a.exam_id) ?? '' }, { label: 'Score', cell: (a) => `${a.score}%`, num: true }, { label: 'Result', cell: (a) => statusBadge(Number(a.passed) ? 'passed' : 'failed') }, { label: 'When', cell: (a) => a.at.slice(0, 10) }], { empty: 'No results yet.' })}</section>`,
      });
    });
    r.get('/exams/:id', needPartner('exams', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const e = await exam(req.params.id);
      if (!e || !forLevel(e, ctx.partner)) return notFound(ctx);
      const rl = await rules(S, e);
      if (await triesUsed(S, e.id, ctx.user.id) >= rl.tries) return ctx.redirect('/exams', `You used your ${rl.tries} tries of the last 30 days.`, 'error');
      render(ctx, {
        title: e.title,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/exams', 'Exams'], e.title], title: e.title, lead: `${e.questions.length} questions. Pass mark ${rl.pass}%.` }),
        body: html`<section class="card">${form(ctx, `/exams/${e.id}`, html`${e.questions.map((q, i) => html`<fieldset class="field"><legend><strong>${i + 1}. ${q.q}</strong></legend>${q.options.map((o, k) => html`<label class="check"><input type="radio" name="a${i}" value="${k}" required> ${o}</label><br>`)}</fieldset>`)}<p>${button('Send my answers')}</p>`)}</section>`,
      });
    });
    r.post('/exams/:id', needPartner('exams', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const e = await exam(req.params.id);
      if (!e || !forLevel(e, p)) return notFound(ctx);
      const rl = await rules(S, e);
      if (await triesUsed(S, e.id, ctx.user.id) >= rl.tries) return ctx.redirect('/exams', `You used your ${rl.tries} tries of the last 30 days.`, 'error');
      const answers = e.questions.map((_, i) => (req.body[`a${i}`] == null ? null : int(req.body[`a${i}`])));
      const pct = score(e.questions, answers);
      const passed = pct >= rl.pass;
      const row = { exam_id: e.id, company_id: p.company_id, user_id: ctx.user.id, email: ctx.user.email, score: pct, passed: passed ? 1 : 0, answers: JSON.stringify(answers), at: now() };
      const id = await db.insert('certs_attempts', row);
      await ctx.audit('exam.attempt', 'exam', e.id, { attempt: id, score: pct, passed });
      if (passed) {
        const day = today();
        const certId = await S.module('enablement').record(S, { companyId: p.company_id, email: ctx.user.email, name: ctx.user.name, title: e.title, certNo: `EX-${id}`, issuedOn: day, expiresOn: addYears(day, rl.years) }, ctx);
        await db.update('certs_attempts', id, { certificate_id: certId });
      }
      await ctx.redirect('/exams', passed ? `Passed with ${pct}%. Your certificate is in Learning.` : `${pct}%: not passed (${rl.pass}% needed).`, passed ? 'ok' : 'error');
    });
  },
};

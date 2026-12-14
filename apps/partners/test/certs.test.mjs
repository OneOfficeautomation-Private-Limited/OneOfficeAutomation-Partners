// certs: writing an exam, the question format, taking it (answers stay on the server), a pass records a certificate in
// learning that counts for levels, tries per 30 days, levels, CSV, audit, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';
import { parseQuestions, score } from '../src/modules/certs/index.mjs';

let P; let one;
const QUESTIONS = 'What runs a flow?\n* The runner\n- The browser\n\nWhere are keys kept?\n- In the repo\n* In the settings file\n- In chat';
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', technical: 'tech@one.test' } });
});
after(async () => { await P.close(); });

test('the question format', () => {
  const q = parseQuestions(QUESTIONS);
  assert.equal(q.length, 2);
  assert.equal(q[1].right, 1);
  assert.match(parseQuestions('Q?\n- a\n- b'), /one right answer/);
  assert.match(parseQuestions('Q?\n* a\n* b'), /more than one/);
  assert.match(parseQuestions('Q?\nanswer'), /start each answer/);
  assert.equal(score(q, [0, 1]), 100);
  assert.equal(score(q, [0, 0]), 50);
});

test('write, take, fail, pass, certificate, tries', async () => {
  const pm = await P.signedIn('pm@x.test');
  await pm.post('/staff/exams', { title: 'Platform basics', questions: QUESTIONS, pass_mark: '60' }, '/staff/exams');
  const e = await P.db.get('SELECT * FROM certs_exams');
  assert.ok(e && (await P.auditHas('exam.create', e.id)));
  // read-only staff cannot write one
  const ro = await P.signedIn('ro@x.test');
  assert.equal((await ro.post('/staff/exams', { title: 'X', questions: QUESTIONS }, '/staff/exams')).status, 403);

  const t = await P.signedIn('tech@one.test');
  const page = (await t.text(`/exams/${e.id}`)).body;
  assert.match(page, /Where are keys kept/);
  assert.doesNotMatch(page, /"right"/);
  await t.post(`/exams/${e.id}`, { a0: '1', a1: '0' }, `/exams/${e.id}`);
  let a = await P.db.get('SELECT * FROM certs_attempts ORDER BY id DESC');
  assert.equal(Number(a.passed), 0);
  assert.equal(a.certificate_id, null);
  await t.post(`/exams/${e.id}`, { a0: '0', a1: '1' }, `/exams/${e.id}`);
  a = await P.db.get('SELECT * FROM certs_attempts ORDER BY id DESC');
  assert.equal(Number(a.passed), 1);
  const cert = await P.db.get('SELECT * FROM enablement_certificates WHERE id = ?', [a.certificate_id]);
  assert.equal(cert.member_email, 'tech@one.test');
  assert.equal(cert.note, 'Platform basics');
  assert.ok(cert.expires_on > cert.issued_on);
  assert.equal((await P.S.module('enablement').counts(P.S, one.id)).certified_people, 1);
  assert.equal((await P.S.module('levels').standing(P.S, one.id)).metrics.certified_people, 1);
  assert.match((await t.text('/learning')).body, /Platform basics/);
  // third try is the last one (default 3 in 30 days)
  await t.post(`/exams/${e.id}`, { a0: '1', a1: '0' }, `/exams/${e.id}`);
  const r = await t.go(`/exams/${e.id}`);
  assert.equal(r.status, 303);
  assert.equal((await P.db.get('SELECT COUNT(*) AS n FROM certs_attempts')).n, 3);
  await t.post(`/exams/${e.id}`, { a0: '0', a1: '1' }, '/exams');
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM certs_attempts')).n), 3);
  assert.equal(await P.S.module('certs').passes(P.S, one.id), 1);
  assert.match((await t.text('/exams?format=csv')).body, /Platform basics/);
  assert.match((await pm.text('/staff/exams?format=csv')).body, /tech@one\.test/);
});

test('an exam for some levels only', async () => {
  const pm = await P.signedIn('pm@x.test');
  await pm.post('/staff/exams', { title: 'Strategic only', questions: QUESTIONS, levels: 'strategic' }, '/staff/exams');
  const e = await P.db.get("SELECT * FROM certs_exams WHERE title = 'Strategic only'");
  const a = await P.signedIn('admin@one.test');
  assert.doesNotMatch((await a.text('/exams')).body, /Strategic only/);
  assert.equal((await a.go(`/exams/${e.id}`)).status, 404);
});

test('CERTS=off: its pages 404; learning still works', async () => {
  await checkSwitchedOff('CERTS', ['/staff/exams', '/exams'], '/staff/learning');
});

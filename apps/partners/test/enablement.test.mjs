// enablement: courses, certificates with expiry, counts (which feed levels), scoping, CSV, audit, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';
import { today, addDays } from '../src/lib/web.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('ro@x.test', ['readonly']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', technical: 'tech@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
});
after(async () => { await P.close(); });

test('courses and certificates: staff record, partners see only their own, expired ones do not count', async () => {
  const s = await P.signedIn('pm@x.test');
  await s.post('/staff/learning/courses', { title: 'Partner basics', url: 'https://docs.oneofficeautomation.com/partners/basics', certifies: 'on' }, '/staff/learning');
  await s.post('/staff/learning/courses', { title: 'Bad link', url: 'http://not-https.example' }, '/staff/learning');
  const courses = await P.db.all('SELECT * FROM enablement_courses');
  assert.equal(courses.length, 1);
  const cid = courses[0].id;
  assert.ok(await P.auditHas('course.create', cid));
  for (const [email, expires] of [['a@one.test', addDays(today(), 300)], ['b@one.test', addDays(today(), -1)], ['a@one.test', '']]) {
    await s.post('/staff/learning/certificates', { company_id: String(one.id), course_id: String(cid), member_email: email, issued_on: addDays(today(), -10), expires_on: expires }, '/staff/learning');
  }
  await s.post('/staff/learning/certificates', { company_id: String(two.id), course_id: String(cid), member_email: 'z@two.test', issued_on: today() }, '/staff/learning');
  const n = await P.S.module('enablement').counts(P.S, one.id);
  assert.deepEqual(n, { certified_people: 1, certificates: 2 });
  const t = await P.signedIn('tech@one.test');
  const page = await t.text('/learning');
  assert.match(page.body, /Partner basics/);
  assert.match(page.body, /a@one\.test/);
  assert.doesNotMatch(page.body, /z@two\.test/);
  const csv = await t.text('/learning?format=csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.doesNotMatch(csv.body, /two\.test/);
  const ro = await P.signedIn('ro@x.test');
  assert.match((await ro.text('/staff/learning?format=csv')).body, /z@two\.test/);
  assert.equal((await ro.post('/staff/learning/courses', { title: 'X', url: 'https://x.example' }, '/staff/learning')).status, 403);
});

test('ENABLEMENT=off: its pages 404; levels still work and count no certificates', async () => {
  const S = await checkSwitchedOff('ENABLEMENT', ['/staff/learning', '/learning'], '/staff/levels');
  assert.equal(S.module('enablement'), undefined);
});

// The import script as it is run on the server: wrong use, an unreadable or wrong file, no key, sending to the running
// portal (right and wrong key), and --direct into a SQLite database (run twice: nothing twice, the same checksum).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '@ooa-portals/portal-core/db.mjs';
import { startPortal, KEY_COM } from './helpers.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPORT = {
  // .com's column names: the company name is in "company"
  partner_orgs: [{ id: 'cli-org-1', company: 'Cli One', status: 'active', country: 'India' }, { id: 'cli-org-2', company: 'Cli Two', status: 'active', country: 'India' }],
  partner_users: [], deals: [], leads: [],
};
let dir; let P;

/** Runs the script with only the given settings (no settings of the test run leak in). */
const run = (args, env = {}) => new Promise((ok) => {
  execFile(process.execPath, ['scripts/partners-import.mjs', ...args], { cwd: appDir, env: { PATH: process.env.PATH, ...env }, timeout: 60000 }, (err, stdout, stderr) => {
    ok({ code: err ? err.code : 0, stdout, stderr });
  });
});

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'partners-cli-'));
  await writeFile(path.join(dir, 'export.json'), JSON.stringify(EXPORT));
  await writeFile(path.join(dir, 'broken.json'), '{ not json');
  await writeFile(path.join(dir, 'wrong.json'), JSON.stringify({ partner_orgs: { id: 1 } }));
  P = await startPortal({ env: { SERVICE_KEY_COM: KEY_COM } });
});
after(async () => {
  await P.close();
  await rm(dir, { recursive: true, force: true });
});

test('wrong use: no file, a file that cannot be read, a file that is not an export, no key', async () => {
  let r = await run([]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Usage: node scripts\/partners-import\.mjs <export\.json> \[--direct\]/);
  r = await run([path.join(dir, 'missing.json')]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Cannot read .*missing\.json/);
  r = await run([path.join(dir, 'broken.json')]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Cannot read .*broken\.json/);
  r = await run([path.join(dir, 'wrong.json')]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /partner_orgs must be a list/);
  r = await run([path.join(dir, 'export.json')], { SERVICE_KEY_COM: 'too-short' });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Set SERVICE_KEY_COM/);
});

test('sending to the running portal: counts and checksum; a wrong key is refused', async () => {
  let r = await run([path.join(dir, 'export.json')], { SERVICE_KEY_COM: KEY_COM, PARTNERS_URL: P.base });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Imported: 2 orgs/m);
  assert.match(r.stdout, /^Checksum of the ids: [0-9a-f]{64}$/m);
  assert.ok(await P.S.module('orgs').companyByComId(P.S, 'cli-org-2'));
  r = await run([path.join(dir, 'export.json')], { SERVICE_KEY_COM: 'w'.repeat(40), PARTNERS_URL: P.base });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /The portal answered 401/);
});

test('--direct writes into the database in the settings; a second run makes no duplicates', async () => {
  // SQLite locally and in the SQLite job; on MySQL (where Node 20 has no SQLite) the second test database, emptied first
  const mysql = process.env.TEST_DB === 'mysql';
  const data = path.join(dir, 'data');
  const dbCfg = mysql
    ? { dialect: 'mysql', host: process.env.DB_HOST ?? '127.0.0.1', port: Number(process.env.DB_PORT ?? 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME_2 }
    : { dialect: 'sqlite', file: path.join(data, 'partners.sqlite') };
  const env = mysql
    ? { PARTNERS_DATA_DIR: data, DB_DIALECT: 'mysql', DB_HOST: dbCfg.host, DB_PORT: String(dbCfg.port), DB_USER: dbCfg.user, DB_PASSWORD: dbCfg.password, DB_NAME: dbCfg.database }
    : { PARTNERS_DATA_DIR: data };
  if (mysql) {
    assert.match(dbCfg.database ?? '', /_test$/, 'DB_NAME_2 must be a test database (it is emptied)');
    const db = await createDb(dbCfg);
    try { for (const row of await db.all('SHOW TABLES')) await db.exec(`DROP TABLE \`${Object.values(row)[0]}\``); } finally { await db.close(); }
  }
  const first = await run([path.join(dir, 'export.json'), '--direct'], env);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /^Imported: 2 orgs/m);
  const second = await run([path.join(dir, 'export.json'), '--direct'], env);
  assert.equal(second.code, 0, second.stderr);
  const sum = (o) => o.stdout.match(/Checksum of the ids: (\w+)/)[1];
  assert.equal(sum(second), sum(first));
  const db = await createDb(dbCfg);
  try {
    assert.deepEqual((await db.all("SELECT name FROM orgs_companies WHERE name LIKE 'Cli %' ORDER BY name")).map((r) => r.name), ['Cli One', 'Cli Two']);
  } finally { await db.close(); }
});

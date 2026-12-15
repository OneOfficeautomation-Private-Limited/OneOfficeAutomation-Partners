// The one-time move of partner data from oneofficeautomation.com (plan 5.3):
//   node scripts/partners-import.mjs <export.json>            sends the file to the running portal (POST /api/service/import)
//   node scripts/partners-import.mjs <export.json> --direct   writes straight into the database in the settings (portal stopped)
// The file is .com's export: { partner_orgs, partner_users, deals, leads } with .com's column names. Keyed by the .com ids,
// so running it again makes no duplicates. Prints the counts and the checksum of the ids to compare with .com's.
// Sending needs SERVICE_KEY_COM (the same key the portal has) and PARTNERS_URL (default http://127.0.0.1:<PARTNERS_PORT or 3103>).
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { exportProblem, runImport } from '../src/lib/importer.mjs';

/** The export file's bytes as JSON: must be UTF-8 (a leading byte-order mark is taken off). */
export function parseExport(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new Error('the file is not UTF-8. Save it as UTF-8 and try again.'); }
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}

export async function sendImport(data, { url, key, fetch = globalThis.fetch }) {
  const res = await fetch(`${url.replace(/\/$/, '')}/api/service/import`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(data), signal: AbortSignal.timeout(300000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`The portal answered ${res.status}: ${body.detail ?? body.error ?? 'no detail'}`);
  return body;
}

async function direct(data) {
  const { createDb } = await import('@ooa-portals/portal-core/db.mjs');
  const { createApp } = await import('@ooa-portals/portal-core/app.mjs');
  const { configFromEnv } = await import('../src/config.mjs');
  const { modulesFor } = await import('../src/modules/index.mjs');
  const config = configFromEnv();
  await mkdir(config.dataDir, { recursive: true });
  const db = await createDb(config.db);
  const quiet = { info() {}, warn: (m) => console.warn(m), error: (m) => console.error(m) };
  try {
    const { S } = await createApp({ db, config, modules: modulesFor(config.env, quiet), log: quiet });
    return await runImport(S, data, null);
  } finally { await db.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) { console.error('Usage: node scripts/partners-import.mjs <export.json> [--direct]'); process.exit(2); }
  let data;
  try { data = parseExport(await readFile(file)); } catch (e) { console.error(`Cannot read ${file}: ${e.message}`); process.exit(2); }
  const problem = exportProblem(data);
  if (problem) { console.error(problem); process.exit(2); }
  try {
    let out;
    if (args.includes('--direct')) out = await direct(data);
    else {
      const key = process.env.SERVICE_KEY_COM;
      if (!key || key.length < 32) { console.error('Set SERVICE_KEY_COM (the key the portal has, 32 characters or more), or use --direct.'); process.exit(2); }
      out = await sendImport(data, { url: process.env.PARTNERS_URL || `http://127.0.0.1:${process.env.PARTNERS_PORT || 3103}`, key });
    }
    console.log(`Imported: ${Object.entries(out.counts).map(([k, v]) => `${v} ${k}`).join(', ')}.`);
    console.log(`Checksum of the ids: ${out.checksum}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}

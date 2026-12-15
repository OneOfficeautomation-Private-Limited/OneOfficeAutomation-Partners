// The one-time move from oneofficeautomation.com (plan 5.3, API 2.4). The export file holds .com's rows with .com's column
// names: { partner_orgs: [...], partner_users: [...], deals: [...], leads: [...] }. Every enabled module with an
// `importFrom(S, data, by)` hook takes its part (orgs: companies, team: people, onboarding: applications, deals: deals), in
// module order (orgs first: the others depend on it). Keyed by the .com ids, so running it twice makes no duplicates.
import { createHash } from 'node:crypto';

export const EXPORT_KEYS = ['partner_orgs', 'partner_users', 'deals', 'leads'];

/** Checks the shape of an export file; returns a problem text or null. */
export function exportProblem(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'The file is not a JSON object.';
  for (const k of EXPORT_KEYS) {
    if (data[k] !== undefined && !Array.isArray(data[k])) return `${k} must be a list.`;
    for (const row of data[k] ?? []) if (!row || typeof row !== 'object' || !String(row.id ?? '').trim()) return `Every row of ${k} needs an id.`;
  }
  return null;
}

/** sha256 (hex) of the sorted ids, one per line. */
export const idsChecksum = (ids) => createHash('sha256').update([...ids].map(String).sort().join('\n')).digest('hex');

/** The export with each list keeping only the first row of every id (later rows with the same id are left out). */
export function firstRowPerId(data) {
  const out = { ...data };
  for (const k of EXPORT_KEYS) {
    if (!Array.isArray(data[k])) continue;
    const seen = new Set();
    out[k] = data[k].filter((row) => !seen.has(String(row.id)) && seen.add(String(row.id)));
  }
  return out;
}

/** Runs the import. Returns { counts: { orgs, people, deals, applications }, checksum } (ids of the rows now present).
 *  An id that is in a list twice is taken once (the first row wins), so the counts and checksum match what is written. */
export async function runImport(S, data, by = null) {
  const problem = exportProblem(data);
  if (problem) { const e = new Error(problem); e.status = 422; throw e; }
  data = firstRowPerId(data);
  const counts = { orgs: 0, people: 0, deals: 0, applications: 0 };
  const present = [];
  for (const m of S.modules) {
    if (!S.enabled.has(m.id) || typeof m.importFrom !== 'function') continue;
    const got = await m.importFrom(S, data, by);
    for (const [k, v] of Object.entries(got?.counts ?? {})) counts[k] = (counts[k] ?? 0) + v;
    present.push(...(got?.ids ?? []));
  }
  const out = { counts, checksum: idsChecksum(present) };
  await S.audit(by, 'import.com', 'import', null, out);
  return out;
}

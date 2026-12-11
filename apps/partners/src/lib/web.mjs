// Small helpers the modules share: CSV switch, JSON errors for /api/, dates, lists with "Other", choices, service calls.
import { express } from '@ooa-portals/portal-core/app.mjs';
import { html, raw, select } from '@ooa-portals/portal-core/html.mjs';

export const jsonBody = express.json({ limit: '5mb' });
/** A list page answers CSV with ?format=csv (or a path ending in .csv). */
export const wantsCsv = (req) => req.query.format === 'csv' || req.path.endsWith('.csv');
/** An error answer of the APIs (partners-licences-api.md: { error, detail }). */
export const apiError = (res, status, error, detail = '') => res.status(status).json({ error, detail });

export const today = (d = new Date()) => d.toISOString().slice(0, 10);
export const addDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return today(d); };
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const parseJson = (s, fallback) => { if (s == null || s === '') return fallback; if (typeof s !== 'string') return s; try { return JSON.parse(s); } catch { return fallback; } };
export const slugify = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
export const placeholders = (list) => list.map(() => '?').join(', ');
/** Several values of one form field (checkboxes): always an array of trimmed strings. */
export const many = (v, max = 60) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x).trim().slice(0, max)).filter(Boolean);
/** A number from a text ("12,500" -> 12500), or null. */
export const num = (v) => { const t = String(v ?? '').trim(); const n = Number(t.replace(/[^0-9.-]/g, '')); return t !== '' && /\d/.test(t) && Number.isFinite(n) ? n : null; };
export const urlOk = (u) => !u || /^https:\/\/[^\s<>"]+$/.test(u);

/** A choice from an editable list, always with "Other" and a text box for it. */
export async function listChoice(S, list, name, current, other = '') {
  const items = await S.lists.items(list);
  const opts = items.map((i) => ({ value: i.code, label: i.label }));
  if (!opts.some((o) => o.value === 'other')) opts.push({ value: 'other', label: 'Other' });
  return html`${select(name, opts, current, { empty: 'Choose…' })} <input type="text" name="${name}_other" value="${other ?? ''}" maxlength="100" placeholder="If Other: say what" aria-label="Other: say what">`;
}
/** The code from a list field and its "Other" text; an unknown code becomes "other" with the code as its text. */
export async function listValue(S, list, body, name) {
  const code = String(body[name] ?? '').trim().slice(0, 60);
  const other = String(body[`${name}_other`] ?? '').trim().slice(0, 100);
  if (!code) return { code: null, other: null };
  const known = (await S.lists.items(list)).some((i) => i.code === code);
  return known && code !== 'other' ? { code, other: null } : { code: 'other', other: other || (known ? null : code) };
}
export async function listLabel(S, list, code, other) {
  if (!code) return '';
  if (code === 'other') return other ? `Other: ${other}` : 'Other';
  return S.lists.label(list, code);
}
/** Checkboxes for several codes of a list. */
export async function listChecks(S, list, name, selected = []) {
  const items = await S.lists.items(list);
  return checks(name, items.map((i) => ({ value: i.code, label: i.label })), selected);
}
export const checks = (name, options, selected = []) => html`<span class="checks">${options.map((o) => html`<label class="check"><input type="checkbox" name="${name}" value="${o.value}"${raw(selected.includes(o.value) ? ' checked' : '')}> ${o.label}</label> `)}</span>`;

/** Calls another service (plan section 7) with its key. Returns { status, body } or { status: 0, error }. */
export async function callService(S, url, { key, method = 'GET', body, timeoutMs = 8000 } = {}) {
  const f = S.config.fetch ?? globalThis.fetch;
  try {
    const res = await f(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let out = null;
    try { out = await res.json(); } catch { out = null; }
    return { status: res.status, body: out };
  } catch (e) { return { status: 0, error: e.message }; }
}

/** E-mail addresses of active staff with a permission (for notices). */
export async function staffWith(S, perm) {
  return (await S.db.all(`SELECT DISTINCT u.email FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id
    WHERE rp.permission = ? AND u.status = 'active'`, [perm])).map((r) => r.email);
}

// old codes the runtime still names (East Germany shows as "Germany", ...): never picked for a name
const HISTORIC = new Set(['DD', 'YU', 'CS', 'SU', 'ZR', 'BU', 'TP', 'FX', 'NT', 'DY', 'HV', 'NH', 'RH', 'VD', 'YD', 'AN', 'QU']);
/** The ISO code for a country written as a code ("IN") or a name ("India"), or null. */
export function countryCode(text, list) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (/^[A-Za-z]{2}$/.test(t) && list.some((c) => c.value === t.toUpperCase())) return t.toUpperCase();
  const hits = list.filter((c) => c.label.toLowerCase() === t.toLowerCase());
  return (hits.find((c) => !HISTORIC.has(c.value)) ?? hits[0])?.value ?? null;
}

/** The currencies list (several modules use it; each declares it so it exists while any of them is on). */
export const CURRENCIES_LIST = { name: 'currencies', label: 'Currencies', items: [{ code: 'USD', label: 'US dollar (USD)' }, { code: 'EUR', label: 'Euro (EUR)' }, { code: 'GBP', label: 'Pound sterling (GBP)' }, { code: 'INR', label: 'Indian rupee (INR)' }, { code: 'AED', label: 'UAE dirham (AED)' }, { code: 'other', label: 'Other' }] };

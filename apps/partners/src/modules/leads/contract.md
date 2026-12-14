# leads (switch `LEADS`, needs `orgs`)

Customer enquiries offered to partners. Table `leads_leads`, statuses `new` (in the queue) -> `offered` -> `accepted`
-> `contacted` -> `won` / `lost`. A lead goes to the best active partner (`rank`): same country (then region, list
`partner_regions`), then higher level, then products named in `finder.profile` (when finder is on), then the fewest open
leads; a partner that returned it is not offered it again. Setting `leads.auto_offer` (on) offers new and returned leads
at once; staff may offer to a partner by hand.

The partner accepts within `leads.accept_days` (2) working days and makes first contact within `leads.contact_days`
(30). The hourly job (`leads-time`) takes back a lead out of time and offers it on. Contact details show to the partner
only after it accepts.

## Interface (`S.module('leads')`)

- `rank(S, lead)`: `[{ company, place, level, skill, open }]`, best first.

## Events

- Emits `lead.won`, `lead.lost` `{ lead_id, company_id }`.

## Addresses

- `POST /api/service/leads` (key `com`): `{ company, contact_name?, contact_email?, phone?, country?, region?, product?,
  message?, ref? }` -> `201 { id, offered_to }` (`ref` makes it idempotent: `{ id, status, duplicate: true }`).
- Staff (`leads.view`, add and offer with `leads.manage`): `/staff/leads` (CSV).
- Partner (partner admin, sales): `/leads` (CSV), accept, return, first contact, won or lost.

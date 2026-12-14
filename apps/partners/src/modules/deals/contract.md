# deals (switch `DEALS`, needs `orgs`)

Deal registration: clash check (same customer domain or name as an open deal of any partner: both are flagged, only
staff see the other deal), approve with a protection period (setting `deals.protection_days`, default 90) or decline
with a reason, stages (list `deal_stages`, with Other), stage history, reminders before the protection ends (setting
`deals.remind_days`, job `protection`, e-mail `deals.expiring`) and `expired` after it. Tables `deals_deals`,
`deals_stage_history`. Lists `deal_stages`, `currencies`.

## Interface (`S.module('deals')`)

- `stats(S, companyId?, { since? })`: `{ total, by_status, by_stage, open_value, won_value, won }`.
- `list(S, companyId?)`: deal rows, newest first.
- `domainOf(text)`: the domain of a website or e-mail address.
- `open(S, { companyId, customer, country?, value?, currency?, protectedUntil, notes?, source }, by?)`: an approved deal
  brought by another module (a renewal); no clash check. Returns the id; sends `deal.approved`.

## Events it emits

- `deal.registered` `{ deal, flagged }`, `deal.approved` `{ deal }`, `deal.declined` `{ deal, reason }`,
  `deal.won` `{ deal }` (customers listens), `deal.lost`, `deal.expired`.
  `deal` = `{ id, company_id, customer: { name, domain, country, contact_name, contact_email }, value, currency, status, protected_until }`.

## Addresses

- Staff: `/staff/deals` (CSV, filters, flagged), `/staff/deals/<id>`. Partner (partner admin, sales): `/deals` (CSV),
  `/deals/new` (active companies only), `/deals/<id>`.

# incentives (switch `INCENTIVES`, needs `orgs`)

Records, claims and statements only: no payments are made here. Tables `incentives_entries` (amounts in cents with a
currency, list `currencies` with Other), `incentives_claims` (partner asks, finance approves or declines with a reason;
approval makes an entry), `incentives_statements` (totals per currency for a period range). Kinds: list `incentive_kinds`.

## Interface (`S.module('incentives')`)

- `totals(S, companyId, fromPeriod, toPeriod)`: `{ <currency>: cents }` (periods `YYYY-MM`).

## Events

- Emits `incentives.claim_approved`, `incentives.claim_declined` `{ claim_id, company_id }`,
  `incentives.statement_made` `{ statement_id, company_id, from, to, totals }`.

## Addresses

- Staff (`incentives.view`, change with `incentives.manage`, finance): `/staff/incentives` (CSV; `?list=claims` for claims),
  `/staff/incentives/statements/:id` (CSV).
- Partner (partner admin, finance): `/incentives` (CSV), claims (active companies only), `/incentives/statements/:id`
  (own company only, CSV).

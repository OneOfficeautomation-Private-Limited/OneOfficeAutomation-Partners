# funds (switch `FUNDS`, needs `orgs`)

Marketing funds: request, approval, proof, claim. Table `funds_requests`, statuses `submitted` -> `approved` / `declined`
-> `proof_sent` -> `claim_approved` (a refused claim goes back to `approved`); `lapsed` when no claim came by
`claim_by` (activity date + `funds.claim_days`, 60; daily job `funds-lapse`). List `fund_activities` (with Other).

Each company has a yearly budget by level: setting `funds.budgets` (JSON, level code -> whole units of
`funds.currency`; default registered 0, certified 2,000, strategic 10,000 USD). A request and its approval must fit what is
left. Records only: no payment is made here.

## Interface (`S.module('funds')`)

- `budget(S, company, year?)`: `{ currency, budget, used, left }` in hundredths.

## Events

- Emits `funds.claim_approved` `{ request_id, company_id, amount_cents, currency }`.

## Addresses

- Staff (`funds.view`, decide with `funds.decide`): `/staff/funds` (CSV), `/staff/funds/<id>/proof`.
- Partner (partner admin, finance): `/funds` (CSV), ask, claim with proof, `/funds/<id>/proof`.

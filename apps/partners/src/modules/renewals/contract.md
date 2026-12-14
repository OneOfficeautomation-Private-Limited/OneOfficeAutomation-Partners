# renewals (switch `RENEWALS`, needs `orgs`, `deals`, `customers`)

Customers whose licences end soon become renewal deals for the partner that looks after them. Table
`renewals_renewals` (one row per company, customer and end date). A daily job (`renewals`), or "Check now" on the staff
page, reads `customers.licences(S, code)` for every active company (licences portal, `next_expiry` per customer) and,
when the end is within `renewals.open_days` (90), opens an approved deal with `deals.open(...)`, protected until that
date, and e-mails the partner admin and sales people (template `renewals.opened`).

## Interface (`S.module('renewals')`)

- `scan(S, by?)`: `{ checked, opened, problems }`.

## Events

- Listens to `deal.won`, `deal.lost`, `deal.expired`: the renewal of that deal takes the same result.

## Addresses

- Staff (`renewals.view`, "Check now" with `renewals.manage`): `/staff/renewals` (CSV).
- Partner (partner admin, sales): `/renewals` (CSV).

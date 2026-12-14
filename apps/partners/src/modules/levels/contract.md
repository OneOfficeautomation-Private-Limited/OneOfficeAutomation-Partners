# levels (switch `LEVELS`, needs `orgs`)

The rules for each partner level and the yearly review. Tables `levels_rules` (one row per level of the list
`partner_levels`), `levels_reviews` (each decision, with the numbers it was based on). The level itself is kept by `orgs`.

## Interface (`S.module('levels')`)

- `standing(S, companyId, year?)`: `{ metrics: { certified_people, deals_won, won_value }, suggested }`. The numbers come
  only from `enablement.counts` and `deals.stats`; a module that is off counts as 0.
- `rules(S)`: `[{ level, label, min_certified, min_deals_won, min_won_value }]`, lowest level first (0 where no rule is set).

## Uses

- `orgs.setLevel(S, id, level, by, note)` to record a change (orgs emits `level.changed`).

## Addresses

- Staff (`levels.view`, change with `levels.manage`): `/staff/levels` (rules), `/staff/levels/review` (CSV),
  `/staff/levels/history` (CSV). Partner (everyone): `/level`.

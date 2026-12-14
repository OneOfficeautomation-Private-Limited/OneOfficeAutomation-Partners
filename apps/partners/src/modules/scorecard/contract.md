# scorecard (switch `SCORECARD`, needs `orgs`)

A partner's numbers for the year against its targets, and the yearly joint plan. Table `scorecard_plans` (one per
company and year; `draft` -> `agreed`; a change makes it a draft again).

The numbers come only from interfaces: `deals.stats` (deals won, value won, open pipeline), `enablement.counts`
(certified people), `certs.passes` (exams passed), `funds.budget` (marketing funds used). A module that is off shows
"-". Targets: the plan's, or else the rules of the next level (`levels.rules`; the top level aims at its own rules).

## Interface (`S.module('scorecard')`)

- `card(S, company, year?)`: `{ year, level, aim, aimLabel, rows: [{ key, label, value, target }], plan }`.

## Events

- Emits `scorecard.plan_agreed` `{ company_id, year }`.

## Addresses

- Staff (`scorecard.view`, targets and agreeing with `scorecard.manage`): `/staff/scorecards` (CSV, `?year=`),
  `/staff/scorecards/<company id>`.
- Partner (partner admin, sales, finance): `/scorecard`; the partner admin writes the plan (active companies only).

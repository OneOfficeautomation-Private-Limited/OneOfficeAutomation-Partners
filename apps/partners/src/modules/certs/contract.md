# certs (switch `CERTS`, needs `orgs`, `enablement`)

Exams with a pass mark (setting `certs.pass_mark`, default 70, or the exam's own), tries per person and exam in 30 days
(setting `certs.tries`, default 3) and a validity (setting `certs.valid_years`, default 2, or the exam's own). Tables
`certs_exams` (questions as JSON; the right answers stay on the server), `certs_attempts`. An exam can be for some levels
only (list `partner_levels`).

A pass calls `enablement.record(...)` (enablement's contract.md), so the certificate shows in Learning and counts toward
the level through `enablement.counts`.

## Interface (`S.module('certs')`)

- `passes(S, companyId?, { since? })`: the number of passed attempts.

## Addresses

- Staff (`certs.view`, change with `certs.manage`): `/staff/exams` (CSV of attempts), write and hide exams.
- Partner (everyone in the company): `/exams` (CSV of own results), `/exams/<id>` (take it; active companies only).

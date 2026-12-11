# reports (switch `REPORTS`, needs `orgs`)

Dashboards and CSV. No tables: everything comes from the other modules' interfaces, and a part whose module is off shows 0.

## Uses

- `orgs.companies`, `deals.stats`, `deals.list`, `enablement.counts`, `customers.count`, `compliance.summary`.

## Addresses

- Staff (`reports.view`): `/staff/reports` (CSV, one row per company).
- Partner (partner admin): `/reports` (CSV of the company's numbers; `?list=deals&format=csv` for its deals).

# finder (switch `FINDER`, needs `orgs`)

The public partner finder, built on the directory. Table `finder_profiles` (one per company: opted in, headline,
skills, industries, contact page, hidden by staff with a reason). Lists `finder_industries`, `finder_skills` (the
skill codes are also what `leads` matches a lead's product against).

A partner is listed when its partner admin opts in, the company is active and in the directory (`listed` in orgs),
its level is in `finder.levels` (JSON; default certified and strategic) and staff have not hidden it. No e-mail
addresses are shown; the contact button goes to the partner's contact page or website.

## Interface (`S.module('finder')`)

- `profile(S, companyId)`: `{ opted_in, hidden, headline, products, industries, contact_url }` or null.

## Addresses

- Public, no sign-in: `/find` (filters `region`, `country`, `industry`, `skill`, `level`), `/find/<code>`,
  `GET /api/finder` (same filters; JSON for .com).
- Partner admin: `/finder` (opt in, edit the listing).
- Staff (`finder.view`, hide and show with `finder.manage`): `/staff/finder` (CSV).

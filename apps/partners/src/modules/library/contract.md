# library (switch `LIBRARY`, needs `orgs`)

Files for partners (sales kits, logos, price lists) with all their versions. Tables `library_files` (who sees it: levels
and partner types, none ticked means every partner), `library_versions` (each upload; the file itself is in portal-core's
`files`, with its type allowlist, size limit and virus scan). Categories: list `library_categories` with Other. Every
download is audited (`library.download`).

## Interface

None.

## Events

- Emits `library.updated` `{ library_file_id, version }`.

## Addresses

- Staff (`library.manage`): `/staff/library` (CSV), `/staff/library/:id`, versions, `/staff/library/:id/v/:version`.
- Partner (everyone): `/library`, `/library/:id/download` (only files meant for the company's level and type).

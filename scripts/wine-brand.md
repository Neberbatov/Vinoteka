# Brand and manufacturer (#16)

| Surface | Brand | Manufacturer printed on the back label |
| --- | --- | --- |
| Journal / backup JSON / outbox / bot import RPC payload | `brand` | `winery` (existing key, not a winery-directory reference) |
| Shared catalog row | `brand` | `winery` (existing column) |
| Telegram paired-label draft | `brand` | `producer` (mapped to `winery` by `telegram_save.py`) |

Unknown values stay blank; a blank journal brand is serialized by omitting `brand`, including during an edit that clears it. Neither field fills the other, and neither is the wine's name or line. For example: `CHATEAU TAMAGNE` / `ООО «Кубань-Вино»`. Existing wines and backups need no data rewrite. Catalog submissions and the catalog-to-journal RPC keep explicit allowlists; individual scores, notes, prices, photos and tasting status are not shared. Catalog publication, duplicate rules and vintage linking are unchanged by this migration (#13 can build on these fields).

## Release order (only with explicit approval)

1. Use the existing Vinoteka storage schema. For a fresh install apply the private `vinoteka-storage.sql` first; **then** apply `scripts/vinoteka-catalog-brand.sql`. Reapply the brand migration if the private base script is rerun, because it defines the old recommendation RPC. Verify PostgREST sees the column before shipping the PWA. No backfill or new grants are needed.
2. With the existing Telegram pairing schema and bot role in place, apply `scripts/vinoteka-bot-import.sql` (also safe to rerun on an installation with the previous import function). Its RPC signature and grants are unchanged, and old manufacturer-only payloads still work.
3. Publish the PWA as a coordinated shell update with a new cache/version. Changed shell assets: `index.html`, `app.js`, `catalog.css`, `catalog.js`, `cloud.js`, `shared-catalog.js`. Make sure clients editing branded wines are updated: old versions that rewrite their journal snapshot do not serialize `brand`.
4. Deploy the changed `scripts/telegram_save.py` with the compatible existing bot worker and its normal dependencies, then restart it separately. The Telegram draft already distinguishes `producer` and `brand`; #12/#13 should reuse the mapping above, not reverse it. Without the upgraded SQL, the old RPC drops `brand` and rejects drafts lacking a manufacturer. No bot role or account re-linking is required. The import remains text-only.
5. After release, verify an authenticated catalog read/recommend and a confirmed Telegram import in a linked test account, and verify both fields survive a reload on a second device. The mock and in-memory checks do not replace these.

## Local regression checks

- `node --test`
- `PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s tests -p '*_test.py'`
- `node e2e/offline-wine-save.cjs` with `playwright-core` and a compatible Chromium as documented in the script. It routes cloud calls to a mock.
- `VINOTEKA_STORAGE_SQL=/absolute/path/to/vinoteka-storage.sql node e2e/brand-migrations.cjs` with `@electric-sql/pglite` available. The private file is read only; PostgreSQL runs in memory.
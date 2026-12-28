# Schema changes

Use an empty database for the first public installation. The new sequence starts with `0000_initial.sql`. Always preserve existing volumes and their matching app versions. A pre-release database with a different history requires a separate conversion. Never clear the migration ledger or run the initial SQL over existing tables.

Edit the SQLite definitions in `packages/server/db/app-schema.ts` and `auth-schema.ts`. Node and D1 share the ordered SQL files in `packages/server/db/migrations`. Node checks the filenames and checksums at startup. Keep existing SQL immutable.

Run `pnpm db:generate` and review the next numbered file. The Drizzle snapshot tracks the declared schema. The SQL also maintains transaction checks, maintenance locks, upload receipts, search index, workspace journal and triggers. Preserve these when rebuilding tables. A second generation should report no schema changes.

Keep extension SQL out of the standard build. Node matches applied migrations by filename and checksum, then runs missing files in filename order. A newly enabled extension can sort before an already applied core migration. Keep filenames unique across both directories.

Before upgrading, stop writers, including room checkpoints and scheduled jobs, and back up the database, journals and files together. Restore that backup and the matching server together for rollback.

Verify the baseline on a fresh installation. Accept an invitation and check that a retry creates no duplicate grant. Use `##` to find a heading, edit it and search again after saving. Check that sync reports the edit, `transaction_checks` stays empty and `PRAGMA index_list('workspace_changes')` includes `change_by_structure`.

For a table rebuild, Node disables cascading foreign key actions on the isolated migration connection before starting the transaction. It checks referential integrity before committing and rolls back the whole upgrade on a violation. Include populated child rows in upgrade tests.

Run `pnpm exec vitest run test/server/sqlite-migrations.test.ts` and `pnpm test:sqlite`. Apply the migrations twice to [local D1](worker.md). The second run should find nothing to apply. Check a populated copy as well as an empty database before deploying.

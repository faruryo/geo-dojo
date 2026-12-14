// Cleanup "所属未定地" GIS残骸 from municipality_master.
// Defaults to a read-only SELECT dry-run preview.
// Pass --execute to delete matching rows (and --allow-remote when DATABASE_URL is non-local).
import { config } from 'dotenv';
config({ path: '.env.local' });
import postgres from 'postgres';
import { assertCleanupAllowed, parseCleanupArgs, type CleanupCliOptions } from './lib/bootstrap-guards';

async function main(url: string, options: CleanupCliOptions) {
  assertCleanupAllowed(url, options);

  const sql = postgres(url, { prepare: false });
  try {
    if (!options.execute) {
      const matched = await sql`
        SELECT code, name, prefecture
        FROM municipality_master
        WHERE code ~ '^.{2}000$' OR name LIKE '%所属未定地%'
        ORDER BY code
      `;
      console.log(`[cleanup] DRY RUN — 0 rows deleted. Matched ${matched.length} rows:`);
      for (const r of matched) console.log(`  ${r.code} ${r.name}(${r.prefecture})`);
      if (matched.length > 0) {
        console.log('[cleanup] Re-run with --execute to delete (and --allow-remote for non-local DBs).');
      }
      return;
    }

    const deleted = await sql`
      DELETE FROM municipality_master
      WHERE code ~ '^.{2}000$' OR name LIKE '%所属未定地%'
      RETURNING code, name, prefecture
    `;
    console.log(`[cleanup] Deleted ${deleted.length} rows:`);
    for (const r of deleted) console.log(`  ${r.code} ${r.name}(${r.prefecture})`);
  } finally {
    await sql.end();
  }
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL not set');

const options = parseCleanupArgs(process.argv.slice(2));
main(databaseUrl, options).catch((error: unknown) => {
  console.error('[cleanup] failed:', error);
  process.exitCode = 1;
});

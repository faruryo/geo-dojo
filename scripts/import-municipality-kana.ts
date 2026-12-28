// scripts/data/municipality-kana-seed.json を読み込み、municipality_master.kana を
// code 単位で UPDATE する独立スクリプト。
// sync-municipality-master.ts は既定で親市名を保持する（--overwrite-seed-names 指定時のみ
// municipalities.json の名称を上書きする）が、kana 投入は引き続き独立スクリプトとして管理する。
// Run: pnpm tsx scripts/import-municipality-kana.ts
import { config } from 'dotenv';
config({ path: '.env.local' });

import * as fs from 'fs';
import * as path from 'path';
import postgres from 'postgres';
import { chunkArray } from './lib/bootstrap-guards';

const SEED_PATH = path.join(__dirname, 'data', 'municipality-kana-seed.json');
const BATCH_SIZE = 200;

function parseKanaSeed(json: string): Record<string, string> {
  const value: unknown = JSON.parse(json);
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    !Object.values(value).every((entry) => typeof entry === 'string')
  ) {
    throw new Error('municipality kana seed must be an object of string values');
  }
  return Object.fromEntries(Object.entries(value));
}

async function main() {
  const seed = parseKanaSeed(fs.readFileSync(SEED_PATH, 'utf-8'));
  const entries = Object.entries(seed);
  console.log(`[import] loaded ${entries.length} codes from ${SEED_PATH}`);

  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL not set');
  const sql = postgres(url, { prepare: false });

  try {
    console.log('[import] updating rows in batched transaction...');
    const batches = chunkArray(entries, BATCH_SIZE);
    const updated = await sql.begin(async (tx) => {
      let total = 0;
      for (const batch of batches) {
        const codes = batch.map(([code]) => code);
        const kanas = batch.map(([, kana]) => kana);
        const result = await tx.unsafe(
          'UPDATE municipality_master AS m SET kana = v.kana FROM unnest($1::text[], $2::text[]) AS v(code, kana) WHERE m.code = v.code',
          [codes, kanas],
        );
        total += result.count;
      }
      return total;
    });
    console.log(`[import] updated ${updated} / ${entries.length} rows (${batches.length} batches)`);

    const [{ count: nullCount }] = await sql<{ count: string }[]>`
      SELECT COUNT(*) FROM municipality_master WHERE kana IS NULL
    `;
    console.log(`[import] municipality_master rows still without kana: ${nullCount}`);
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error('[import] failed:', e);
  process.exit(1);
});

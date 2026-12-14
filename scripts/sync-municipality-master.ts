// Seed or sync municipality_master (offline snapshot by default via --from-snapshot,
// or live e-Stat 国勢調査 2020 statsDataId=0003445139).
// Parent designated-city names are preserved by default; pass --overwrite-seed-names to overwrite municipalities.json.
// Run offline: pnpm tsx scripts/sync-municipality-master.ts --from-snapshot
// Run live:    pnpm tsx scripts/sync-municipality-master.ts
import { config } from 'dotenv';
config({ path: '.env.local' });

import * as fs from 'fs';
import * as path from 'path';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { municipalityMaster, type Difficulty } from '@/lib/db/schema';
import { isUnassignedMunicipality } from '@/lib/map/municipality-filter';
import { chunkArray, parseSyncArgs, type SyncCliOptions } from './lib/bootstrap-guards';

const STATS_DATA_ID = '0003445139';
const POPULATION_YEAR = 2020;
const CHUNK_SIZE = 100;     // codes per API call
const THROTTLE_MS = 250;    // ≤ 5 req/sec safety margin
const UPSERT_BATCH_SIZE = 200;

interface Seed { code: string; name: string; prefecture: string; region: string; }
interface MasterSeedRow extends Seed {
  population: number | null;
  populationYear: number | null;
  difficulty: Difficulty;
}
interface EStatValue { '@area': string; '$': string; }
interface MetaClass { '@code': string; '@name': string; '@level'?: string; }
interface MetaClassObj { '@id': string; '@name': string; CLASS: MetaClass | MetaClass[]; }

const VALID_DIFFICULTIES = new Set<Difficulty>(['easy', 'medium', 'hard', 'expert']);

function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === 'string' && VALID_DIFFICULTIES.has(value as Difficulty);
}

function isSeed(value: unknown): value is Seed {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    'name' in value &&
    typeof value.name === 'string' &&
    'prefecture' in value &&
    typeof value.prefecture === 'string' &&
    'region' in value &&
    typeof value.region === 'string'
  );
}

function isMasterSeedRow(value: unknown): value is MasterSeedRow {
  if (!isSeed(value)) return false;
  if (!('population' in value) || (value.population !== null && typeof value.population !== 'number')) {
    return false;
  }
  if (!('populationYear' in value) || (value.populationYear !== null && typeof value.populationYear !== 'number')) {
    return false;
  }
  return 'difficulty' in value && isDifficulty(value.difficulty);
}

function parseSeeds(json: string): Seed[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value) || !value.every(isSeed)) {
    throw new Error('municipalities.json must contain valid municipality seeds');
  }
  return value;
}

function parseMasterSeedSnapshot(json: string): MasterSeedRow[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value) || !value.every(isMasterSeedRow)) {
    throw new Error('municipality-master-seed.json must contain valid municipality master seed rows');
  }
  return value;
}

function calculateDifficulty(input: { name: string; population: number | null }): Difficulty {
  if (input.population !== null) {
    if (input.population >= 100_000) return 'easy';
    if (input.population >= 30_000)  return 'medium';
    if (input.population >= 10_000)  return 'hard';
    return 'expert';
  }
  // Fallback when population is missing
  if (input.name.endsWith('区')) return 'easy';
  if (input.name.endsWith('市')) return 'medium';
  if (input.name.endsWith('町')) return 'hard';
  if (input.name.endsWith('村')) return 'expert';
  return 'medium';
}

// Fetch official municipality names from e-Stat getMetaInfo.
// The 国勢調査 area classification contains proper names including 政令市 ward names
// (e.g. a full-width space between "仙台市" and "青葉区") which the topojson field lacks.
async function fetchMunicipalityNameMap(): Promise<Map<string, string>> {
  const appId = process.env.E_STAT_APP_ID;
  if (!appId) throw new Error('E_STAT_APP_ID not set');

  const url = new URL('https://api.e-stat.go.jp/rest/3.0/app/json/getMetaInfo');
  url.searchParams.set('appId', appId);
  url.searchParams.set('statsDataId', STATS_DATA_ID);

  const res = await fetch(url.toString());
  if (!res.ok) throw new Error(`e-Stat getMetaInfo ${res.status}: ${await res.text()}`);

  const json = await res.json() as {
    GET_META_INFO: {
      RESULT: { STATUS: number; ERROR_MSG: string };
      METADATA_INF?: { CLASS_INF?: { CLASS_OBJ?: MetaClassObj | MetaClassObj[] } };
    };
  };
  const result = json.GET_META_INFO;
  if (result.RESULT.STATUS !== 0) throw new Error(`e-Stat MetaInfo: ${result.RESULT.ERROR_MSG}`);

  const rawObjs = result.METADATA_INF?.CLASS_INF?.CLASS_OBJ ?? [];
  const classObjs: MetaClassObj[] = Array.isArray(rawObjs) ? rawObjs : [rawObjs];

  // Find the area classification by @id='area', or fall back to the one with 5-digit codes.
  let areaObj = classObjs.find((o) => o['@id'] === 'area');
  if (!areaObj) {
    areaObj = classObjs.find((o) => {
      const first = Array.isArray(o.CLASS) ? o.CLASS[0] : o.CLASS;
      return /^\d{5}$/.test(first?.['@code'] ?? '');
    });
  }
  if (!areaObj) {
    console.warn('[sync] area classification not found in e-Stat MetaInfo — names unchanged');
    return new Map();
  }

  const classes: MetaClass[] = Array.isArray(areaObj.CLASS) ? areaObj.CLASS : [areaObj.CLASS];
  const nameMap = new Map<string, string>();
  for (const c of classes) {
    if (!/^\d{5}$/.test(c['@code'])) continue;
    // e-Stat uses a full-width space between city and ward names.
    const name = c['@name'].replace(/[\s\u3000]+/g, '');
    if (name) nameMap.set(c['@code'], name);
  }
  console.log(`[sync] fetched ${nameMap.size} municipality names from e-Stat MetaInfo`);
  return nameMap;
}

async function fetchPopulationChunk(codes: string[]): Promise<Map<string, number>> {
  const appId = process.env.E_STAT_APP_ID;
  if (!appId) throw new Error('E_STAT_APP_ID not set');

  const url = new URL('https://api.e-stat.go.jp/rest/3.0/app/json/getStatsData');
  url.searchParams.set('appId', appId);
  url.searchParams.set('statsDataId', STATS_DATA_ID);
  url.searchParams.set('cdCat01', '0');     // 国籍総数
  url.searchParams.set('cdCat02', '0');     // 男女総数
  url.searchParams.set('cdCat03', '000');   // 年齢総数
  url.searchParams.set('cdArea', codes.join(','));
  url.searchParams.set('metaGetFlg', 'N');
  url.searchParams.set('cntGetFlg', 'N');

  const res = await fetch(url.toString());
  if (!res.ok) throw new Error(`e-Stat API ${res.status}: ${await res.text()}`);
  const json = await res.json() as {
    GET_STATS_DATA: {
      RESULT: { STATUS: number; ERROR_MSG: string };
      STATISTICAL_DATA?: { DATA_INF?: { VALUE?: EStatValue | EStatValue[] } };
    };
  };
  if (json.GET_STATS_DATA.RESULT.STATUS !== 0) {
    throw new Error(`e-Stat error: ${json.GET_STATS_DATA.RESULT.ERROR_MSG}`);
  }

  const raw = json.GET_STATS_DATA.STATISTICAL_DATA?.DATA_INF?.VALUE ?? [];
  const values: EStatValue[] = Array.isArray(raw) ? raw : [raw];
  const out = new Map<string, number>();
  for (const v of values) {
    const n = Number(v.$);
    if (Number.isFinite(n)) out.set(v['@area'], n);
  }
  return out;
}

const SEED_PATH = path.join(process.cwd(), 'public', 'municipalities.json');
const SNAPSHOT_PATH = path.join(process.cwd(), 'scripts', 'data', 'municipality-master-seed.json');

// Fetch proper names from e-Stat (fixes 政令市 ward names: "仙台市" → "仙台市青葉区" etc.)
// and patch municipalities.json in-place so the static file stays consistent with the DB.
async function patchSeedNames(rawSeeds: Seed[]) {
  console.log('[sync] fetching municipality names from e-Stat MetaInfo...');
  const nameMap = await fetchMunicipalityNameMap();
  const patchCount = rawSeeds.reduce((n, s) => {
    const proper = nameMap.get(s.code);
    if (proper && proper !== s.name) { s.name = proper; return n + 1; }
    return n;
  }, 0);
  if (patchCount > 0) {
    fs.writeFileSync(SEED_PATH, JSON.stringify(rawSeeds));
    console.log(`[sync] patched ${patchCount} municipality names in municipalities.json`);
  }
}

function loadSnapshotRows(): MasterSeedRow[] {
  const rawRows = parseMasterSeedSnapshot(fs.readFileSync(SNAPSHOT_PATH, 'utf-8'));
  const rows = rawRows.filter((row) => !isUnassignedMunicipality(row.code, row.name));
  console.log(
    `[sync] loaded ${rows.length} rows from offline snapshot ${SNAPSHOT_PATH} (filtered ${rawRows.length - rows.length} GIS残骸)`,
  );
  return rows;
}

async function fetchRowsFromEstat(options: SyncCliOptions): Promise<MasterSeedRow[]> {
  const rawSeeds = parseSeeds(fs.readFileSync(SEED_PATH, 'utf-8'));
  const seeds = rawSeeds.filter((s) => !isUnassignedMunicipality(s.code, s.name));
  console.log(`[sync] loaded ${seeds.length} municipalities (filtered ${rawSeeds.length - seeds.length} GIS残骸)`);

  // クイズは政令市を親市名で扱うため、既定では親市名を保持し、--overwrite-seed-names 指定時のみ上書きする
  if (options.overwriteSeedNames) {
    await patchSeedNames(rawSeeds);
  } else {
    console.log('[sync] preserving parent seed names (pass --overwrite-seed-names to overwrite municipalities.json)');
  }

  const populations = new Map<string, number>();
  const allCodes = seeds.map((s) => s.code);
  for (let i = 0; i < allCodes.length; i += CHUNK_SIZE) {
    const chunk = allCodes.slice(i, i + CHUNK_SIZE);
    process.stdout.write(`[sync] fetching ${i + 1}..${i + chunk.length} / ${allCodes.length}\r`);
    try {
      const result = await fetchPopulationChunk(chunk);
      for (const [c, p] of result) populations.set(c, p);
    } catch (e) {
      console.error(`\n[sync] chunk ${i} failed:`, e);
      throw e;
    }
    await new Promise((r) => setTimeout(r, THROTTLE_MS));
  }
  console.log(`\n[sync] population coverage: ${populations.size} / ${seeds.length}`);

  const rows: MasterSeedRow[] = seeds.map((s) => {
    const population = populations.get(s.code) ?? null;
    return {
      code: s.code,
      name: s.name,
      prefecture: s.prefecture,
      region: s.region,
      population,
      populationYear: population !== null ? POPULATION_YEAR : null,
      difficulty: calculateDifficulty({ name: s.name, population }),
    };
  });

  if (options.writeSnapshot) {
    fs.writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(rows, null, 2)}\n`);
    console.log(`[sync] wrote ${rows.length} rows to ${SNAPSHOT_PATH}`);
  }

  return rows;
}

function summarizeDifficultyCounts(rows: readonly MasterSeedRow[]): Record<Difficulty, number> {
  const counts: Record<Difficulty, number> = { easy: 0, medium: 0, hard: 0, expert: 0 };
  for (const row of rows) {
    if (row.difficulty === 'easy') counts.easy++;
    else if (row.difficulty === 'medium') counts.medium++;
    else if (row.difficulty === 'hard') counts.hard++;
    else counts.expert++;
  }
  return counts;
}

async function upsertMasterRows(url: string, rows: readonly MasterSeedRow[]) {
  const client = postgres(url, { prepare: false });
  const db = drizzle(client, { schema: { municipalityMaster } });
  try {
    const batches = chunkArray(rows, UPSERT_BATCH_SIZE);
    const updatedAt = new Date();
    let written = 0;
    await db.transaction(async (tx) => {
      for (const batch of batches) {
        await tx
          .insert(municipalityMaster)
          .values(
            batch.map((row) => ({
              code: row.code,
              name: row.name,
              prefecture: row.prefecture,
              region: row.region,
              population: row.population,
              populationYear: row.populationYear,
              difficulty: row.difficulty,
              updatedAt,
            })),
          )
          .onConflictDoUpdate({
            target: municipalityMaster.code,
            set: {
              name: sql`excluded.name`,
              prefecture: sql`excluded.prefecture`,
              region: sql`excluded.region`,
              population: sql`excluded.population`,
              populationYear: sql`excluded.population_year`,
              difficulty: sql`excluded.difficulty`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
        written += batch.length;
      }
    });
    console.log(`[sync] upserted ${written} rows (${batches.length} batches)`);
    console.log('[sync] distribution:', summarizeDifficultyCounts(rows));
  } finally {
    await client.end();
  }
}

async function main() {
  const options = parseSyncArgs(process.argv.slice(2));
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL not set');
  console.log(`[sync] connecting to ${url.replace(/:[^@]+@/, ':***@')}`);

  if (options.fromSnapshot) {
    const rows = loadSnapshotRows();
    await upsertMasterRows(url, rows);
    return;
  }

  if (!process.env.E_STAT_APP_ID) {
    throw new Error('E_STAT_APP_ID not set (pass --from-snapshot for offline seeding)');
  }

  console.log('[sync] sleeping 3s — Ctrl+C to abort');
  await new Promise((r) => setTimeout(r, 3000));

  const rows = await fetchRowsFromEstat(options);
  await upsertMasterRows(url, rows);
}

main().catch((e) => {
  console.error('[sync] failed:', e);
  process.exit(1);
});

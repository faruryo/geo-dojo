import { db } from '@/lib/db';
import { municipalityMaster, municipalityQuizResults } from '@/lib/db/schema';
import { sql, count } from 'drizzle-orm';

export type QuizModeFilter = 'all' | 'A' | 'B' | 'C' | 'D';

export const notSameNameSql = sql`NOT (REGEXP_REPLACE(${municipalityMaster.name}, '[市区町村]$', '') = REGEXP_REPLACE(${municipalityMaster.prefecture}, '[都道府県]$', ''))`;

/** テキスト形式モード（A/B/C）の出題から除外する東京23区（filterTextModeMunicipalities と揃える） */
export const notTokyoSpecialWardSql = sql`NOT (${municipalityMaster.prefecture} = '東京都' AND ${municipalityMaster.name} LIKE '%区')`;

/** Mode A/B/C の出題プール・母数・クリア判定の条件（同名と東京23区を除く） */
export const textModePoolSql = sql`(${notSameNameSql} AND ${notTokyoSpecialWardSql})`;

interface RegionPoolSizes {
  a: number;
  bc: number;
  d: number;
  all: number;
}

const masterPoolSizeCache = new Map<string, Promise<RegionPoolSizes>>();

export function clearMasterPoolSizeCache(): void {
  masterPoolSizeCache.clear();
}

function fetchRegionPoolSizes(regionKey: string): Promise<RegionPoolSizes> {
  const cached = masterPoolSizeCache.get(regionKey);
  if (cached) return cached;

  const regionCond = regionKey !== '全国'
    ? sql`${municipalityMaster.region} = ${regionKey}`
    : undefined;

  const promise = db
    .select({
      a: sql<number>`COUNT(DISTINCT ${municipalityMaster.name}) FILTER (WHERE ${textModePoolSql})`,
      bc: sql<number>`COUNT(DISTINCT (${municipalityMaster.name} || '::' || ${municipalityMaster.prefecture})) FILTER (WHERE ${textModePoolSql})`,
      d: count(),
    })
    .from(municipalityMaster)
    .where(regionCond)
    .then(([row]) => {
      const a = Number(row?.a ?? 0);
      const bc = Number(row?.bc ?? 0);
      const d = Number(row?.d ?? 0);
      return { a, bc, d, all: a + bc * 2 + d };
    })
    .catch((err) => {
      masterPoolSizeCache.delete(regionKey);
      throw err;
    });

  masterPoolSizeCache.set(regionKey, promise);
  return promise;
}

export async function getMasterPoolSize(
  mode: QuizModeFilter,
  region?: string,
): Promise<number> {
  const regionKey = region && region !== '全国' ? region : '全国';
  const sizes = await fetchRegionPoolSizes(regionKey);

  if (mode === 'B' || mode === 'C') return sizes.bc;
  if (mode === 'A') return sizes.a;
  if (mode === 'D') return sizes.d;
  if (mode === 'all') return sizes.all;

  return 0;
}

export function getClearedDistinctSql(mode: QuizModeFilter) {
  if (mode === 'all') {
    return sql<number>`
      COALESCE(COUNT(DISTINCT (${municipalityQuizResults.mode} || ':' || ${municipalityQuizResults.municipalityCode})) FILTER (WHERE ${municipalityQuizResults.mode} = 'D'), 0)
      + COALESCE(COUNT(DISTINCT (${municipalityQuizResults.mode} || ':' || ${municipalityQuizResults.municipalityName})) FILTER (WHERE ${municipalityQuizResults.mode} = 'A'), 0)
      + COALESCE(COUNT(DISTINCT (${municipalityQuizResults.mode} || ':' || ${municipalityQuizResults.municipalityName} || '::' || ${municipalityQuizResults.prefecture})) FILTER (WHERE ${municipalityQuizResults.mode} = 'B' OR ${municipalityQuizResults.mode} = 'C'), 0)
    `;
  }
  if (mode === 'A') {
    return sql<number>`COUNT(DISTINCT ${municipalityQuizResults.municipalityName})`;
  }
  if (mode === 'B' || mode === 'C') {
    return sql<number>`COUNT(DISTINCT (${municipalityQuizResults.municipalityName} || '::' || ${municipalityQuizResults.prefecture}))`;
  }
  return sql<number>`COUNT(DISTINCT ${municipalityQuizResults.municipalityCode})`;
}

export function getFilterCondSql(mode: QuizModeFilter) {
  if (mode === 'all') {
    return sql`(${municipalityQuizResults.mode} = 'D' OR ${textModePoolSql})`;
  }
  if (mode === 'A' || mode === 'B' || mode === 'C') {
    return textModePoolSql;
  }
  return undefined;
}

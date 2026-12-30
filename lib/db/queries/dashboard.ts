import { db } from '@/lib/db';
import { municipalityQuizResults, municipalityMaster } from '@/lib/db/schema';
import { eq, sql, and, lt, inArray, isNotNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  getJSTToday,
  getJSTDateRange,
  getJSTStartOfToday,
} from '@/lib/utils/date-jst';
import { accuracyBucketKey, accuracyGrain, type AccuracyGrain } from '@/lib/analytics/accuracy-buckets';
import { calculateStreak } from '@/lib/utils/streak';
import { locationForMode } from '@/lib/quiz/location-labels';
import { serialize } from './serialization';
import { buildCompletionDailyTrend } from './completion-trend';
import {
  notSameNameSql,
  notTokyoSpecialWardSql,
  textModePoolSql,
  type QuizModeFilter,
  getMasterPoolSize,
  getClearedDistinctSql,
  getFilterCondSql,
  clearMasterPoolSizeCache,
} from './sql-helpers';
import {
  type ModeASummaryAggregate,
  getOrFetchModeASummaryAggregate,
  hasActiveModeASummaryCache,
} from './mode-a-request-cache';

export interface ModeCompletionData {
  clearedCount: number;
  totalMunicipalities: number;
  coverageRate: number;
}

interface ConsolidatedSummaryRow {
  totalNonA: number;
  correctNonA: number;
  prevTotalNonA: number;
  prevCorrectNonA: number;
  studied: number;
  prevStudied: number;
  cleared: number;
  prevCleared: number;
  modeDCleared: number;
  prevModeDCleared: number;
}

function buildClearedSlotsSql(extraCond?: ReturnType<typeof sql>) {
  const suffix = extraCond ? sql` AND ${extraCond}` : sql``;
  const isCorrect = eq(municipalityQuizResults.isCorrect, true);
  const hasMaster = isNotNull(municipalityMaster.code);
  return sql<number>`
    COALESCE(COUNT(DISTINCT (${municipalityQuizResults.mode} || ':' || ${municipalityQuizResults.municipalityCode})) FILTER (WHERE ${isCorrect} AND ${hasMaster} AND ${municipalityQuizResults.mode} = 'D'${suffix}), 0)::int
    + COALESCE(COUNT(DISTINCT (${municipalityQuizResults.mode} || ':' || ${municipalityQuizResults.municipalityName})) FILTER (WHERE ${isCorrect} AND ${hasMaster} AND ${municipalityQuizResults.mode} = 'A' AND ${textModePoolSql}${suffix}), 0)::int
    + COALESCE(COUNT(DISTINCT (${municipalityQuizResults.mode} || ':' || ${municipalityQuizResults.municipalityName} || '::' || ${municipalityQuizResults.prefecture})) FILTER (WHERE ${isCorrect} AND ${hasMaster} AND (${municipalityQuizResults.mode} = 'B' OR ${municipalityQuizResults.mode} = 'C') AND ${textModePoolSql}${suffix}), 0)::int
  `;
}

async function fetchConsolidatedSummaryRow(
  userId: string,
  todayStart: Date,
): Promise<ConsolidatedSummaryRow> {
  const isNonA = sql`${municipalityQuizResults.mode} != 'A'`;
  const isCorrect = eq(municipalityQuizResults.isCorrect, true);
  const isPrev = lt(municipalityQuizResults.answeredAt, todayStart);
  const hasMaster = isNotNull(municipalityMaster.code);
  const isModeD = eq(municipalityQuizResults.mode, 'D');

  const [row] = await db
    .select({
      totalNonA: sql<number>`COALESCE(COUNT(*) FILTER (WHERE ${isNonA}), 0)::int`,
      correctNonA: sql<number>`COALESCE(COUNT(*) FILTER (WHERE ${isNonA} AND ${isCorrect}), 0)::int`,
      prevTotalNonA: sql<number>`COALESCE(COUNT(*) FILTER (WHERE ${isNonA} AND ${isPrev}), 0)::int`,
      prevCorrectNonA: sql<number>`COALESCE(COUNT(*) FILTER (WHERE ${isNonA} AND ${isCorrect} AND ${isPrev}), 0)::int`,
      studied: sql<number>`COUNT(DISTINCT ${municipalityQuizResults.municipalityCode})::int`,
      prevStudied: sql<number>`COUNT(DISTINCT ${municipalityQuizResults.municipalityCode}) FILTER (WHERE ${isPrev})::int`,
      cleared: buildClearedSlotsSql(),
      prevCleared: buildClearedSlotsSql(isPrev),
      modeDCleared: sql<number>`COALESCE(COUNT(DISTINCT ${municipalityQuizResults.municipalityCode}) FILTER (WHERE ${isCorrect} AND ${hasMaster} AND ${isModeD}), 0)::int`,
      prevModeDCleared: sql<number>`COALESCE(COUNT(DISTINCT ${municipalityQuizResults.municipalityCode}) FILTER (WHERE ${isCorrect} AND ${hasMaster} AND ${isModeD} AND ${isPrev}), 0)::int`,
    })
    .from(municipalityQuizResults)
    .leftJoin(
      municipalityMaster,
      eq(municipalityMaster.code, municipalityQuizResults.municipalityCode),
    )
    .where(eq(municipalityQuizResults.userId, userId));

  if (!row) {
    return {
      totalNonA: 0,
      correctNonA: 0,
      prevTotalNonA: 0,
      prevCorrectNonA: 0,
      studied: 0,
      prevStudied: 0,
      cleared: 0,
      prevCleared: 0,
      modeDCleared: 0,
      prevModeDCleared: 0,
    };
  }

  return {
    totalNonA: Number(row.totalNonA),
    correctNonA: Number(row.correctNonA),
    prevTotalNonA: Number(row.prevTotalNonA),
    prevCorrectNonA: Number(row.prevCorrectNonA),
    studied: Number(row.studied),
    prevStudied: Number(row.prevStudied),
    cleared: Number(row.cleared),
    prevCleared: Number(row.prevCleared),
    modeDCleared: Number(row.modeDCleared),
    prevModeDCleared: Number(row.prevModeDCleared),
  };
}

interface ModeASummaryCteRow extends Record<string, unknown> {
  total_a: number;
  correct_a: number;
  prev_total_a: number;
  prev_correct_a: number;
  mode_a_cleared_count: number;
  prev_mode_a_cleared_count: number;
  cleared_easy: number;
  cleared_medium: number;
  cleared_hard: number;
  cleared_expert: number;
}

function buildModeAGroupedCteSql(
  userId: string,
  extraWhere: ReturnType<typeof sql> = sql``,
) {
  return sql`
    mode_a_ordered AS (
      SELECT
        id,
        municipality_name,
        answered_at,
        is_correct,
        LAG(answered_at) OVER (
          PARTITION BY municipality_name
          ORDER BY answered_at, id
        ) AS prev_answered_at
      FROM municipality_quiz_results
      WHERE user_id = ${userId}
        AND mode = 'A'
        ${extraWhere}
    ),
    mode_a_grouped AS (
      SELECT
        municipality_name,
        answered_at,
        is_correct,
        SUM(
          CASE
            WHEN prev_answered_at IS NULL
              OR (answered_at - prev_answered_at) > INTERVAL '2000 milliseconds'
            THEN 1
            ELSE 0
          END
        ) OVER (
          PARTITION BY municipality_name
          ORDER BY answered_at, id
          ROWS UNBOUNDED PRECEDING
        ) AS grp_id
      FROM mode_a_ordered
    )
  `;
}

function buildModeAEligibleCitiesCteSql(
  regionFilter: ReturnType<typeof sql> = sql``,
) {
  return sql`
    eligible_cities AS MATERIALIZED (
      SELECT
        name,
        COUNT(DISTINCT prefecture)::int AS expected_count,
        CASE
          WHEN bool_or(difficulty = 'expert') THEN 'expert'
          WHEN bool_or(difficulty = 'hard') THEN 'hard'
          WHEN bool_or(difficulty = 'medium') THEN 'medium'
          ELSE 'easy'
        END AS rep_difficulty
      FROM municipality_master
      WHERE difficulty IN ('easy', 'medium', 'hard', 'expert')
        AND ${notSameNameSql}
        AND ${notTokyoSpecialWardSql}
        ${regionFilter}
      GROUP BY name
    )
  `;
}

function mapModeASummaryRow(row?: ModeASummaryCteRow): ModeASummaryAggregate {
  if (!row) {
    return {
      totalA: 0,
      correctA: 0,
      prevTotalA: 0,
      prevCorrectA: 0,
      modeAClearedCount: 0,
      prevModeAClearedCount: 0,
      clearedByDifficulty: new Map(),
    };
  }
  const clearedByDifficulty = new Map<string, number>();
  const diffCounts: ReadonlyArray<readonly [string, number]> = [
    ['easy', Number(row.cleared_easy)],
    ['medium', Number(row.cleared_medium)],
    ['hard', Number(row.cleared_hard)],
    ['expert', Number(row.cleared_expert)],
  ];
  for (const [diff, cnt] of diffCounts) {
    if (cnt > 0) clearedByDifficulty.set(diff, cnt);
  }
  return {
    totalA: Number(row.total_a),
    correctA: Number(row.correct_a),
    prevTotalA: Number(row.prev_total_a),
    prevCorrectA: Number(row.prev_correct_a),
    modeAClearedCount: Number(row.mode_a_cleared_count),
    prevModeAClearedCount: Number(row.prev_mode_a_cleared_count),
    clearedByDifficulty,
  };
}

async function executeModeASummaryCte(
  userId: string,
  todayStart: Date,
): Promise<ModeASummaryAggregate> {
  const todayStartUtc = sql`(${todayStart.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const rows = await db.execute<ModeASummaryCteRow>(sql`
    WITH ${buildModeAGroupedCteSql(userId)},
    mode_a_questions AS (
      SELECT
        municipality_name,
        grp_id,
        COUNT(*)::int AS row_count,
        bool_and(is_correct) AS all_correct,
        COUNT(*) FILTER (WHERE answered_at < ${todayStartUtc})::int AS prev_row_count,
        bool_and(is_correct) FILTER (WHERE answered_at < ${todayStartUtc}) AS prev_all_correct
      FROM mode_a_grouped
      GROUP BY municipality_name, grp_id
    ),
    ${buildModeAEligibleCitiesCteSql()}
    SELECT
      COUNT(*)::int AS total_a,
      COUNT(*) FILTER (WHERE q.all_correct)::int AS correct_a,
      COUNT(*) FILTER (WHERE q.prev_row_count > 0)::int AS prev_total_a,
      COUNT(*) FILTER (WHERE q.prev_row_count > 0 AND q.prev_all_correct)::int AS prev_correct_a,
      COUNT(DISTINCT q.municipality_name) FILTER (
        WHERE ec.name IS NOT NULL AND q.all_correct AND q.row_count >= ec.expected_count
      )::int AS mode_a_cleared_count,
      COUNT(DISTINCT q.municipality_name) FILTER (
        WHERE ec.name IS NOT NULL AND q.prev_row_count >= ec.expected_count AND q.prev_all_correct
      )::int AS prev_mode_a_cleared_count,
      COUNT(DISTINCT q.municipality_name) FILTER (
        WHERE ec.rep_difficulty = 'easy' AND q.all_correct AND q.row_count >= ec.expected_count
      )::int AS cleared_easy,
      COUNT(DISTINCT q.municipality_name) FILTER (
        WHERE ec.rep_difficulty = 'medium' AND q.all_correct AND q.row_count >= ec.expected_count
      )::int AS cleared_medium,
      COUNT(DISTINCT q.municipality_name) FILTER (
        WHERE ec.rep_difficulty = 'hard' AND q.all_correct AND q.row_count >= ec.expected_count
      )::int AS cleared_hard,
      COUNT(DISTINCT q.municipality_name) FILTER (
        WHERE ec.rep_difficulty = 'expert' AND q.all_correct AND q.row_count >= ec.expected_count
      )::int AS cleared_expert
    FROM mode_a_questions q
    LEFT JOIN eligible_cities ec ON ec.name = q.municipality_name
  `);
  return mapModeASummaryRow(Array.from(rows)[0]);
}

function fetchModeASummaryAggregate(
  userId: string,
  todayStart: Date,
): Promise<ModeASummaryAggregate> {
  const cacheKey = `${userId}:${todayStart.getTime()}`;
  return getOrFetchModeASummaryAggregate(cacheKey, () =>
    executeModeASummaryCte(userId, todayStart),
  );
}

function countCityModeAQuestions(
  cityRows: readonly ModeAHistoryRow[],
): { totalA: number; correctA: number } {
  if (cityRows.length === 0) return { totalA: 0, correctA: 0 };

  let totalA = 1;
  let correctA = 0;
  let prevRow = cityRows[0];
  let groupCorrect = prevRow.isCorrect;

  for (const row of cityRows.slice(1)) {
    if (isSameModeAQuestion(row, prevRow)) {
      groupCorrect = groupCorrect && row.isCorrect;
    } else {
      correctA += groupCorrect ? 1 : 0;
      totalA += 1;
      groupCorrect = row.isCorrect;
    }
    prevRow = row;
  }

  correctA += groupCorrect ? 1 : 0;
  return { totalA, correctA };
}

/**
 * Mode A の回答履歴（answeredAt 昇順）から、同一市名かつ直前レコードから 2000ms 以内の
 * 連続回答を 1 問に正規化して出題数と全県正解数を返す純粋集計関数。
 */
export function countModeAQuestions(
  rows: readonly ModeAHistoryRow[],
): { totalA: number; correctA: number } {
  if (rows.length === 0) return { totalA: 0, correctA: 0 };

  const byCity = new Map<string, ModeAHistoryRow[]>();
  for (const row of rows) {
    const list = byCity.get(row.municipalityName);
    if (list) {
      list.push(row);
    } else {
      byCity.set(row.municipalityName, [row]);
    }
  }

  let totalA = 0;
  let correctA = 0;
  for (const cityRows of byCity.values()) {
    const counted = countCityModeAQuestions(cityRows);
    totalA += counted.totalA;
    correctA += counted.correctA;
  }

  return { totalA, correctA };
}

/**
 * クリア済み Mode A 市名集合を、マスタ代表難易度マップに照合して難易度別の件数マップへ集計する純粋関数。
 */
export function aggregateModeARepDifficultyCounts(
  cityNames: Iterable<string>,
  repDifficulties: ReadonlyMap<string, string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of cityNames) {
    const diff = repDifficulties.get(name);
    if (!diff) continue;
    counts.set(diff, (counts.get(diff) ?? 0) + 1);
  }
  return counts;
}

interface SummaryCalculationInput {
  totalA: number;
  correctA: number;
  totalNonA: number;
  correctNonA: number;
  studied: number;
  cleared: number;
  totalSlots: number;
  conquestRateA: number;
  conquestRateD: number;
}

function calculateSummarySnapshot(data: SummaryCalculationInput) {
  const totalQuestions = data.totalNonA + data.totalA;
  const totalCorrect = data.correctNonA + data.correctA;
  const overallAccuracy = totalQuestions > 0 ? totalCorrect / totalQuestions : 0;
  const coverageRate = data.totalSlots > 0 ? data.cleared / data.totalSlots : 0;
  return {
    totalQuestions,
    totalCorrect,
    overallAccuracy,
    studiedCount: data.studied,
    clearedCount: data.cleared,
    totalMunicipalities: data.totalSlots,
    coverageRate,
    conquestRateA: data.conquestRateA,
    conquestRateD: data.conquestRateD,
  };
}

function buildModeCompletion(clearedCount: number, totalMunicipalities: number): ModeCompletionData {
  return serialize({
    clearedCount,
    totalMunicipalities,
    coverageRate: totalMunicipalities > 0 ? clearedCount / totalMunicipalities : 0,
  });
}

/**
 * ダッシュボード サマリと Mode A / Mode D 制覇進捗を 2 SQL（warm cache）で一括取得する内部ヘルパー。
 */
export async function getDashboardSummaryWithCompletions(userId: string) {
  const todayStart = getJSTStartOfToday();

  const [summaryRow, modeASummary, totalSlots, totalSlotsD, modeAMetadata] = await Promise.all([
    fetchConsolidatedSummaryRow(userId, todayStart),
    fetchModeASummaryAggregate(userId, todayStart),
    getMasterPoolSize('all'),
    getMasterPoolSize('D', '全国'),
    fetchModeACityMetadata(),
  ]);

  const totalSlotsA = modeAMetadata.repDifficulties.size;
  const completionA = buildModeCompletion(modeASummary.modeAClearedCount, totalSlotsA);
  const completionD = buildModeCompletion(summaryRow.modeDCleared, totalSlotsD);
  const prevConquestRateA = totalSlotsA > 0 ? modeASummary.prevModeAClearedCount / totalSlotsA : 0;
  const prevConquestRateD = totalSlotsD > 0 ? summaryRow.prevModeDCleared / totalSlotsD : 0;

  const current = calculateSummarySnapshot({
    totalA: modeASummary.totalA,
    correctA: modeASummary.correctA,
    totalNonA: summaryRow.totalNonA,
    correctNonA: summaryRow.correctNonA,
    studied: summaryRow.studied,
    cleared: summaryRow.cleared,
    totalSlots,
    conquestRateA: completionA.coverageRate,
    conquestRateD: completionD.coverageRate,
  });

  const prev = calculateSummarySnapshot({
    totalA: modeASummary.prevTotalA,
    correctA: modeASummary.prevCorrectA,
    totalNonA: summaryRow.prevTotalNonA,
    correctNonA: summaryRow.prevCorrectNonA,
    studied: summaryRow.prevStudied,
    cleared: summaryRow.prevCleared,
    totalSlots,
    conquestRateA: prevConquestRateA,
    conquestRateD: prevConquestRateD,
  });

  return {
    summary: serialize({
      ...current,
      prev,
    }),
    completionA,
    completionD,
  };
}

/**
 * ダッシュボード サマリ。認証非依存（userId 引数）。
 */
export async function getDashboardSummaryData(userId: string) {
  const { summary } = await getDashboardSummaryWithCompletions(userId);
  return summary;
}

type TrendPeriod = '7d' | '30d' | 'all';

function getRepresentativeDifficulty(diffs: (string | null | undefined)[]): string {
  const order = ['easy', 'medium', 'hard', 'expert'];
  let maxIdx = -1;
  let best = 'easy';
  for (const d of diffs) {
    if (!d) continue;
    const idx = order.indexOf(d);
    if (idx > maxIdx) {
      maxIdx = idx;
      best = d;
    }
  }
  return best;
}

export function isSameModeAQuestion(
  a: { municipalityName: string; answeredAt: Date },
  b: { municipalityName: string; answeredAt: Date },
  thresholdMs = 2000,
): boolean {
  return (
    a.municipalityName === b.municipalityName &&
    Math.abs(a.answeredAt.getTime() - b.answeredAt.getTime()) <= thresholdMs
  );
}

interface TrendRowItem {
  answeredAt: Date;
  municipalityName: string;
  mode: string;
  isCorrect: boolean;
  difficulty: string | null;
}

function processModeABuffer(
  buffer: TrendRowItem[],
  grain: AccuracyGrain,
  onQuestion: (dateKey: string, difficulty: string, isCorrect: boolean) => void,
  repDifficultyMap?: ReadonlyMap<string, string>,
) {
  if (buffer.length === 0) return;
  const first = buffer[0];
  const dateKey = accuracyBucketKey(first.answeredAt, grain);
  const isCorrect = buffer.every((b) => b.isCorrect);
  const difficulty =
    repDifficultyMap?.get(first.municipalityName) ??
    getRepresentativeDifficulty(buffer.map((b) => b.difficulty));
  onQuestion(dateKey, difficulty, isCorrect);
}

function buildTrendDateMap(
  rows: TrendRowItem[],
  period: TrendPeriod,
  repDifficultyMap?: ReadonlyMap<string, string>,
) {
  const dateMap = new Map<string, Map<string, { correct: number; total: number }>>();
  const grain = accuracyGrain(
    period,
    rows[0]?.answeredAt ?? null,
    rows.length > 0 ? rows[rows.length - 1].answeredAt : null,
  );

  function addQuestion(dateKey: string, difficulty: string, isCorrect: boolean) {
    let diffMap = dateMap.get(dateKey);
    if (!diffMap) {
      diffMap = new Map();
      dateMap.set(dateKey, diffMap);
    }
    const prev = diffMap.get(difficulty) ?? { correct: 0, total: 0 };
    diffMap.set(difficulty, {
      correct: prev.correct + (isCorrect ? 1 : 0),
      total: prev.total + 1,
    });
  }

  let buffer: TrendRowItem[] = [];
  for (const row of rows) {
    if (row.mode === 'A') {
      if (buffer.length > 0) {
        const last = buffer[buffer.length - 1];
        if (isSameModeAQuestion(row, last)) {
          buffer.push(row);
          continue;
        }
        processModeABuffer(buffer, grain, addQuestion, repDifficultyMap);
        buffer = [];
      }
      buffer.push(row);
    } else {
      processModeABuffer(buffer, grain, addQuestion, repDifficultyMap);
      buffer = [];
      const dateKey = accuracyBucketKey(row.answeredAt, grain);
      addQuestion(dateKey, row.difficulty ?? 'easy', row.isCorrect);
    }
  }
  processModeABuffer(buffer, grain, addQuestion, repDifficultyMap);
  return dateMap;
}

function formatTrendResult(dateMap: Map<string, Map<string, { correct: number; total: number }>>) {
  const diffs = ['easy', 'medium', 'hard', 'expert'] as const;
  const sortedDates = Array.from(dateMap.keys()).sort((a, b) => a.localeCompare(b));
  return sortedDates.map((date) => {
    const byDiff = dateMap.get(date);
    let allCorrect = 0;
    let allTotal = 0;
    const entries = diffs.map((diff) => {
      const d = byDiff?.get(diff);
      let val: number | null = null;
      if (d && d.total > 0) {
        val = Math.round((d.correct / d.total) * 1000) / 10;
        allCorrect += d.correct;
        allTotal += d.total;
      }
      return [diff, val] as const;
    });

    const row: Record<string, unknown> = Object.fromEntries(entries);
    row.date = date;
    row.all = allTotal > 0 ? Math.round((allCorrect / allTotal) * 1000) / 10 : 0;
    row.correctCount = allCorrect;
    row.totalCount = allTotal;
    return row;
  });
}

interface ModeACityMetadata {
  expectedCounts: Map<string, number>;
  repDifficulties: Map<string, string>;
  totalRepCounts: Map<string, number>;
}

interface MasterCountsByDifficulty {
  fullMap: Map<string, { cnt: number; cntExcluded: number; cntDistinctExcluded: number }>;
  dedupMap: Map<string, { cnt: number; cntExcluded: number }>;
}

let modeACityMetadataCache: Promise<ModeACityMetadata> | null = null;
const modeARegionRepCache = new Map<
  string,
  Promise<{ repDifficulties: Map<string, string>; totalRepCounts: Map<string, number> }>
>();
const masterCountsByDifficultyCache = new Map<string, Promise<MasterCountsByDifficulty>>();

/**
 * テスト用に静的 municipality_master メモ化キャッシュをすべてリセットする。
 */
export function clearMasterQueryCache(): void {
  modeACityMetadataCache = null;
  modeARegionRepCache.clear();
  masterCountsByDifficultyCache.clear();
  clearMasterPoolSizeCache();
}

function fetchModeACityMetadata(): Promise<ModeACityMetadata> {
  if (modeACityMetadataCache) return modeACityMetadataCache;

  const promise = db
    .execute<{ name: string; expected_count: number; rep_difficulty: string }>(sql`
      SELECT
        name,
        COUNT(DISTINCT prefecture)::int AS expected_count,
        CASE
          WHEN bool_or(difficulty = 'expert') THEN 'expert'
          WHEN bool_or(difficulty = 'hard') THEN 'hard'
          WHEN bool_or(difficulty = 'medium') THEN 'medium'
          ELSE 'easy'
        END AS rep_difficulty
      FROM municipality_master
      WHERE difficulty IN ('easy', 'medium', 'hard', 'expert')
        AND ${notSameNameSql}
        AND ${notTokyoSpecialWardSql}
      GROUP BY name
    `)
    .then((rows) => {
      const expectedCounts = new Map<string, number>();
      const repDifficulties = new Map<string, string>();
      const totalRepCounts = new Map<string, number>();
      for (const r of Array.from(rows)) {
        const name = String(r.name);
        const diff = String(r.rep_difficulty);
        expectedCounts.set(name, Number(r.expected_count));
        repDifficulties.set(name, diff);
        totalRepCounts.set(diff, (totalRepCounts.get(diff) ?? 0) + 1);
      }
      return { expectedCounts, repDifficulties, totalRepCounts };
    })
    .catch((err) => {
      modeACityMetadataCache = null;
      throw err;
    });

  modeACityMetadataCache = promise;
  return promise;
}

async function fetchModeACanonicalRepDifficulties(): Promise<Map<string, string>> {
  const { repDifficulties } = await fetchModeACityMetadata();
  return repDifficulties;
}

export async function getAccuracyTrendData(
  userId: string,
  params: {
    period: TrendPeriod;
    mode: QuizModeFilter;
    region: string;
  },
) {
  const { period, mode, region } = params;
  const useRegion = Boolean(region && region !== '全国');
  const periodStart = getJSTDateRange(period);

  const conditions = [eq(municipalityQuizResults.userId, userId)];
  if (periodStart) {
    conditions.push(
      sql`${municipalityQuizResults.answeredAt} >= ${periodStart.toISOString()}::timestamptz`,
    );
  }

  if (mode !== 'all') {
    conditions.push(eq(municipalityQuizResults.mode, mode));
  }

  if (useRegion) {
    if (mode === 'A') {
      conditions.push(
        sql`${municipalityQuizResults.municipalityName} IN (SELECT name FROM municipality_master WHERE region = ${region})`,
      );
    } else if (mode === 'all') {
      conditions.push(
        sql`(${municipalityQuizResults.mode} != 'A' AND ${municipalityMaster.region} = ${region} OR ${municipalityQuizResults.mode} = 'A' AND ${municipalityQuizResults.municipalityName} IN (SELECT name FROM municipality_master WHERE region = ${region}))`,
      );
    } else {
      conditions.push(eq(municipalityMaster.region, region));
    }
  }

  const [rows, repDifficultyMap] = await Promise.all([
    db
      .select({
        answeredAt: municipalityQuizResults.answeredAt,
        municipalityName: municipalityQuizResults.municipalityName,
        mode: municipalityQuizResults.mode,
        isCorrect: municipalityQuizResults.isCorrect,
        difficulty: municipalityMaster.difficulty,
      })
      .from(municipalityQuizResults)
      .innerJoin(
        municipalityMaster,
        eq(municipalityMaster.code, municipalityQuizResults.municipalityCode),
      )
      .where(and(...conditions))
      .orderBy(municipalityQuizResults.answeredAt),
    (mode === 'A' || mode === 'all')
      ? fetchModeACanonicalRepDifficulties()
      : Promise.resolve(undefined),
  ]);

  const dateMap = buildTrendDateMap(rows, period, repDifficultyMap);
  return serialize(formatTrendResult(dateMap));
}

function calculateDiffTotals(
  mode: QuizModeFilter,
  fullMap: Map<string, { cnt: number; cntExcluded: number; cntDistinctExcluded: number }>,
  dedupMap: Map<string, { cnt: number; cntExcluded: number }>,
) {
  const diffs = ['easy', 'medium', 'hard', 'expert'] as const;
  const diffTotals = new Map<string, number>();

  for (const diff of diffs) {
    const full = fullMap.get(diff) ?? { cnt: 0, cntExcluded: 0, cntDistinctExcluded: 0 };
    const dedup = dedupMap.get(diff) ?? { cnt: 0, cntExcluded: 0 };
    if (mode === 'all') {
      diffTotals.set(diff, full.cntDistinctExcluded + dedup.cntExcluded * 2 + full.cnt);
    } else if (mode === 'B' || mode === 'C') {
      diffTotals.set(diff, dedup.cntExcluded);
    } else if (mode === 'A') {
      diffTotals.set(diff, full.cntDistinctExcluded);
    } else {
      diffTotals.set(diff, full.cnt);
    }
  }

  const totalAllSlots = Array.from(diffTotals.values()).reduce((a, b) => a + b, 0);
  return { diffTotals, totalAllSlots };
}

async function fetchMasterCountsByDifficulty(
  useRegion: boolean,
  region: string,
): Promise<MasterCountsByDifficulty> {
  const cacheKey = useRegion ? region : '全国';
  const cached = masterCountsByDifficultyCache.get(cacheKey);
  if (cached) return cached;

  const masterWhere = [
    sql`${municipalityMaster.difficulty} IN ('easy', 'medium', 'hard', 'expert')`,
  ];
  if (useRegion) {
    masterWhere.push(eq(municipalityMaster.region, region));
  }

  const promise = db
    .select({
      difficulty: municipalityMaster.difficulty,
      cnt: sql<number>`COUNT(*)`,
      cntExcluded: sql<number>`COUNT(*) FILTER (WHERE ${notSameNameSql})`,
      cntDistinctExcluded: sql<number>`COUNT(DISTINCT ${municipalityMaster.name}) FILTER (WHERE ${notSameNameSql} AND ${notTokyoSpecialWardSql})`,
      dedupCnt: sql<number>`COUNT(DISTINCT (${municipalityMaster.name} || '::' || ${municipalityMaster.prefecture}))`,
      dedupCntExcluded: sql<number>`COUNT(DISTINCT (${municipalityMaster.name} || '::' || ${municipalityMaster.prefecture})) FILTER (WHERE ${textModePoolSql})`,
    })
    .from(municipalityMaster)
    .where(and(...masterWhere))
    .groupBy(municipalityMaster.difficulty)
    .then((rows) => {
      const fullMap = new Map(
        rows.map((r) => [
          r.difficulty,
          {
            cnt: Number(r.cnt),
            cntExcluded: Number(r.cntExcluded),
            cntDistinctExcluded: Number(r.cntDistinctExcluded),
          },
        ]),
      );
      const dedupMap = new Map(
        rows.map((r) => [
          r.difficulty,
          { cnt: Number(r.dedupCnt), cntExcluded: Number(r.dedupCntExcluded) },
        ]),
      );
      return { fullMap, dedupMap };
    })
    .catch((err) => {
      masterCountsByDifficultyCache.delete(cacheKey);
      throw err;
    });

  masterCountsByDifficultyCache.set(cacheKey, promise);
  return promise;
}

async function fetchCompletionDenominators(
  mode: QuizModeFilter,
  useRegion: boolean,
  region: string,
) {
  const { fullMap, dedupMap } = await fetchMasterCountsByDifficulty(useRegion, region);
  return calculateDiffTotals(mode, fullMap, dedupMap);
}

export async function getCompletionTrendData(
  userId: string,
  {
    period,
    mode,
    region,
  }: {
    period: '7d' | '30d' | 'all';
    mode: QuizModeFilter;
    region: string;
  },
) {
  const useRegion = region && region !== '全国';
  const periodStart = getJSTDateRange(period);

  const { diffTotals, totalAllSlots } = await fetchCompletionDenominators(mode, Boolean(useRegion), region);

  const conditions = [
    eq(municipalityQuizResults.userId, userId),
    eq(municipalityQuizResults.isCorrect, true),
  ];
  if (mode !== 'all') {
    conditions.push(eq(municipalityQuizResults.mode, mode));
  }
  if (useRegion) {
    conditions.push(eq(municipalityMaster.region, region));
  }

  let filterCond;
  if (mode === 'all') {
    filterCond = sql`(
      ${municipalityQuizResults.mode} = 'D'
      OR (${municipalityQuizResults.mode} = 'A' AND ${notSameNameSql} AND ${notTokyoSpecialWardSql})
      OR ((${municipalityQuizResults.mode} = 'B' OR ${municipalityQuizResults.mode} = 'C') AND ${textModePoolSql})
    )`;
  } else if (mode === 'A') {
    filterCond = sql`${notSameNameSql} AND ${notTokyoSpecialWardSql}`;
  } else if (mode === 'B' || mode === 'C') {
    filterCond = textModePoolSql;
  }

  const rows = await db
    .select({
      date: sql<string>`DATE(${municipalityQuizResults.answeredAt} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')`,
      difficulty: municipalityMaster.difficulty,
      municipalityCode: municipalityQuizResults.municipalityCode,
      municipalityName: municipalityQuizResults.municipalityName,
      prefecture: municipalityQuizResults.prefecture,
      mode: municipalityQuizResults.mode,
    })
    .from(municipalityQuizResults)
    .innerJoin(
      municipalityMaster,
      eq(municipalityMaster.code, municipalityQuizResults.municipalityCode),
    )
    .where(and(...conditions, filterCond))
    .orderBy(
      sql`DATE(${municipalityQuizResults.answeredAt} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')`,
    );

  return serialize(
    buildCompletionDailyTrend(rows, mode, diffTotals, totalAllSlots, periodStart),
  );
}

export interface WeaknessFilterOpts {
  period?: '7d' | '30d' | 'all';
  mode?: QuizModeFilter;
  region?: string;
}

function buildWeaknessConditions(userId: string, opts?: WeaknessFilterOpts) {
  const period = opts?.period ?? 'all';
  const mode = opts?.mode ?? 'all';
  const region = opts?.region ?? '全国';

  const useRegion = region && region !== '全国';
  const periodStart = getJSTDateRange(period);

  const conditions = [eq(municipalityQuizResults.userId, userId)];
  if (periodStart) {
    conditions.push(
      sql`${municipalityQuizResults.answeredAt} >= ${periodStart.toISOString()}::timestamptz`,
    );
  }
  if (mode !== 'all') {
    conditions.push(eq(municipalityQuizResults.mode, mode));
  }
  if (useRegion) {
    conditions.push(eq(municipalityMaster.region, region));
  }
  return conditions;
}

export async function getWeaknessRankingData(
  userId: string,
  opts?: WeaknessFilterOpts,
) {
  const conditions = buildWeaknessConditions(userId, opts);

  const rows = await db
    .select({
      municipalityCode: municipalityQuizResults.municipalityCode,
      municipalityName: municipalityQuizResults.municipalityName,
      prefecture: municipalityQuizResults.prefecture,
      mode: municipalityQuizResults.mode,
      region: municipalityMaster.region,
      difficulty: municipalityMaster.difficulty,
      kana: municipalityMaster.kana,
      totalCount: sql<number>`COUNT(*)`,
      errorCount: sql<number>`SUM(CASE WHEN NOT ${municipalityQuizResults.isCorrect} THEN 1 ELSE 0 END)`,
      errorRate: sql<number>`SUM(CASE WHEN NOT ${municipalityQuizResults.isCorrect} THEN 1 ELSE 0 END)::float / COUNT(*)`,
    })
    .from(municipalityQuizResults)
    .innerJoin(municipalityMaster, eq(municipalityQuizResults.municipalityCode, municipalityMaster.code))
    .where(and(...conditions))
    .groupBy(
      municipalityQuizResults.municipalityCode,
      municipalityQuizResults.municipalityName,
      municipalityQuizResults.prefecture,
      municipalityQuizResults.mode,
      municipalityMaster.region,
      municipalityMaster.difficulty,
      municipalityMaster.kana,
    )
    .having(
      sql`SUM(CASE WHEN NOT ${municipalityQuizResults.isCorrect} THEN 1 ELSE 0 END) > 0`,
    )
    .orderBy(
      sql`SUM(CASE WHEN NOT ${municipalityQuizResults.isCorrect} THEN 1 ELSE 0 END)::float / COUNT(*) DESC`,
      sql`COUNT(*) DESC`,
    )
    .limit(20);

  return serialize(rows.map((r) => {
    const shown = locationForMode(r.mode, r.municipalityCode, r.municipalityName, r.kana);
    return {
      municipalityCode: r.municipalityCode,
      municipalityName: shown.name,
      prefecture: r.prefecture,
      mode: r.mode,
      region: r.region,
      difficulty: r.difficulty,
      kana: shown.kana,
      totalCount: Number(r.totalCount),
      errorCount: Number(r.errorCount),
      errorRate: Number(r.errorRate),
    };
  }));
}

export async function getStreakData(userId: string) {
  const rows = await db
    .select({
      date: sql<string>`DISTINCT DATE(${municipalityQuizResults.answeredAt} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')`,
    })
    .from(municipalityQuizResults)
    .where(eq(municipalityQuizResults.userId, userId))
    .orderBy(
      sql`DATE(${municipalityQuizResults.answeredAt} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo') DESC`,
    );

  const dates = [...rows].map((r) => {
    const d = r.date as unknown;
    return d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
  });
  const today = getJSTToday();
  const streakResult = calculateStreak(dates, today);

  return serialize({
    currentStreak: streakResult.currentStreak,
    longestStreak: streakResult.longestStreak,
    hasPlayedToday: streakResult.hasPlayedToday,
  });
}

const PROGRESS_DIFFICULTIES = ['easy', 'medium', 'hard', 'expert'] as const;

export interface ModeAHistoryRow {
  municipalityName: string;
  answeredAt: Date;
  isCorrect: boolean;
}

/**
 * Mode A の回答履歴から、同一出題（直前の同一市名レコードから 2000ms 以内）において
 * 全県正解した実績がある市名の一覧を返す純粋集約関数。
 */
export function getModeAClearedCityNames(
  rows: readonly ModeAHistoryRow[],
  expectedCounts?: ReadonlyMap<string, number>,
): Set<string> {
  const cleared = new Set<string>();
  if (rows.length === 0) return cleared;

  const byCity = new Map<string, ModeAHistoryRow[]>();
  for (const row of rows) {
    let list = byCity.get(row.municipalityName);
    if (!list) {
      list = [];
      byCity.set(row.municipalityName, list);
    }
    list.push(row);
  }

  for (const [cityName, cityRows] of byCity) {
    const expectedCount = expectedCounts?.get(cityName) ?? 1;
    let buffer: ModeAHistoryRow[] = [];

    const flushBuffer = () => {
      if (buffer.length === 0) return;
      if (buffer.length >= expectedCount && buffer.every((b) => b.isCorrect)) {
        cleared.add(cityName);
      }
      buffer = [];
    };

    for (const row of cityRows) {
      if (buffer.length > 0) {
        const last = buffer[buffer.length - 1];
        if (isSameModeAQuestion(row, last)) {
          buffer.push(row);
          continue;
        }
        flushBuffer();
      }
      buffer.push(row);
    }
    flushBuffer();
  }

  return cleared;
}

async function fetchModeATotalRepCounts(
  region: string,
  useRegion: boolean,
): Promise<{ repDifficulties: Map<string, string>; totalRepCounts: Map<string, number> }> {
  if (!useRegion) {
    const { repDifficulties, totalRepCounts } = await fetchModeACityMetadata();
    return { repDifficulties, totalRepCounts };
  }

  const cached = modeARegionRepCache.get(region);
  if (cached) return cached;

  const promise = db
    .execute<{ name: string; rep_difficulty: string }>(sql`
      SELECT
        name,
        CASE
          WHEN bool_or(difficulty = 'expert') THEN 'expert'
          WHEN bool_or(difficulty = 'hard') THEN 'hard'
          WHEN bool_or(difficulty = 'medium') THEN 'medium'
          ELSE 'easy'
        END AS rep_difficulty
      FROM municipality_master
      WHERE difficulty IN ('easy', 'medium', 'hard', 'expert')
        AND ${notSameNameSql}
        AND ${notTokyoSpecialWardSql}
        AND name IN (SELECT name FROM municipality_master WHERE region = ${region})
      GROUP BY name
    `)
    .then((rows) => {
      const repDifficulties = new Map<string, string>();
      const totalRepCounts = new Map<string, number>();
      for (const r of Array.from(rows)) {
        const name = String(r.name);
        const diff = String(r.rep_difficulty);
        repDifficulties.set(name, diff);
        totalRepCounts.set(diff, (totalRepCounts.get(diff) ?? 0) + 1);
      }
      return { repDifficulties, totalRepCounts };
    })
    .catch((err) => {
      modeARegionRepCache.delete(region);
      throw err;
    });

  modeARegionRepCache.set(region, promise);
  return promise;
}

async function fetchModeAClearedByDifficultyCte(
  userId: string,
  region: string,
  useRegion: boolean,
  asOf?: Date,
): Promise<Map<string, number>> {
  const asOfCond = asOf
    ? sql`AND answered_at < (${asOf.toISOString()}::timestamptz AT TIME ZONE 'UTC')`
    : sql``;
  const regionQuizCond = useRegion
    ? sql`AND municipality_name IN (SELECT name FROM municipality_master WHERE region = ${region})`
    : sql``;
  const regionMasterCond = useRegion
    ? sql`AND name IN (SELECT name FROM municipality_master WHERE region = ${region})`
    : sql``;

  const rows = await db.execute<{ difficulty: string; cleared_count: number }>(sql`
    WITH ${buildModeAGroupedCteSql(userId, sql`${asOfCond} ${regionQuizCond}`)},
    mode_a_questions AS (
      SELECT
        municipality_name,
        grp_id,
        COUNT(*)::int AS row_count,
        bool_and(is_correct) AS all_correct
      FROM mode_a_grouped
      GROUP BY municipality_name, grp_id
    ),
    ${buildModeAEligibleCitiesCteSql(regionMasterCond)}
    SELECT
      ec.rep_difficulty AS difficulty,
      COUNT(DISTINCT q.municipality_name)::int AS cleared_count
    FROM mode_a_questions q
    INNER JOIN eligible_cities ec ON ec.name = q.municipality_name
    WHERE q.all_correct
      AND q.row_count >= ec.expected_count
    GROUP BY ec.rep_difficulty
  `);

  return new Map<string, number>(
    Array.from(rows).map((r) => [String(r.difficulty), Number(r.cleared_count)]),
  );
}

async function fetchModeARepCounts(
  userId: string,
  region: string,
  useRegion: boolean,
  asOf?: Date,
) {
  if (!useRegion && !asOf && hasActiveModeASummaryCache()) {
    const [{ totalRepCounts }, modeASummary] = await Promise.all([
      fetchModeATotalRepCounts(region, false),
      fetchModeASummaryAggregate(userId, getJSTStartOfToday()),
    ]);
    return { totalMap: totalRepCounts, clearedMap: modeASummary.clearedByDifficulty };
  }

  const [{ totalRepCounts }, clearedMap] = await Promise.all([
    fetchModeATotalRepCounts(region, useRegion),
    fetchModeAClearedByDifficultyCte(userId, region, useRegion, asOf),
  ]);

  return { totalMap: totalRepCounts, clearedMap };
}

function buildProgressItems(
  totalMap: Map<string, number>,
  clearedMap: Map<string, number>,
) {
  return PROGRESS_DIFFICULTIES.map((diff) => {
    const totalCount = totalMap.get(diff) ?? 0;
    const clearedCount = clearedMap.get(diff) ?? 0;
    const rate = totalCount > 0 ? clearedCount / totalCount : 0;
    return {
      difficulty: diff,
      clearedCount,
      totalCount,
      rate,
      coverageRate: rate,
    };
  });
}

async function getModeADifficultyProgress(userId: string, region: string, useRegion: boolean) {
  const { totalMap, clearedMap } = await fetchModeARepCounts(userId, region, useRegion);
  return buildProgressItems(totalMap, clearedMap);
}

const unitMaster = alias(municipalityMaster, 'unit_master');

/**
 * Mode B/C のクリア数を、組（市名と都道府県）が属する難易度ごとに数える。
 * 政令市は区ごとに難易度が違うため、組は複数の難易度の母数に入る（出題プール・設定画面の制覇進捗と同じ）。
 * どの区で正解しても、その組が属するすべての難易度でクリアとして数える。
 */
async function fetchBCClearedByUnitDifficulty(
  userId: string,
  modes: ('B' | 'C')[],
  region: string,
  useRegion: boolean,
) {
  const rows = await db
    .select({
      difficulty: unitMaster.difficulty,
      clearedCount: sql<number>`COUNT(DISTINCT (${municipalityQuizResults.mode} || ':' || ${municipalityMaster.name} || '::' || ${municipalityMaster.prefecture}))`,
    })
    .from(municipalityQuizResults)
    .innerJoin(municipalityMaster, eq(municipalityMaster.code, municipalityQuizResults.municipalityCode))
    .innerJoin(
      unitMaster,
      and(eq(unitMaster.name, municipalityMaster.name), eq(unitMaster.prefecture, municipalityMaster.prefecture)),
    )
    .where(
      and(
        eq(municipalityQuizResults.userId, userId),
        eq(municipalityQuizResults.isCorrect, true),
        inArray(municipalityQuizResults.mode, modes),
        textModePoolSql,
        sql`${unitMaster.difficulty} IN ('easy', 'medium', 'hard', 'expert')`,
        useRegion ? eq(unitMaster.region, region) : undefined,
      ),
    )
    .groupBy(unitMaster.difficulty);
  return new Map<string, number>(rows.map((r) => [String(r.difficulty), Number(r.clearedCount)]));
}

async function getAllModesDifficultyProgress(
  userId: string,
  region: string,
  useRegion: boolean,
) {
  const masterRegionWhere = useRegion ? eq(municipalityMaster.region, region) : undefined;

  const [modeAResult, { fullMap, dedupMap }, bcClearedMap, dClearedRows] = await Promise.all([
    fetchModeARepCounts(userId, region, useRegion),
    fetchMasterCountsByDifficulty(useRegion, region),
    fetchBCClearedByUnitDifficulty(userId, ['B', 'C'], region, useRegion),
    db
      .select({
        difficulty: municipalityMaster.difficulty,
        clearedCount: sql<number>`
          COUNT(DISTINCT ${municipalityQuizResults.municipalityCode})
        `,
      })
      .from(municipalityQuizResults)
      .innerJoin(
        municipalityMaster,
        eq(municipalityMaster.code, municipalityQuizResults.municipalityCode),
      )
      .where(
        and(
          eq(municipalityQuizResults.userId, userId),
          eq(municipalityQuizResults.isCorrect, true),
          eq(municipalityQuizResults.mode, 'D'),
          sql`${municipalityMaster.difficulty} IN ('easy', 'medium', 'hard', 'expert')`,
          masterRegionWhere,
        ),
      )
      .groupBy(municipalityMaster.difficulty),
  ]);

  const modeATotalMap = modeAResult.totalMap;
  const modeAClearedMap = modeAResult.clearedMap;
  const dClearedMap = new Map<string, number>(
    dClearedRows.map((r) => [String(r.difficulty), Number(r.clearedCount)]),
  );

  const totalMap = new Map<string, number>();
  const clearedMap = new Map<string, number>();
  for (const diff of PROGRESS_DIFFICULTIES) {
    const full = fullMap.get(diff) ?? { cnt: 0, cntExcluded: 0, cntDistinctExcluded: 0 };
    const dedup = dedupMap.get(diff) ?? { cnt: 0, cntExcluded: 0 };
    totalMap.set(diff, (modeATotalMap.get(diff) ?? 0) + (dedup.cntExcluded * 2) + full.cnt);
    clearedMap.set(diff, (modeAClearedMap.get(diff) ?? 0) + (bcClearedMap.get(diff) ?? 0) + (dClearedMap.get(diff) ?? 0));
  }

  return buildProgressItems(totalMap, clearedMap);
}

async function getSingleModeDifficultyProgress(
  userId: string,
  mode: QuizModeFilter,
  region: string,
  useRegion: boolean,
) {
  const { diffTotals } = await fetchCompletionDenominators(mode, Boolean(useRegion), region);
  const totalMap = diffTotals;

  if (mode === 'B' || mode === 'C') {
    return buildProgressItems(totalMap, await fetchBCClearedByUnitDifficulty(userId, [mode], region, useRegion));
  }

  const whereConditions = [
    sql`${municipalityMaster.difficulty} IN ('easy', 'medium', 'hard', 'expert')`,
  ];
  if (useRegion) {
    whereConditions.push(eq(municipalityMaster.region, region));
  }

  const clearedConditions = [
    eq(municipalityQuizResults.userId, userId),
    eq(municipalityQuizResults.isCorrect, true),
    eq(municipalityQuizResults.mode, mode),
  ];

  const clearedRows = await db
    .select({
      difficulty: municipalityMaster.difficulty,
      clearedCount: getClearedDistinctSql(mode),
    })
    .from(municipalityQuizResults)
    .innerJoin(
      municipalityMaster,
      eq(municipalityMaster.code, municipalityQuizResults.municipalityCode),
    )
    .where(and(...clearedConditions, ...whereConditions, getFilterCondSql(mode)))
    .groupBy(municipalityMaster.difficulty);

  const clearedMap = new Map<string, number>(
    [...clearedRows].map((r) => [String(r.difficulty), Number(r.clearedCount)]),
  );

  return buildProgressItems(totalMap, clearedMap);
}

export async function getDifficultyProgressData(
  userId: string,
  {
    mode,
    region,
  }: {
    mode: QuizModeFilter;
    region: string;
  },
) {
  const useRegion = Boolean(region && region !== '全国');
  if (mode === 'A') {
    const items = await getModeADifficultyProgress(userId, region, useRegion);
    return serialize(items);
  }
  if (mode === 'all') {
    const items = await getAllModesDifficultyProgress(userId, region, useRegion);
    return serialize(items);
  }
  const items = await getSingleModeDifficultyProgress(userId, mode, region, useRegion);
  return serialize(items);
}

export async function getCompletionByModeData(
  userId: string,
  params: {
    mode: QuizModeFilter;
    region: string;
    asOf?: Date;
  },
) {
  const { mode, region, asOf } = params;
  const useRegion = Boolean(region && region !== '全国');

  if (mode === 'A') {
    const { totalMap, clearedMap } = await fetchModeARepCounts(userId, region, useRegion, asOf);
    const clearedCount = Array.from(clearedMap.values()).reduce((sum, n) => sum + n, 0);
    const totalSlots = Array.from(totalMap.values()).reduce((sum, n) => sum + n, 0);
    return buildModeCompletion(clearedCount, totalSlots);
  }

  const conditions: ReturnType<typeof eq>[] = [
    eq(municipalityQuizResults.userId, userId),
    eq(municipalityQuizResults.isCorrect, true),
  ];
  if (asOf) {
    conditions.push(lt(municipalityQuizResults.answeredAt, asOf));
  }
  if (mode !== 'all') {
    conditions.push(eq(municipalityQuizResults.mode, mode));
  }

  const query = db
    .select({ value: getClearedDistinctSql(mode) })
    .from(municipalityQuizResults)
    .innerJoin(municipalityMaster, eq(municipalityMaster.code, municipalityQuizResults.municipalityCode));

  const filterCond = getFilterCondSql(mode);
  const regionCond = useRegion ? eq(municipalityMaster.region, region) : undefined;

  const [clearedRow] = await query.where(and(...conditions, filterCond, regionCond));
  const clearedCount = Number(clearedRow?.value ?? 0);
  const totalSlots = await getMasterPoolSize(mode, region);

  return serialize({
    clearedCount,
    totalMunicipalities: totalSlots,
    coverageRate: totalSlots > 0 ? clearedCount / totalSlots : 0,
  });
}

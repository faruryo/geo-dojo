/**
 * 2,000 行の合成 Mode A 履歴に対する Before（全行転送 + Node.js 集計）vs
 * After（PostgreSQL CTE 集計）のベンチマークおよび EXPLAIN (ANALYZE, BUFFERS) 比較スクリプト。
 *
 * 実行例:
 *   DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:54322/testdb' \
 *   NEXT_PUBLIC_SUPABASE_URL='https://placeholder.supabase.co' \
 *   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY='sb_publishable_placeholder' \
 *   pnpm tsx scripts/benchmark-mode-a-cte.ts
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { eq, sql, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { municipalityMaster, municipalityQuizResults } from '@/lib/db/schema';
import { notSameNameSql, notTokyoSpecialWardSql } from '@/lib/db/queries/sql-helpers';
import {
  countModeAQuestions,
  getModeAClearedCityNames,
  aggregateModeARepDifficultyCounts,
  type ModeAHistoryRow,
} from '@/lib/db/queries/dashboard';
import { getJSTStartOfToday } from '@/lib/utils/date-jst';

const TOTAL_ROWS = 2000;
const ITERATIONS = 30;
const REGION_FILTER = '中部';

interface BenchmarkStats {
  label: string;
  returnedRows: number;
  payloadBytes: number;
  p50Ms: number;
  p95Ms: number;
  cpuMsPerIter: number;
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function measure(
  label: string,
  fn: () => Promise<{ returnedRows: number; payloadBytes: number }>,
): Promise<BenchmarkStats> {
  // warmup
  const sample = await fn();
  const times: number[] = [];
  const cpuStart = process.cpuUsage();

  for (let i = 0; i < ITERATIONS; i += 1) {
    const t0 = performance.now();
    await fn();
    times.push(performance.now() - t0);
  }

  const cpuDiff = process.cpuUsage(cpuStart);
  const cpuMsPerIter = (cpuDiff.user + cpuDiff.system) / 1000 / ITERATIONS;
  times.sort((a, b) => a - b);

  return {
    label,
    returnedRows: sample.returnedRows,
    payloadBytes: sample.payloadBytes,
    p50Ms: percentile(times, 50),
    p95Ms: percentile(times, 95),
    cpuMsPerIter,
  };
}

function buildSyntheticRows(
  userId: string,
  masterRows: Array<{ code: string; name: string; prefecture: string }>,
  todayStart: Date,
) {
  const rows = [];
  const baseMs = todayStart.getTime() - 48 * 60 * 60 * 1000;
  for (let i = 0; i < TOTAL_ROWS; i += 1) {
    const m = masterRows[i % masterRows.length];
    const isToday = i >= Math.floor(TOTAL_ROWS * 0.7);
    const offsetBase = isToday ? todayStart.getTime() + 60_000 : baseMs;
    const answeredAt = new Date(offsetBase + i * 3500);
    rows.push({
      userId,
      municipalityCode: m.code,
      municipalityName: m.name,
      prefecture: m.prefecture,
      mode: 'A',
      isCorrect: i % 5 !== 0,
      answeredAt,
    });
  }
  return rows;
}

function buildSummaryCteSql(userId: string, todayStart: Date) {
  const todayStartUtc = sql`(${todayStart.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  return sql`
    WITH mode_a_ordered AS (
      SELECT id, municipality_name, answered_at, is_correct,
        LAG(answered_at) OVER (PARTITION BY municipality_name ORDER BY answered_at, id) AS prev_answered_at
      FROM municipality_quiz_results
      WHERE user_id = ${userId} AND mode = 'A'
    ),
    mode_a_grouped AS (
      SELECT municipality_name, answered_at, is_correct,
        SUM(CASE WHEN prev_answered_at IS NULL OR (answered_at - prev_answered_at) > INTERVAL '2000 milliseconds' THEN 1 ELSE 0 END)
          OVER (PARTITION BY municipality_name ORDER BY answered_at, id ROWS UNBOUNDED PRECEDING) AS grp_id
      FROM mode_a_ordered
    ),
    mode_a_questions AS (
      SELECT municipality_name, grp_id,
        COUNT(*)::int AS row_count,
        bool_and(is_correct) AS all_correct,
        COUNT(*) FILTER (WHERE answered_at < ${todayStartUtc})::int AS prev_row_count,
        bool_and(is_correct) FILTER (WHERE answered_at < ${todayStartUtc}) AS prev_all_correct
      FROM mode_a_grouped
      GROUP BY municipality_name, grp_id
    ),
    eligible_cities AS MATERIALIZED (
      SELECT name, COUNT(DISTINCT prefecture)::int AS expected_count,
        CASE
          WHEN bool_or(difficulty = 'expert') THEN 'expert'
          WHEN bool_or(difficulty = 'hard') THEN 'hard'
          WHEN bool_or(difficulty = 'medium') THEN 'medium'
          ELSE 'easy'
        END AS rep_difficulty
      FROM municipality_master
      WHERE difficulty IN ('easy', 'medium', 'hard', 'expert')
        AND ${notSameNameSql} AND ${notTokyoSpecialWardSql}
      GROUP BY name
    )
    SELECT
      COUNT(*)::int AS total_a,
      COUNT(*) FILTER (WHERE q.all_correct)::int AS correct_a,
      COUNT(*) FILTER (WHERE q.prev_row_count > 0)::int AS prev_total_a,
      COUNT(*) FILTER (WHERE q.prev_row_count > 0 AND q.prev_all_correct)::int AS prev_correct_a,
      COUNT(DISTINCT q.municipality_name) FILTER (WHERE ec.name IS NOT NULL AND q.all_correct AND q.row_count >= ec.expected_count)::int AS mode_a_cleared_count,
      COUNT(DISTINCT q.municipality_name) FILTER (WHERE ec.name IS NOT NULL AND q.prev_row_count >= ec.expected_count AND q.prev_all_correct)::int AS prev_mode_a_cleared_count,
      COUNT(DISTINCT q.municipality_name) FILTER (WHERE ec.rep_difficulty = 'easy' AND q.all_correct AND q.row_count >= ec.expected_count)::int AS cleared_easy,
      COUNT(DISTINCT q.municipality_name) FILTER (WHERE ec.rep_difficulty = 'medium' AND q.all_correct AND q.row_count >= ec.expected_count)::int AS cleared_medium,
      COUNT(DISTINCT q.municipality_name) FILTER (WHERE ec.rep_difficulty = 'hard' AND q.all_correct AND q.row_count >= ec.expected_count)::int AS cleared_hard,
      COUNT(DISTINCT q.municipality_name) FILTER (WHERE ec.rep_difficulty = 'expert' AND q.all_correct AND q.row_count >= ec.expected_count)::int AS cleared_expert
    FROM mode_a_questions q
    LEFT JOIN eligible_cities ec ON ec.name = q.municipality_name
  `;
}

function buildRegionalDifficultyCteSql(userId: string, region: string) {
  return sql`
    WITH mode_a_ordered AS (
      SELECT id, municipality_name, answered_at, is_correct,
        LAG(answered_at) OVER (PARTITION BY municipality_name ORDER BY answered_at, id) AS prev_answered_at
      FROM municipality_quiz_results
      WHERE user_id = ${userId} AND mode = 'A'
        AND municipality_name IN (SELECT name FROM municipality_master WHERE region = ${region})
    ),
    mode_a_grouped AS (
      SELECT municipality_name, is_correct,
        SUM(CASE WHEN prev_answered_at IS NULL OR (answered_at - prev_answered_at) > INTERVAL '2000 milliseconds' THEN 1 ELSE 0 END)
          OVER (PARTITION BY municipality_name ORDER BY answered_at, id ROWS UNBOUNDED PRECEDING) AS grp_id
      FROM mode_a_ordered
    ),
    mode_a_questions AS (
      SELECT municipality_name, grp_id, COUNT(*)::int AS row_count, bool_and(is_correct) AS all_correct
      FROM mode_a_grouped
      GROUP BY municipality_name, grp_id
    ),
    eligible_cities AS MATERIALIZED (
      SELECT name, COUNT(DISTINCT prefecture)::int AS expected_count,
        CASE
          WHEN bool_or(difficulty = 'expert') THEN 'expert'
          WHEN bool_or(difficulty = 'hard') THEN 'hard'
          WHEN bool_or(difficulty = 'medium') THEN 'medium'
          ELSE 'easy'
        END AS rep_difficulty
      FROM municipality_master
      WHERE difficulty IN ('easy', 'medium', 'hard', 'expert')
        AND ${notSameNameSql} AND ${notTokyoSpecialWardSql}
        AND name IN (SELECT name FROM municipality_master WHERE region = ${region})
      GROUP BY name
    )
    SELECT ec.rep_difficulty AS difficulty, COUNT(DISTINCT q.municipality_name)::int AS cleared_count
    FROM mode_a_questions q
    INNER JOIN eligible_cities ec ON ec.name = q.municipality_name
    WHERE q.all_correct AND q.row_count >= ec.expected_count
    GROUP BY ec.rep_difficulty
  `;
}

async function explainQuery(title: string, query: ReturnType<typeof sql>) {
  const rows = await db.execute<{ 'QUERY PLAN': string }>(
    sql`EXPLAIN (ANALYZE, BUFFERS) ${query}`,
  );
  console.log(`\n=== EXPLAIN (ANALYZE, BUFFERS): ${title} ===`);
  for (const r of Array.from(rows)) {
    console.log(r['QUERY PLAN']);
  }
}

async function fetchBaselineModeARows(userId: string): Promise<ModeAHistoryRow[]> {
  return db
    .select({
      municipalityName: municipalityQuizResults.municipalityName,
      answeredAt: municipalityQuizResults.answeredAt,
      isCorrect: municipalityQuizResults.isCorrect,
    })
    .from(municipalityQuizResults)
    .where(and(eq(municipalityQuizResults.userId, userId), eq(municipalityQuizResults.mode, 'A')))
    .orderBy(municipalityQuizResults.answeredAt);
}

async function runSuite(
  userId: string,
  todayStart: Date,
  expectedCounts: Map<string, number>,
  repDifficulties: Map<string, string>,
) {
  const summaryCteSql = buildSummaryCteSql(userId, todayStart);
  const regionalCteSql = buildRegionalDifficultyCteSql(userId, REGION_FILTER);

  const baselineSummary = await measure('Baseline Summary (raw rows + 5 JS passes)', async () => {
    const rows = await fetchBaselineModeARows(userId);
    const prevRows = rows.filter((r) => r.answeredAt.getTime() < todayStart.getTime());
    countModeAQuestions(rows);
    countModeAQuestions(prevRows);
    getModeAClearedCityNames(rows, expectedCounts);
    getModeAClearedCityNames(prevRows, expectedCounts);
    return { returnedRows: rows.length, payloadBytes: Buffer.byteLength(JSON.stringify(rows), 'utf8') };
  });

  const cteSummary = await measure('CTE Summary (PostgreSQL 1-row aggregate)', async () => {
    const rows = Array.from(await db.execute(summaryCteSql));
    return { returnedRows: rows.length, payloadBytes: Buffer.byteLength(JSON.stringify(rows), 'utf8') };
  });

  const baselineRegional = await measure(
    `Baseline Regional Difficulty (${REGION_FILTER}, raw nationwide fetch + JS)`,
    async () => {
      const rows = await fetchBaselineModeARows(userId);
      const cleared = getModeAClearedCityNames(rows, expectedCounts);
      aggregateModeARepDifficultyCounts(cleared, repDifficulties);
      return { returnedRows: rows.length, payloadBytes: Buffer.byteLength(JSON.stringify(rows), 'utf8') };
    },
  );

  const cteRegional = await measure(
    `CTE Regional Difficulty (${REGION_FILTER}, <=4 rows)`,
    async () => {
      const rows = Array.from(await db.execute(regionalCteSql));
      return { returnedRows: rows.length, payloadBytes: Buffer.byteLength(JSON.stringify(rows), 'utf8') };
    },
  );

  console.table([baselineSummary, cteSummary, baselineRegional, cteRegional]);

  await explainQuery(
    'Baseline Raw Fetch (2,000 rows)',
    sql`SELECT municipality_name, answered_at, is_correct FROM municipality_quiz_results WHERE user_id = ${userId} AND mode = 'A' ORDER BY answered_at`,
  );
  await explainQuery('After: Mode A Summary CTE (1 row)', summaryCteSql);
  await explainQuery(`After: Mode A Regional Difficulty CTE (${REGION_FILTER})`, regionalCteSql);
}

async function run() {
  const userId = randomUUID();
  const todayStart = getJSTStartOfToday();
  const masterRows = await db
    .select({
      code: municipalityMaster.code,
      name: municipalityMaster.name,
      prefecture: municipalityMaster.prefecture,
      difficulty: municipalityMaster.difficulty,
    })
    .from(municipalityMaster);

  if (masterRows.length === 0) {
    throw new Error('municipality_master is empty; load seed data before benchmarking.');
  }

  const expectedCounts = new Map<string, number>();
  const repDifficulties = new Map<string, string>();
  for (const m of masterRows) {
    expectedCounts.set(m.name, (expectedCounts.get(m.name) ?? 0) + 1);
    repDifficulties.set(m.name, m.difficulty);
  }

  try {
    const synthetic = buildSyntheticRows(userId, masterRows, todayStart);
    await db.insert(municipalityQuizResults).values(synthetic);
    await db.execute(sql`ANALYZE municipality_quiz_results`);
    await db.execute(sql`ANALYZE municipality_master`);
    await runSuite(userId, todayStart, expectedCounts, repDifficulties);
  } finally {
    await db.delete(municipalityQuizResults).where(eq(municipalityQuizResults.userId, userId));
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

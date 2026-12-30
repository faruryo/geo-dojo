/**
 * Mode A PostgreSQL CTE 集計と JS 参照ヘルパー（countModeAQuestions /
 * getModeAClearedCityNames / aggregateModeARepDifficultyCounts）の厳密一致テスト。
 *
 * 以下のエッジケースを実 PostgreSQL 上で検証する:
 * - 偶数秒境界を跨ぐ 200ms 間隔（1001.9s / 1002.1s）
 * - ちょうど 2000ms（同一問）と 2001ms（別問）の境界
 * - 市名の交錯（伊達市 -> 府中市 -> 伊達市）
 * - 多県同名市の欠損バッチ（expected_count=2 に対して 1 件のみ保存）
 * - JST 当日 0:00 境界を跨ぐ 2 行バッチ（prev と current の分離）
 * - 地方フィルタ（多地方に跨る同名市・対象外地方の除外）
 * - マスタ未登録の合成市名（totalA/correctA に計上、cleared には含めない）
 * - asOf 指定の履歴スナップショット
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

const hasDb = !!process.env.DATABASE_URL;

const TEST_MASTER_ROWS = [
  // 多地方に跨る同名市（北海道 easy + 東北 hard => 代表難易度 hard, expected_count = 2）
  {
    code: 'ZZ901',
    name: '検証伊達市',
    prefecture: '北海道',
    region: '北海道',
    population: 33000,
    populationYear: 2020,
    difficulty: 'easy',
    kana: 'けんしょうだてし',
  },
  {
    code: 'ZZ902',
    name: '検証伊達市',
    prefecture: '福島県',
    region: '東北',
    population: 58000,
    populationYear: 2020,
    difficulty: 'hard',
    kana: 'けんしょうだてし',
  },
  // 同名2県市（関東 medium + 中国 expert => 代表難易度 expert, expected_count = 2）
  {
    code: 'ZZ903',
    name: '検証府中市',
    prefecture: '東京都',
    region: '関東',
    population: 262000,
    populationYear: 2020,
    difficulty: 'medium',
    kana: 'けんしょうふちゅうし',
  },
  {
    code: 'ZZ904',
    name: '検証府中市',
    prefecture: '広島県',
    region: '中国',
    population: 37000,
    populationYear: 2020,
    difficulty: 'expert',
    kana: 'けんしょうふちゅうし',
  },
  // 単一県市（中部 easy, expected_count = 1）
  {
    code: 'ZZ905',
    name: '検証単一市',
    prefecture: '愛知県',
    region: '中部',
    population: 120000,
    populationYear: 2020,
    difficulty: 'easy',
    kana: 'けんしょうたんいつし',
  },
  // 九州の単一県市（九州 medium, expected_count = 1）
  {
    code: 'ZZ906',
    name: '検証九州市',
    prefecture: '福岡県',
    region: '九州',
    population: 80000,
    populationYear: 2020,
    difficulty: 'medium',
    kana: 'けんしょうきゅうしゅうし',
  },
];

describe.skipIf(!hasDb)('Mode A SQL CTE vs JS reference parity', () => {
  const userId = randomUUID();
  let todayStart: Date;
  let allModeARows: Array<{
    municipalityCode: string;
    municipalityName: string;
    prefecture: string;
    isCorrect: boolean;
    answeredAt: Date;
  }>;

  beforeAll(async () => {
    const { db } = await import('@/lib/db');
    const { municipalityMaster, municipalityQuizResults } = await import('@/lib/db/schema');
    const { clearMasterQueryCache } = await import('@/lib/db/queries/dashboard');
    const { getJSTStartOfToday } = await import('@/lib/utils/date-jst');

    todayStart = getJSTStartOfToday();
    const todayMs = todayStart.getTime();
    const prevBase = todayMs - 24 * 60 * 60 * 1000;
    const todayBase = todayMs + 60 * 60 * 1000;

    await db.insert(municipalityMaster).values(TEST_MASTER_ROWS).onConflictDoNothing();
    clearMasterQueryCache();

    allModeARows = [
      // 1. 偶数秒境界 (1001.9s & 1002.1s) + 交錯（検証伊達市 -> 検証府中市 -> 検証伊達市）
      //    検証伊達市は片方不正解 => prev/current とも未クリア (1問0正解)
      //    検証府中市は1件欠損（expected=2 に対し 1件のみ）=> 未クリア (1問1正解)
      {
        municipalityCode: 'ZZ901',
        municipalityName: '検証伊達市',
        prefecture: '北海道',
        isCorrect: true,
        answeredAt: new Date(prevBase + 1900),
      },
      {
        municipalityCode: 'ZZ903',
        municipalityName: '検証府中市',
        prefecture: '東京都',
        isCorrect: true,
        answeredAt: new Date(prevBase + 2000),
      },
      {
        municipalityCode: 'ZZ902',
        municipalityName: '検証伊達市',
        prefecture: '福島県',
        isCorrect: false,
        answeredAt: new Date(prevBase + 2100),
      },
      // 2. ちょうど 2000ms 境界（同一問）: 検証伊達市が2県とも正解 => prev でクリア
      {
        municipalityCode: 'ZZ901',
        municipalityName: '検証伊達市',
        prefecture: '北海道',
        isCorrect: true,
        answeredAt: new Date(prevBase + 10_000),
      },
      {
        municipalityCode: 'ZZ902',
        municipalityName: '検証伊達市',
        prefecture: '福島県',
        isCorrect: true,
        answeredAt: new Date(prevBase + 12_000),
      },
      // 3. 2001ms 境界（別問に分割）: 検証単一市 2問（1問目不正解、2問目正解 => prev でクリア）
      {
        municipalityCode: 'ZZ905',
        municipalityName: '検証単一市',
        prefecture: '愛知県',
        isCorrect: false,
        answeredAt: new Date(prevBase + 20_000),
      },
      {
        municipalityCode: 'ZZ905',
        municipalityName: '検証単一市',
        prefecture: '愛知県',
        isCorrect: true,
        answeredAt: new Date(prevBase + 22_001),
      },
      // 4. JST 当日 0:00 境界を跨ぐ 2 行バッチ（検証府中市）
      //    Row1: todayStart - 100ms (true), Row2: todayStart + 100ms (true)
      //    => prev では 1 件のみ (expected=2 未満なので未クリア、ただし prevTotalA+1, prevCorrectA+1)
      //    => current では 2 件揃い全県正解 (expert としてクリア、totalA+1, correctA+1)
      {
        municipalityCode: 'ZZ903',
        municipalityName: '検証府中市',
        prefecture: '東京都',
        isCorrect: true,
        answeredAt: new Date(todayMs - 100),
      },
      {
        municipalityCode: 'ZZ904',
        municipalityName: '検証府中市',
        prefecture: '広島県',
        isCorrect: true,
        answeredAt: new Date(todayMs + 100),
      },
      // 5. 当日の通常回答: 検証九州市 (medium) クリア
      {
        municipalityCode: 'ZZ906',
        municipalityName: '検証九州市',
        prefecture: '福岡県',
        isCorrect: true,
        answeredAt: new Date(todayBase + 1000),
      },
      // 6. マスタ未登録の合成市名（totalA/correctA に計上されるが clearedCount には含めない）
      {
        municipalityCode: 'ZZ-UNMAPPED',
        municipalityName: '検証未登録市',
        prefecture: '架空県',
        isCorrect: true,
        answeredAt: new Date(todayBase + 5000),
      },
    ];

    await db.insert(municipalityQuizResults).values(
      allModeARows.map((row) => ({
        userId,
        municipalityCode: row.municipalityCode,
        municipalityName: row.municipalityName,
        prefecture: row.prefecture,
        mode: 'A',
        isCorrect: row.isCorrect,
        answeredAt: row.answeredAt,
      })),
    );
  });

  afterAll(async () => {
    const { db } = await import('@/lib/db');
    const { municipalityMaster, municipalityQuizResults } = await import('@/lib/db/schema');
    const { clearMasterQueryCache } = await import('@/lib/db/queries/dashboard');

    await db
      .delete(municipalityQuizResults)
      .where(eq(municipalityQuizResults.userId, userId));
    await db
      .delete(municipalityMaster)
      .where(inArray(municipalityMaster.code, TEST_MASTER_ROWS.map((r) => r.code)));
    clearMasterQueryCache();
  });

  it('getDashboardSummaryWithCompletions matches JS reference helpers for current and prev (including JST midnight split & synthetic cities)', async () => {
    const {
      getDashboardSummaryWithCompletions,
      countModeAQuestions,
      getModeAClearedCityNames,
    } = await import('@/lib/db/queries/dashboard');

    const sortedRows = [...allModeARows].sort(
      (a, b) => a.answeredAt.getTime() - b.answeredAt.getTime(),
    );
    const prevRows = sortedRows.filter((r) => r.answeredAt.getTime() < todayStart.getTime());

    const expectedCounts = new Map([
      ['検証伊達市', 2],
      ['検証府中市', 2],
      ['検証単一市', 1],
      ['検証九州市', 1],
    ]);
    const knownCities = new Set(expectedCounts.keys());

    const jsCurrent = countModeAQuestions(sortedRows);
    const jsPrev = countModeAQuestions(prevRows);
    const jsClearedCurrent = [...getModeAClearedCityNames(sortedRows, expectedCounts)].filter((c) =>
      knownCities.has(c),
    ).length;
    const jsClearedPrev = [...getModeAClearedCityNames(prevRows, expectedCounts)].filter((c) =>
      knownCities.has(c),
    ).length;

    const { summary, completionA } = await getDashboardSummaryWithCompletions(userId);

    expect(summary.totalQuestions).toBe(jsCurrent.totalA);
    expect(summary.totalCorrect).toBe(jsCurrent.correctA);
    expect(summary.prev.totalQuestions).toBe(jsPrev.totalA);
    expect(summary.prev.totalCorrect).toBe(jsPrev.correctA);

    // 検証伊達市 (prev), 検証単一市 (prev), 検証府中市 (today split), 検証九州市 (today) => 4 current, 2 prev
    expect(jsClearedCurrent).toBe(4);
    expect(jsClearedPrev).toBe(2);
    expect(completionA.clearedCount).toBe(jsClearedCurrent);
    expect(summary.conquestRateA).toBeCloseTo(
      jsClearedCurrent / completionA.totalMunicipalities,
      10,
    );
    expect(summary.prev.conquestRateA).toBeCloseTo(
      jsClearedPrev / completionA.totalMunicipalities,
      10,
    );
  });

  it('getDifficultyProgressData(mode=A) matches JS reference counts nationwide and per region', async () => {
    const {
      getDifficultyProgressData,
      getModeAClearedCityNames,
      aggregateModeARepDifficultyCounts,
    } = await import('@/lib/db/queries/dashboard');

    const sortedRows = [...allModeARows].sort(
      (a, b) => a.answeredAt.getTime() - b.answeredAt.getTime(),
    );
    const expectedCounts = new Map([
      ['検証伊達市', 2],
      ['検証府中市', 2],
      ['検証単一市', 1],
      ['検証九州市', 1],
    ]);
    const repAll = new Map([
      ['検証伊達市', 'hard'],
      ['検証府中市', 'expert'],
      ['検証単一市', 'easy'],
      ['検証九州市', 'medium'],
    ]);
    const clearedAll = getModeAClearedCityNames(sortedRows, expectedCounts);
    const jsNationwide = aggregateModeARepDifficultyCounts(clearedAll, repAll);

    // 全国
    const nationwideItems = await getDifficultyProgressData(userId, {
      mode: 'A',
      region: '全国',
    });
    const nationwideMap = new Map(nationwideItems.map((i) => [i.difficulty, i.clearedCount]));
    for (const diff of ['easy', 'medium', 'hard', 'expert'] as const) {
      expect(nationwideMap.get(diff)).toBe(jsNationwide.get(diff) ?? 0);
    }

    // 北海道フィルタ: 検証伊達市（北海道 easy + 福島 hard => 代表難易度 hard）が 1 件クリア
    const hokkaidoItems = await getDifficultyProgressData(userId, {
      mode: 'A',
      region: '北海道',
    });
    const hokkaidoMap = new Map(hokkaidoItems.map((i) => [i.difficulty, i.clearedCount]));
    expect(hokkaidoMap.get('hard')).toBe(1);
    expect(hokkaidoMap.get('easy')).toBe(0);
    expect(hokkaidoMap.get('medium')).toBe(0);
    expect(hokkaidoMap.get('expert')).toBe(0);

    // 関東フィルタ: 検証府中市（東京都 medium + 広島県 expert => 代表難易度 expert）が 1 件クリア
    const kantoItems = await getDifficultyProgressData(userId, {
      mode: 'A',
      region: '関東',
    });
    const kantoMap = new Map(kantoItems.map((i) => [i.difficulty, i.clearedCount]));
    expect(kantoMap.get('expert')).toBe(1);
    expect(kantoMap.get('easy')).toBe(0);
    expect(kantoMap.get('medium')).toBe(0);
    expect(kantoMap.get('hard')).toBe(0);

    // 四国フィルタ: 該当市なし => 全難易度 0
    const shikokuItems = await getDifficultyProgressData(userId, {
      mode: 'A',
      region: '四国',
    });
    for (const item of shikokuItems) {
      expect(item.clearedCount).toBe(0);
    }
  });

  it('getCompletionByModeData(mode=A) honors asOf and region filters', async () => {
    const { getCompletionByModeData } = await import('@/lib/db/queries/dashboard');

    const prevNationwide = await getCompletionByModeData(userId, {
      mode: 'A',
      region: '全国',
      asOf: todayStart,
    });
    // prev 時点では 検証伊達市 + 検証単一市 = 2 件（検証府中市は 1/2 件のみ）
    expect(prevNationwide.clearedCount).toBe(2);

    const prevKanto = await getCompletionByModeData(userId, {
      mode: 'A',
      region: '関東',
      asOf: todayStart,
    });
    // prev 時点では 検証府中市 は未クリア
    expect(prevKanto.clearedCount).toBe(0);

    const currentKanto = await getCompletionByModeData(userId, {
      mode: 'A',
      region: '関東',
    });
    expect(currentKanto.clearedCount).toBe(1);
  });

  it('Analytics SSR request-scoped cache deduplicates nationwide Mode A scan and returns consistent data', async () => {
    const { runWithModeASummaryCache } = await import('@/lib/db/queries/mode-a-request-cache');
    const { getDashboardSummaryData, getDifficultyProgressData } = await import(
      '@/lib/db/queries/dashboard'
    );

    const [summary, diffProgress] = await runWithModeASummaryCache(() =>
      Promise.all([
        getDashboardSummaryData(userId),
        getDifficultyProgressData(userId, { mode: 'all', region: '全国' }),
      ]),
    );

    expect(summary.totalQuestions).toBe(8);
    expect(summary.totalCorrect).toBe(6);
    const totalClearedAcrossDiffs = diffProgress.reduce((sum, item) => sum + item.clearedCount, 0);
    // Mode A のみ回答しているため、全難易度のクリア合計は Mode A クリア数 (4) と一致する
    expect(totalClearedAcrossDiffs).toBe(4);
  });
});

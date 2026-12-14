/**
 * seed.ts のシードに対する主要指標のゴールデン期待値（T005 / AC4）。
 *
 * シード内訳（seed.ts buildRows、すべて municipalityName='テスト市'、master 非存在コード）:
 *   prev(48h前): [T01/A/✓] [T01/A/✗] [T02/B/✓] [T02/A/✗]
 *     - Mode A 3行は同一市名・同時刻のため 1問に正規化（全県正解でないため ✗）
 *     - Non-A は T02/B/✓ の 1問 → prev: totalQuestions=2, totalCorrect=1
 *   today(now):  [T03/A/✓] [T03/A/✓] [T01/B/✗]
 *     - Mode A 2行は同一市名・同時刻のため 1問に正規化（全県正解のため ✓）
 *     - Non-A は T01/B/✗ の 1問 → 全期間: totalQuestions=4, totalCorrect=2
 *   clearedCount:
 *     - municipality_master との JOIN 必須のため synthetic code (T01..T03) は 0 件
 *
 * master 依存の coverageRate のみ環境依存のため、ここでは持たず
 * テスト側で getMasterPoolSize('all') から同一式で導出して照合する。
 */
export const expectedSummary = {
  // 全期間（Mode A 正規化後 2問 + Non-A 2問 = 4問）
  totalQuestions: 4,
  totalCorrect: 2, // ✓: today Mode A (1), prev T02/B (1)
  studiedCount: 3, // DISTINCT code: T01, T02, T03
  clearedCount: 0, // synthetic code は municipality_master 非存在のため 0
  // 当日0:00より前（Mode A 正規化後 1問 + Non-A 1問 = 2問）
  prev: {
    totalQuestions: 2,
    totalCorrect: 1, // ✓: T02/B
    studiedCount: 2, // DISTINCT code: T01, T02
    clearedCount: 0, // synthetic code は municipality_master 非存在のため 0
  },
} as const;

export const expectedOverallAccuracy =
  expectedSummary.totalCorrect / expectedSummary.totalQuestions; // 2/4 = 0.5
export const expectedPrevOverallAccuracy =
  expectedSummary.prev.totalCorrect / expectedSummary.prev.totalQuestions; // 1/2 = 0.5

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { queryKeys } from '@/lib/query-keys';

vi.mock('server-only', () => ({}));

const mockGetCurrentUserId = vi.fn<() => Promise<string | null>>();
vi.mock('@/lib/auth/current-user', () => ({
  getCurrentUserId: () => mockGetCurrentUserId(),
}));

const mockSummary = {
  totalQuestions: 10,
  totalCorrect: 8,
  overallAccuracy: 0.8,
  studiedCount: 5,
  clearedCount: 4,
  totalMunicipalities: 100,
  coverageRate: 0.04,
  conquestRateA: 0.1,
  conquestRateD: 0.2,
  prev: {
    totalQuestions: 5,
    totalCorrect: 4,
    overallAccuracy: 0.8,
    studiedCount: 3,
    clearedCount: 2,
    totalMunicipalities: 100,
    coverageRate: 0.02,
    conquestRateA: 0.05,
    conquestRateD: 0.1,
  },
};

const mockCompletionA = {
  clearedCount: 10,
  totalMunicipalities: 100,
  coverageRate: 0.1,
};

const mockCompletionD = {
  clearedCount: 20,
  totalMunicipalities: 100,
  coverageRate: 0.2,
};

const mockSrsSummary = {
  dueCount: 3,
  reviewingCount: 12,
  graduatedCount: 4,
  nextDueAt: '2026-12-13T00:00:00.000Z',
};

const mockSrsSchedule = [{ date: '2026-12-13', count: 2 }];

const mockGetDashboardSummaryWithCompletions = vi.fn();
const mockGetDashboardSummaryData = vi.fn();
const mockGetStreakData = vi.fn();
const mockGetCompletionByModeData = vi.fn();
const mockGetDifficultyProgressData = vi.fn();
const mockGetAccuracyTrendData = vi.fn();
const mockGetCompletionTrendData = vi.fn();
const mockGetWeaknessRankingData = vi.fn();
const mockGetDueReviewSummaryData = vi.fn();
const mockGetUpcomingReviewScheduleData = vi.fn();

vi.mock('@/lib/db/queries/dashboard', () => ({
  getDashboardSummaryWithCompletions: (...args: unknown[]) =>
    mockGetDashboardSummaryWithCompletions(...args),
  getDashboardSummaryData: (...args: unknown[]) => mockGetDashboardSummaryData(...args),
  getStreakData: (...args: unknown[]) => mockGetStreakData(...args),
  getCompletionByModeData: (...args: unknown[]) => mockGetCompletionByModeData(...args),
  getDifficultyProgressData: (...args: unknown[]) => mockGetDifficultyProgressData(...args),
  getAccuracyTrendData: (...args: unknown[]) => mockGetAccuracyTrendData(...args),
  getCompletionTrendData: (...args: unknown[]) => mockGetCompletionTrendData(...args),
  getWeaknessRankingData: (...args: unknown[]) => mockGetWeaknessRankingData(...args),
}));

vi.mock('@/lib/db/queries/srs', () => ({
  getDueReviewSummaryData: (...args: unknown[]) => mockGetDueReviewSummaryData(...args),
  getUpcomingReviewScheduleData: (...args: unknown[]) => mockGetUpcomingReviewScheduleData(...args),
}));

import { getDashboardDehydratedState } from '@/lib/dashboard/prefetch';
import { getAnalyticsDehydratedState } from '@/lib/analytics/prefetch';

describe('SSR prefetch hydration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentUserId.mockResolvedValue('user-123');
    mockGetDashboardSummaryWithCompletions.mockResolvedValue({
      summary: mockSummary,
      completionA: mockCompletionA,
      completionD: mockCompletionD,
    });
    mockGetDashboardSummaryData.mockResolvedValue(mockSummary);
    mockGetDifficultyProgressData.mockResolvedValue([]);
    mockGetAccuracyTrendData.mockResolvedValue([]);
    mockGetCompletionTrendData.mockResolvedValue([]);
    mockGetWeaknessRankingData.mockResolvedValue([]);
    mockGetDueReviewSummaryData.mockResolvedValue(mockSrsSummary);
    mockGetUpcomingReviewScheduleData.mockResolvedValue(mockSrsSchedule);
  });

  it('getDashboardDehydratedState hydrates summary, A/D completion, srsSummary, and srsSchedule(7) without streak or getCompletionByModeData', async () => {
    const state = await getDashboardDehydratedState();
    expect(state).not.toBeNull();

    const byKey = new Map(
      state?.queries.map((q) => [JSON.stringify(q.queryKey), q.state.data]) ?? [],
    );

    expect(byKey.get(JSON.stringify(queryKeys.dashboard.summary()))).toEqual(mockSummary);
    expect(byKey.get(JSON.stringify(queryKeys.dashboard.completion('A', '全国')))).toEqual(
      mockCompletionA,
    );
    expect(byKey.get(JSON.stringify(queryKeys.dashboard.completion('D', '全国')))).toEqual(
      mockCompletionD,
    );
    expect(byKey.get(JSON.stringify(queryKeys.dashboard.srsSummary()))).toEqual(mockSrsSummary);
    expect(byKey.get(JSON.stringify(queryKeys.dashboard.srsSchedule(7)))).toEqual(mockSrsSchedule);
    expect(byKey.has(JSON.stringify(queryKeys.dashboard.streak()))).toBe(false);

    expect(mockGetDashboardSummaryWithCompletions).toHaveBeenCalledWith('user-123');
    expect(mockGetStreakData).not.toHaveBeenCalled();
    expect(mockGetCompletionByModeData).not.toHaveBeenCalled();
  });

  it('getDashboardDehydratedState returns null when unauthenticated', async () => {
    mockGetCurrentUserId.mockResolvedValue(null);
    const state = await getDashboardDehydratedState();
    expect(state).toBeNull();
    expect(mockGetDashboardSummaryWithCompletions).not.toHaveBeenCalled();
  });

  it('getAnalyticsDehydratedState hydrates the 5 rendered analytics queries without calling getStreakData', async () => {
    const state = await getAnalyticsDehydratedState();
    expect(state).not.toBeNull();

    const keys = new Set(state?.queries.map((q) => JSON.stringify(q.queryKey)) ?? []);
    expect(keys.has(JSON.stringify(queryKeys.dashboard.summary()))).toBe(true);
    expect(keys.has(JSON.stringify(queryKeys.dashboard.difficulty('all', '全国')))).toBe(true);
    expect(keys.has(JSON.stringify(queryKeys.dashboard.trend('all', 'all', '全国')))).toBe(true);
    expect(
      keys.has(JSON.stringify(queryKeys.dashboard.completionTrend('all', 'all', '全国'))),
    ).toBe(true);
    expect(keys.has(JSON.stringify(queryKeys.dashboard.weakness('all', 'all', '全国')))).toBe(true);
    expect(keys.has(JSON.stringify(queryKeys.dashboard.streak()))).toBe(false);

    expect(mockGetStreakData).not.toHaveBeenCalled();
  });
});

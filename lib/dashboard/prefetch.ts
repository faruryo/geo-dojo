import 'server-only';
import { type DehydratedState } from '@tanstack/react-query';
import { getCurrentUserId } from '@/lib/auth/current-user';
import { getQueryClient } from '@/lib/get-query-client';
import { queryKeys } from '@/lib/query-keys';
import { safeDehydrateWithTimeout } from '@/lib/dashboard/prefetch-helpers';
import { getDashboardSummaryWithCompletions } from '@/lib/db/queries/dashboard';
import {
  getDueReviewSummaryData,
  getUpcomingReviewScheduleData,
} from '@/lib/db/queries/srs';

/**
 * ファーストビュー（サマリ・A/D 制覇進捗・復習）の read を認証1回＋Promise.all で取得し dehydrate する。
 * getDashboardSummaryData と同等のサマリに加えて Mode A/D 制覇進捗も追加 SQL なしで seed する。
 * 下部チャートは inView 後のクライアント取得に委ね、バッチ最遅を押し上げない（#66）。
 */

export async function getDashboardDehydratedState(): Promise<DehydratedState | null> {
  const userId = await getCurrentUserId();
  if (!userId) return null;

  const queryClient = getQueryClient();

  const prefetchAll = Promise.all([
    queryClient.prefetchQuery({
      queryKey: queryKeys.dashboard.summary(),
      queryFn: async () => {
        const { summary, completionA, completionD } =
          await getDashboardSummaryWithCompletions(userId);
        queryClient.setQueryData(queryKeys.dashboard.completion('A', '全国'), completionA);
        queryClient.setQueryData(queryKeys.dashboard.completion('D', '全国'), completionD);
        return summary;
      },
    }),
    queryClient.prefetchQuery({
      queryKey: queryKeys.dashboard.srsSummary(),
      queryFn: () => getDueReviewSummaryData(userId),
    }),
    queryClient.prefetchQuery({
      queryKey: queryKeys.dashboard.srsSchedule(7),
      queryFn: () => getUpcomingReviewScheduleData(userId, 7),
    }),
  ]);

  return safeDehydrateWithTimeout(queryClient, prefetchAll);
}

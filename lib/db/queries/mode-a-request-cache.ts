import { AsyncLocalStorage } from 'node:async_hooks';

export interface ModeASummaryAggregate {
  totalA: number;
  correctA: number;
  prevTotalA: number;
  prevCorrectA: number;
  modeAClearedCount: number;
  prevModeAClearedCount: number;
  clearedByDifficulty: Map<string, number>;
}

const modeASummaryRequestStore = new AsyncLocalStorage<
  Map<string, Promise<ModeASummaryAggregate>>
>();

/**
 * 1 リクエスト内の並列読み取り（例: /analytics SSR の summary と difficulty）で
 * 全国 Mode A 集計クエリを共有するための非同期スコープを開く。
 * リクエストごとに新しい Map を生成するため、ユーザー間・リクエスト間のデータ混在は起きない。
 */
export function runWithModeASummaryCache<T>(fn: () => Promise<T>): Promise<T> {
  if (modeASummaryRequestStore.getStore()) {
    return fn();
  }
  return modeASummaryRequestStore.run(new Map(), fn);
}

export function hasActiveModeASummaryCache(): boolean {
  return modeASummaryRequestStore.getStore() !== undefined;
}

export function getOrFetchModeASummaryAggregate(
  cacheKey: string,
  fetcher: () => Promise<ModeASummaryAggregate>,
): Promise<ModeASummaryAggregate> {
  const store = modeASummaryRequestStore.getStore();
  if (!store) {
    return fetcher();
  }

  const cached = store.get(cacheKey);
  if (cached) {
    return cached;
  }

  const promise = fetcher().catch((err) => {
    store.delete(cacheKey);
    throw err;
  });
  store.set(cacheKey, promise);
  return promise;
}

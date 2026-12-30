import type { Topology } from 'topojson-specification';
import { getPrefectureCode } from '@/lib/quiz/municipality-data';

const topologyCache = new Map<string, Promise<Topology>>();

export function getMunicipalityTopologyUrl(prefecture: string): string | null {
  const prefCode = getPrefectureCode(prefecture);
  if (!prefCode) return null;
  return `/maps/municipalities/${prefCode}.topojson`;
}

export function loadMunicipalityTopology(
  prefecture: string,
  fetcher: typeof fetch = fetch,
): Promise<Topology> {
  const prefCode = getPrefectureCode(prefecture);
  if (!prefCode) {
    return Promise.reject(new Error(`Unknown prefecture: ${prefecture}`));
  }

  const cached = topologyCache.get(prefCode);
  if (cached) return cached;

  const url = `/maps/municipalities/${prefCode}.topojson`;
  const promise = fetcher(url)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`Failed to load municipality map data (${response.status})`);
      }
      return response.json() as Promise<Topology>;
    })
    .catch((err: unknown) => {
      topologyCache.delete(prefCode);
      throw err;
    });

  topologyCache.set(prefCode, promise);
  return promise;
}

export function clearMunicipalityTopologyCache(): void {
  topologyCache.clear();
}

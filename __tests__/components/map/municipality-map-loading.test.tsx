// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { MunicipalityMap } from '@/components/map/MunicipalityMap';
import {
  clearMunicipalityTopologyCache,
  getMunicipalityTopologyUrl,
  loadMunicipalityTopology,
} from '@/lib/map/municipality-topology';
import { ALL_PREFECTURES, PREFECTURE_CODE, getPrefectureCode } from '@/lib/quiz/municipality-data';
import {
  createGoogleMapsLibraryStub,
  createGoogleMapsMockHarness,
  createSquareTopology,
  installGoogleMapsGlobal,
  mountTestRoot,
  type MountedTestRoot,
} from './google-maps-test-harness';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

const mockTokyoTopology = createSquareTopology([
  {
    origin: [139.75, 35.68],
    properties: { code: '13101', nam_ja: '千代田区', pref_ja: '東京都' },
  },
]);

const mockOsakaTopology = createSquareTopology([
  {
    origin: [135.52, 34.7],
    properties: { code: '27102', nam_ja: '都島区', pref_ja: '大阪府' },
  },
]);

const mapsHarness = createGoogleMapsMockHarness();

vi.mock('@googlemaps/js-api-loader', () => ({
  setOptions: vi.fn(),
  importLibrary: vi.fn(async () => createGoogleMapsLibraryStub(mapsHarness)),
}));

describe('PREFECTURE_CODE and per-prefecture topology URLs', () => {
  it('maps all 47 entries in ALL_PREFECTURES to unique 2-digit JIS codes 01..47', () => {
    expect(ALL_PREFECTURES).toHaveLength(47);
    const codes = ALL_PREFECTURES.map((pref) => getPrefectureCode(pref));
    const uniqueCodes = new Set(codes);

    expect(Object.keys(PREFECTURE_CODE)).toHaveLength(47);
    expect(uniqueCodes.size).toBe(47);
    expect(PREFECTURE_CODE['北海道']).toBe('01');
    expect(PREFECTURE_CODE['東京都']).toBe('13');
    expect(PREFECTURE_CODE['大阪府']).toBe('27');
    expect(PREFECTURE_CODE['沖縄県']).toBe('47');

    for (let i = 1; i <= 47; i++) {
      expect(uniqueCodes.has(String(i).padStart(2, '0'))).toBe(true);
    }
  });

  it('resolves prefecture names to /maps/municipalities/<code>.topojson and returns null for unknown names', () => {
    expect(getMunicipalityTopologyUrl('東京都')).toBe('/maps/municipalities/13.topojson');
    expect(getMunicipalityTopologyUrl('北海道')).toBe('/maps/municipalities/01.topojson');
    expect(getMunicipalityTopologyUrl('架空県')).toBeNull();
  });
});

describe('loadMunicipalityTopology caching and eviction', () => {
  beforeEach(() => {
    clearMunicipalityTopologyCache();
  });

  it('deduplicates concurrent in-flight requests for the same prefecture', async () => {
    let resolveFetch!: (value: Response) => void;
    const fetcher = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    ) as unknown as typeof fetch;

    const p1 = loadMunicipalityTopology('東京都', fetcher);
    const p2 = loadMunicipalityTopology('東京都', fetcher);

    expect(p1).toBe(p2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('/maps/municipalities/13.topojson');

    resolveFetch({
      ok: true,
      json: async () => mockTokyoTopology,
    } as Response);

    const [t1, t2] = await Promise.all([p1, p2]);
    expect(t1).toBe(mockTokyoTopology);
    expect(t2).toBe(mockTokyoTopology);
  });

  it('evicts rejected promises on HTTP error so subsequent retries succeed', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => mockTokyoTopology,
      }) as unknown as typeof fetch;

    await expect(loadMunicipalityTopology('東京都', fetcher)).rejects.toThrow(
      'Failed to load municipality map data (503)',
    );

    const topology = await loadMunicipalityTopology('東京都', fetcher);
    expect(topology).toBe(mockTokyoTopology);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('evicts rejected promises on network failure so subsequent retries succeed', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => mockTokyoTopology,
      }) as unknown as typeof fetch;

    await expect(loadMunicipalityTopology('東京都', fetcher)).rejects.toThrow('Network offline');

    const topology = await loadMunicipalityTopology('東京都', fetcher);
    expect(topology).toBe(mockTokyoTopology);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('MunicipalityMap per-prefecture fetching', () => {
  let mounted: MountedTestRoot;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clearMunicipalityTopologyCache();
    mounted = mountTestRoot();
    installGoogleMapsGlobal(mapsHarness);

    fetchMock = vi.fn().mockImplementation((url: string) => {
      const data = url.endsWith('/27.topojson') ? mockOsakaTopology : mockTokyoTopology;
      return Promise.resolve({
        ok: true,
        json: async () => data,
      });
    });
    (global as unknown as Record<string, unknown>).fetch = fetchMock;
  });

  afterEach(() => {
    mounted.cleanup();
    vi.restoreAllMocks();
  });

  it('fetches /maps/municipalities/13.topojson for 東京都 and reuses cache across remounts and prefecture switches', async () => {
    await mounted.renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '東京都',
        onMunicipalityClick: vi.fn(),
        qIdx: 0,
      }),
      30,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/maps/municipalities/13.topojson');
    expect(mapsHarness.dataLayer.addGeoJson).toHaveBeenCalledTimes(1);

    // Switch to 大阪府 -> fetches /maps/municipalities/27.topojson
    await mounted.renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '大阪府',
        onMunicipalityClick: vi.fn(),
        qIdx: 1,
      }),
      30,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith('/maps/municipalities/27.topojson');

    // Switch back to 東京都 -> served from cache with zero new fetch calls
    await mounted.renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '東京都',
        onMunicipalityClick: vi.fn(),
        qIdx: 2,
      }),
      30,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('calls onLoadError on fetch failure and succeeds on retry after cache eviction', async () => {
    const onLoadError = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    fetchMock.mockRejectedValueOnce(new Error('Temporary network error'));

    await mounted.renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '東京都',
        onMunicipalityClick: vi.fn(),
        onLoadError,
        qIdx: 0,
      }),
      30,
    );

    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Unmount and remount to retry 東京都
    mounted.remount();

    await mounted.renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '東京都',
        onMunicipalityClick: vi.fn(),
        onLoadError,
        qIdx: 0,
      }),
      30,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(mapsHarness.dataLayer.addGeoJson).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });

  it('calls onLoadError without calling fetch when prefecture is unknown', async () => {
    const onLoadError = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await mounted.renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '存在しない県',
        onMunicipalityClick: vi.fn(),
        onLoadError,
        qIdx: 0,
      }),
      30,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(onLoadError).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });
});

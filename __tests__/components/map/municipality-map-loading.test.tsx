// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Topology } from 'topojson-specification';
import { MunicipalityMap } from '@/components/map/MunicipalityMap';
import {
  clearMunicipalityTopologyCache,
  getMunicipalityTopologyUrl,
  loadMunicipalityTopology,
} from '@/lib/map/municipality-topology';
import { ALL_PREFECTURES, PREFECTURE_CODE, getPrefectureCode } from '@/lib/quiz/municipality-data';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

const mockTokyoTopology: Topology = {
  type: 'Topology',
  objects: {
    'N03-20240101': {
      type: 'GeometryCollection',
      geometries: [
        {
          type: 'Polygon',
          arcs: [[0]],
          properties: { code: '13101', nam_ja: '千代田区', pref_ja: '東京都' },
        },
      ],
    },
  },
  arcs: [
    [
      [139.75, 35.68],
      [0.02, 0.0],
      [0.0, 0.02],
      [-0.02, 0.0],
      [0.0, -0.02],
    ],
  ],
  transform: { scale: [1, 1], translate: [0, 0] },
};

const mockOsakaTopology: Topology = {
  type: 'Topology',
  objects: {
    'N03-20240101': {
      type: 'GeometryCollection',
      geometries: [
        {
          type: 'Polygon',
          arcs: [[0]],
          properties: { code: '27102', nam_ja: '都島区', pref_ja: '大阪府' },
        },
      ],
    },
  },
  arcs: [
    [
      [135.52, 34.7],
      [0.02, 0.0],
      [0.0, 0.02],
      [-0.02, 0.0],
      [0.0, -0.02],
    ],
  ],
  transform: { scale: [1, 1], translate: [0, 0] },
};

let mockMap: {
  fitBounds: ReturnType<typeof vi.fn>;
  getZoom: ReturnType<typeof vi.fn>;
  setZoom: ReturnType<typeof vi.fn>;
};

let mockDataLayer: {
  addListener: ReturnType<typeof vi.fn>;
  forEach: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  addGeoJson: ReturnType<typeof vi.fn>;
  setStyle: ReturnType<typeof vi.fn>;
  setMap: ReturnType<typeof vi.fn>;
};

vi.mock('@googlemaps/js-api-loader', () => ({
  setOptions: vi.fn(),
  importLibrary: vi.fn().mockImplementation(() =>
    Promise.resolve({
      Map: function () {
        return mockMap;
      },
      Data: function () {
        return mockDataLayer;
      },
    }),
  ),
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
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  const renderAndSettle = async (element: React.ReactElement) => {
    await act(async () => {
      root.render(element);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  };

  beforeEach(() => {
    clearMunicipalityTopologyCache();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'mock-key';

    mockMap = {
      fitBounds: vi.fn(),
      getZoom: vi.fn().mockReturnValue(10),
      setZoom: vi.fn(),
    };

    mockDataLayer = {
      addListener: vi.fn(),
      forEach: vi.fn(),
      remove: vi.fn(),
      addGeoJson: vi.fn(),
      setStyle: vi.fn(),
      setMap: vi.fn(),
    };

    class MockLatLngBounds {
      extend = vi.fn();
      isEmpty = vi.fn().mockReturnValue(true);
    }

    (global as unknown as Record<string, unknown>).google = {
      maps: {
        Map: vi.fn().mockImplementation(() => mockMap),
        Data: vi.fn().mockImplementation(() => mockDataLayer),
        LatLngBounds: MockLatLngBounds,
        ControlPosition: { RIGHT_CENTER: 7 },
        event: { addListenerOnce: vi.fn() },
      },
    };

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
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('fetches /maps/municipalities/13.topojson for 東京都 and reuses cache across remounts and prefecture switches', async () => {
    await renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '東京都',
        onMunicipalityClick: vi.fn(),
        qIdx: 0,
      }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/maps/municipalities/13.topojson');
    expect(mockDataLayer.addGeoJson).toHaveBeenCalledTimes(1);

    // Switch to 大阪府 -> fetches /maps/municipalities/27.topojson
    await renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '大阪府',
        onMunicipalityClick: vi.fn(),
        qIdx: 1,
      }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith('/maps/municipalities/27.topojson');

    // Switch back to 東京都 -> served from cache with zero new fetch calls
    await renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '東京都',
        onMunicipalityClick: vi.fn(),
        qIdx: 2,
      }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('calls onLoadError on fetch failure and succeeds on retry after cache eviction', async () => {
    const onLoadError = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    fetchMock.mockRejectedValueOnce(new Error('Temporary network error'));

    await renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '東京都',
        onMunicipalityClick: vi.fn(),
        onLoadError,
        qIdx: 0,
      }),
    );

    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Unmount and remount to retry 東京都
    act(() => {
      root.unmount();
    });
    root = createRoot(container);

    await renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '東京都',
        onMunicipalityClick: vi.fn(),
        onLoadError,
        qIdx: 0,
      }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(mockDataLayer.addGeoJson).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });

  it('calls onLoadError without calling fetch when prefecture is unknown', async () => {
    const onLoadError = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await renderAndSettle(
      React.createElement(MunicipalityMap, {
        prefecture: '存在しない県',
        onMunicipalityClick: vi.fn(),
        onLoadError,
        qIdx: 0,
      }),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(onLoadError).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });
});

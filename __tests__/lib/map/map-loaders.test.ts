import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Topology } from 'topojson-specification';

const importLibraryMock = vi.fn<() => Promise<google.maps.MapsLibrary>>();
const setOptionsMock = vi.fn();

vi.mock('@googlemaps/js-api-loader', () => ({
  importLibrary: () => importLibraryMock(),
  setOptions: (opts: unknown) => setOptionsMock(opts),
}));

import {
  JAPAN_TOPOJSON_URL,
  MUNICIPALITY_TOPOJSON_URL,
  MapLoadError,
  classifyMapLoadError,
  loadGoogleMapsLibrary,
  loadJapanTopology,
  loadMunicipalityTopology,
  resetMapLoadersForTest,
} from '@/lib/map/map-loaders';

const sampleTopology = {
  type: 'Topology',
  objects: {},
  arcs: [],
} as unknown as Topology;

const originalApiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

beforeEach(() => {
  resetMapLoadersForTest();
  importLibraryMock.mockReset();
  setOptionsMock.mockReset();
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'test-api-key';
});

afterEach(() => {
  resetMapLoadersForTest();
  vi.unstubAllGlobals();
  if (originalApiKey === undefined) {
    delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  } else {
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = originalApiKey;
  }
});

describe('classifyMapLoadError', () => {
  it('classifies fatal MapLoadError as fatal and others as transient', () => {
    expect(classifyMapLoadError(new MapLoadError('fatal', 'auth failed'))).toBe('fatal');
    expect(classifyMapLoadError(new MapLoadError('transient', 'network down'))).toBe('transient');
    expect(classifyMapLoadError(new Error('timeout'))).toBe('transient');
    expect(classifyMapLoadError('unknown')).toBe('transient');
  });
});

describe('loadJapanTopology', () => {
  it('deduplicates concurrent in-flight requests and caches resolved topology', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => sampleTopology,
    });
    vi.stubGlobal('fetch', fetchMock);

    const [a, b] = await Promise.all([loadJapanTopology(), loadJapanTopology()]);
    const c = await loadJapanTopology();

    expect(a).toBe(sampleTopology);
    expect(b).toBe(sampleTopology);
    expect(c).toBe(sampleTopology);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(JAPAN_TOPOJSON_URL);
  });

  it('rejects when response.ok is false and evicts rejected promise so retry succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => sampleTopology });
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadJapanTopology()).rejects.toThrow(/503/);
    const recovered = await loadJapanTopology();

    expect(recovered).toBe(sampleTopology);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('loadMunicipalityTopology', () => {
  it('evicts rejected network promise so retry fetches /japan-municipalities.topojson again', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => sampleTopology });
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadMunicipalityTopology()).rejects.toThrow('offline');
    const recovered = await loadMunicipalityTopology();

    expect(recovered).toBe(sampleTopology);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(MUNICIPALITY_TOPOJSON_URL);
  });
});

describe('loadGoogleMapsLibrary', () => {
  it('rejects with fatal MapLoadError when NEXT_PUBLIC_GOOGLE_MAPS_API_KEY is missing', async () => {
    delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

    let caught: unknown;
    try {
      await loadGoogleMapsLibrary();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(MapLoadError);
    expect(classifyMapLoadError(caught)).toBe('fatal');
    expect(importLibraryMock).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent calls and evicts rejected importLibrary promise for retry', async () => {
    const fakeMaps = { Map: vi.fn(), Data: vi.fn() } as unknown as google.maps.MapsLibrary;
    importLibraryMock
      .mockRejectedValueOnce(new Error('script timeout'))
      .mockResolvedValueOnce(fakeMaps);

    await expect(loadGoogleMapsLibrary()).rejects.toThrow('script timeout');
    const [first, second] = await Promise.all([
      loadGoogleMapsLibrary(),
      loadGoogleMapsLibrary(),
    ]);

    expect(first).toBe(fakeMaps);
    expect(second).toBe(fakeMaps);
    expect(importLibraryMock).toHaveBeenCalledTimes(2);
  });
});

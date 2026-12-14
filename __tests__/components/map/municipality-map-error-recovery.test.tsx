// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const importLibraryMock = vi.fn<() => Promise<google.maps.MapsLibrary>>();
const setOptionsMock = vi.fn();

vi.mock('@googlemaps/js-api-loader', () => ({
  importLibrary: () => importLibraryMock(),
  setOptions: (opts: unknown) => setOptionsMock(opts),
}));

import { MunicipalityMap } from '@/components/map/MunicipalityMap';
import { resetMapLoadersForTest, type MapLoadErrorReason } from '@/lib/map/map-loaders';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

const mockTopology = {
  type: 'Topology',
  objects: {
    japan: {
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

const originalApiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

function installMockGoogleGlobal() {
  const mockMap = {
    fitBounds: vi.fn(),
    getZoom: vi.fn().mockReturnValue(10),
    setZoom: vi.fn(),
  };
  const mockDataLayer = {
    addListener: vi.fn(),
    forEach: vi.fn(),
    remove: vi.fn(),
    addGeoJson: vi.fn(),
    setStyle: vi.fn(),
    setMap: vi.fn(),
  };

  class MockLatLngBounds {
    extend = vi.fn();
    isEmpty = vi.fn().mockReturnValue(false);
  }

  (globalThis as unknown as Record<string, unknown>).google = {
    maps: {
      LatLngBounds: MockLatLngBounds,
      ControlPosition: { RIGHT_CENTER: 7 },
      event: { addListenerOnce: vi.fn() },
    },
  };

  return {
    Map: function () {
      return mockMap;
    },
    Data: function () {
      return mockDataLayer;
    },
  } as unknown as google.maps.MapsLibrary;
}

describe('MunicipalityMap error classification and gm_authFailure cleanup', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetMapLoadersForTest();
    importLibraryMock.mockReset();
    setOptionsMock.mockReset();
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'mock-key';
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    resetMapLoadersForTest();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { gm_authFailure?: () => void }).gm_authFailure;
    if (originalApiKey === undefined) {
      delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    } else {
      process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = originalApiKey;
    }
  });

  it('reports transient error on importLibrary rejection and succeeds after retry remount', async () => {
    const fakeMaps = installMockGoogleGlobal();
    importLibraryMock
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce(fakeMaps);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => mockTopology }),
    );
    const onLoadError = vi.fn<(reason: MapLoadErrorReason) => void>();

    await act(async () => {
      root.render(
        <MunicipalityMap
          key={0}
          prefecture="東京都"
          onMunicipalityClick={vi.fn()}
          onLoadError={onLoadError}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onLoadError).toHaveBeenCalledExactlyOnceWith('transient');

    onLoadError.mockClear();
    await act(async () => {
      root.render(
        <MunicipalityMap
          key={1}
          prefecture="東京都"
          onMunicipalityClick={vi.fn()}
          onLoadError={onLoadError}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onLoadError).not.toHaveBeenCalled();
    expect(importLibraryMock).toHaveBeenCalledTimes(2);
  });

  it('reports fatal error when NEXT_PUBLIC_GOOGLE_MAPS_API_KEY is missing', async () => {
    delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => mockTopology }),
    );
    const onLoadError = vi.fn<(reason: MapLoadErrorReason) => void>();

    await act(async () => {
      root.render(
        <MunicipalityMap
          prefecture="東京都"
          onMunicipalityClick={vi.fn()}
          onLoadError={onLoadError}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onLoadError).toHaveBeenCalledExactlyOnceWith('fatal');
  });

  it('reports fatal on window.gm_authFailure and restores previous handler on unmount', async () => {
    const fakeMaps = installMockGoogleGlobal();
    importLibraryMock.mockResolvedValue(fakeMaps);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => mockTopology }),
    );
    const previousHandler = vi.fn();
    const win = window as unknown as { gm_authFailure?: () => void };
    win.gm_authFailure = previousHandler;

    const onLoadError = vi.fn<(reason: MapLoadErrorReason) => void>();
    await act(async () => {
      root.render(
        <MunicipalityMap
          prefecture="東京都"
          onMunicipalityClick={vi.fn()}
          onLoadError={onLoadError}
        />,
      );
    });

    expect(win.gm_authFailure).not.toBe(previousHandler);
    act(() => {
      win.gm_authFailure?.();
    });
    expect(onLoadError).toHaveBeenCalledExactlyOnceWith('fatal');

    act(() => {
      root.unmount();
    });
    expect(win.gm_authFailure).toBe(previousHandler);
  });

  it('deletes window.gm_authFailure on unmount when no previous handler existed', async () => {
    const fakeMaps = installMockGoogleGlobal();
    importLibraryMock.mockResolvedValue(fakeMaps);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => mockTopology }),
    );
    const win = window as unknown as { gm_authFailure?: () => void };
    delete win.gm_authFailure;

    await act(async () => {
      root.render(
        <MunicipalityMap
          prefecture="東京都"
          onMunicipalityClick={vi.fn()}
          onLoadError={vi.fn()}
        />,
      );
    });
    expect(typeof win.gm_authFailure).toBe('function');

    act(() => {
      root.unmount();
    });
    expect(win.gm_authFailure).toBeUndefined();
    expect('gm_authFailure' in win).toBe(false);
  });
});

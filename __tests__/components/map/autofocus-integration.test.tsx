// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { MunicipalityMap } from '@/components/map/MunicipalityMap';
import { JapanMap } from '@/components/map/JapanMap';
import {
  createGoogleMapsLibraryStub,
  createGoogleMapsMockHarness,
  createSquareTopology,
  installGoogleMapsGlobal,
  mountTestRoot,
  type MountedTestRoot,
} from './google-maps-test-harness';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

// Mock TopoJSON topology
const mockTopology = createSquareTopology(
  [
    {
      origin: [139.75, 35.68],
      properties: { code: '13101', nam_ja: '千代田区', pref_ja: '東京都' },
    },
    {
      origin: [139.77, 35.67],
      properties: { code: '13102', nam_ja: '中央区', pref_ja: '東京都' },
    },
  ],
  'japan',
);

const mockJapanTopology = createSquareTopology(
  [{ origin: [139.75, 35.68], properties: { nam_ja: '東京都' } }],
  'japan',
);

const mapsHarness = createGoogleMapsMockHarness();
let mockIdleListener: ((...args: unknown[]) => void) | null = null;

// Mock @googlemaps/js-api-loader so MunicipalityMap receives mocked Google Maps API
vi.mock('@googlemaps/js-api-loader', () => ({
  setOptions: vi.fn(),
  importLibrary: vi.fn(async () => createGoogleMapsLibraryStub(mapsHarness)),
}));

describe('Map Autofocus Component Integration (T004 - Mounted Component Testing)', () => {
  let mounted: MountedTestRoot;

  beforeEach(() => {
    mounted = mountTestRoot();
    mockIdleListener = null;

    installGoogleMapsGlobal(mapsHarness, {
      defaultZoom: 14, // Simulates zoom overshoot (> 12)
      boundsEmpty: false,
      onAddListenerOnce: (callback) => {
        mockIdleListener = callback;
      },
    });

    mapsHarness.dataLayer.forEach.mockImplementation((cb: (f: unknown) => void) => {
      const featureObj = {
        getProperty: (key: string) => (key === 'code' ? '13101' : '千代田区'),
        getGeometry: () => ({
          forEachLatLng: (fn: (ll: { lat: number; lng: number }) => void) => {
            fn({ lat: 35.68, lng: 139.75 });
          },
        }),
      };
      cb(featureObj);
    });

    // Global fetch mock returning TopoJSON based on requested URL
    (global as unknown as Record<string, unknown>).fetch = vi.fn().mockImplementation((url: string) => {
      const data = url.includes('japan.topojson') ? mockJapanTopology : mockTopology;
      return Promise.resolve({
        ok: true,
        json: async () => data,
      });
    });
  });

  afterEach(() => {
    mounted.cleanup();
    vi.restoreAllMocks();
  });

  describe('Mode D (MunicipalityMap) Real Component Mount & Effect Integration', () => {
    it('executes autofocus effect inside mounted MunicipalityMap on incorrect answer (FR-01.4)', async () => {
      await mounted.renderAndSettle(
        React.createElement(MunicipalityMap, {
          prefecture: '東京都',
          onMunicipalityClick: vi.fn(),
          highlightCodes: ['13101'],
          wrongCodes: ['13102'],
          isIncorrect: true,
          qIdx: 0,
        }),
      );

      // Assert mounted component effect triggered fitBounds
      expect(mapsHarness.map.fitBounds).toHaveBeenCalled();

      // Trigger idle event callback registered by production effect
      expect(google.maps.event.addListenerOnce).toHaveBeenCalledWith(
        mapsHarness.map,
        'idle',
        expect.any(Function),
      );
      expect(mockIdleListener).not.toBeNull();
      if (mockIdleListener) {
        mockIdleListener();
      }

      // Assert production effect clamped zoom to 12
      expect(mapsHarness.map.setZoom).toHaveBeenCalledWith(12);
    });

    it('does NOT trigger extra fitBounds when mounted component receives correct answer (FR-03.1 Scoped Negative Test)', async () => {
      // Step 1: Initial mount (idle question, qIdx = 0)
      await mounted.renderAndSettle(
        React.createElement(MunicipalityMap, {
          prefecture: '東京都',
          onMunicipalityClick: vi.fn(),
          isIncorrect: false,
          qIdx: 0,
        }),
      );

      expect(mapsHarness.map.fitBounds).toHaveBeenCalled();
      mapsHarness.map.fitBounds.mockClear();

      // Step 2: Rerender with correct answer (isIncorrect = false) on same qIdx = 0
      await mounted.render(
        React.createElement(MunicipalityMap, {
          prefecture: '東京都',
          onMunicipalityClick: vi.fn(),
          highlightCodes: ['13101'],
          isIncorrect: false,
          qIdx: 0,
        }),
      );

      // Assert mounted component effect did NOT fire additional fitBounds
      expect(mapsHarness.map.fitBounds).not.toHaveBeenCalled();
    });

    it('resets camera framing when mounted component receives updated qIdx (FR-03.2)', async () => {
      // Mount initial question
      await mounted.renderAndSettle(
        React.createElement(MunicipalityMap, {
          prefecture: '東京都',
          onMunicipalityClick: vi.fn(),
          isIncorrect: false,
          qIdx: 0,
        }),
      );

      mapsHarness.map.fitBounds.mockClear();

      // Rerender with new question index (qIdx = 1)
      await mounted.renderAndSettle(
        React.createElement(MunicipalityMap, {
          prefecture: '東京都',
          onMunicipalityClick: vi.fn(),
          isIncorrect: false,
          qIdx: 1,
        }),
      );

      // Assert reset effect inside component was executed for updated qIdx
      expect(mapsHarness.map.fitBounds).toHaveBeenCalledTimes(1);
    });
  });

  describe('Mode A (JapanMap) Real Component Mount Integration', () => {
    it('applies autofocus transform on incorrect answer and resets on qIdx change (FR-01.1 & FR-03.2)', async () => {
      // Step 1: Render JapanMap on incorrect feedback
      await mounted.renderAndSettle(
        React.createElement(JapanMap, {
          onPrefectureClick: vi.fn(),
          highlightCorrect: '東京都',
          isIncorrect: true,
          qIdx: 0,
        }),
      );

      // Query the inner map transform container div
      const transformContainer = mounted.container.querySelector<HTMLDivElement>('div[style*="transform"]');
      expect(transformContainer).not.toBeNull();

      if (transformContainer) {
        // Assert autofocus effect applied a non-default zoom transform (scale > 1) and 500ms transition duration (FR-02.3)
        expect(transformContainer.style.transform).not.toBe('translate(0px, 0px) scale(1)');
        expect(transformContainer.style.transform).toMatch(/scale\((?!1\b)[0-9.]+\)/);
        expect(transformContainer.style.transition).toMatch(/0\.5s/);
      }

      // Step 2: Advance question (qIdx = 1, isIncorrect = false)
      await mounted.renderAndSettle(
        React.createElement(JapanMap, {
          onPrefectureClick: vi.fn(),
          isIncorrect: false,
          qIdx: 1,
        }),
      );

      // Assert reset effect inside component restored scale: 1, translate: 0,0
      if (transformContainer) {
        expect(transformContainer.style.transform).toBe('translate(0px, 0px) scale(1)');
      }
    });
  });
});

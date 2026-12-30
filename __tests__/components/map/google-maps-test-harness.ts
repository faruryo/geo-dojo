import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import type { Topology } from 'topojson-specification';

export interface SquareFeatureSpec {
  origin: [number, number];
  properties: Record<string, string>;
}

export function createSquareTopology(
  features: SquareFeatureSpec[],
  objectName = 'N03-20240101',
): Topology {
  const delta = 0.02;
  return {
    type: 'Topology',
    objects: {
      [objectName]: {
        type: 'GeometryCollection',
        geometries: features.map((feat, idx) => ({
          type: 'Polygon' as const,
          arcs: [[idx]],
          properties: feat.properties,
        })),
      },
    },
    arcs: features.map((feat) => [
      feat.origin,
      [delta, 0],
      [0, delta],
      [-delta, 0],
      [0, -delta],
    ]),
    transform: { scale: [1, 1], translate: [0, 0] },
  };
}

export interface GoogleMapsMockHarness {
  map: {
    fitBounds: ReturnType<typeof vi.fn<(bounds: unknown, padding?: unknown) => void>>;
    getZoom: ReturnType<typeof vi.fn<() => number>>;
    setZoom: ReturnType<typeof vi.fn<(zoom: number) => void>>;
  };
  dataLayer: {
    addListener: ReturnType<typeof vi.fn>;
    forEach: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    addGeoJson: ReturnType<typeof vi.fn>;
    setStyle: ReturnType<typeof vi.fn>;
    setMap: ReturnType<typeof vi.fn>;
  };
}

export function createGoogleMapsMockHarness(): GoogleMapsMockHarness {
  return {
    map: {
      fitBounds: vi.fn(),
      getZoom: vi.fn(),
      setZoom: vi.fn(),
    },
    dataLayer: {
      addListener: vi.fn(),
      forEach: vi.fn(),
      remove: vi.fn(),
      addGeoJson: vi.fn(),
      setStyle: vi.fn(),
      setMap: vi.fn(),
    },
  };
}

export function createGoogleMapsLibraryStub(harness: GoogleMapsMockHarness) {
  return {
    Map: function MockMap() {
      return harness.map;
    },
    Data: function MockData() {
      return harness.dataLayer;
    },
  };
}

export interface InstallGoogleMapsOptions {
  defaultZoom?: number;
  boundsEmpty?: boolean;
  onAddListenerOnce?: (callback: (...args: unknown[]) => void) => void;
}

export function installGoogleMapsGlobal(
  harness: GoogleMapsMockHarness,
  options: InstallGoogleMapsOptions = {},
): void {
  const { defaultZoom = 10, boundsEmpty = true, onAddListenerOnce } = options;

  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'mock-key';

  harness.map.fitBounds.mockReset();
  harness.map.getZoom.mockReset().mockReturnValue(defaultZoom);
  harness.map.setZoom.mockReset();
  for (const fn of Object.values(harness.dataLayer)) {
    fn.mockReset();
  }

  class MockLatLngBounds {
    extend = vi.fn();
    isEmpty = vi.fn().mockReturnValue(boundsEmpty);
  }

  Object.assign(globalThis, {
    google: {
      maps: {
        Map: vi.fn(() => harness.map),
        Data: vi.fn(() => harness.dataLayer),
        LatLngBounds: MockLatLngBounds,
        // 実 API と同じく ControlPosition を生やす。欠けていると地図初期化が
        // 例外で落ち、autofocus の効果検証まで到達しない。
        ControlPosition: { RIGHT_CENTER: 7 },
        event: {
          addListenerOnce: vi.fn(
            (_map: unknown, _event: string, callback: (...args: unknown[]) => void) => {
              onAddListenerOnce?.(callback);
            },
          ),
        },
      },
    },
  });
}

export interface MountedTestRoot {
  container: HTMLDivElement;
  render: (element: React.ReactElement) => Promise<void>;
  renderAndSettle: (element: React.ReactElement, settleMs?: number) => Promise<void>;
  remount: () => void;
  cleanup: () => void;
}

export function mountTestRoot(): MountedTestRoot {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root = createRoot(container);

  const render = async (element: React.ReactElement) => {
    await act(async () => {
      root.render(element);
    });
  };

  const renderAndSettle = async (element: React.ReactElement, settleMs = 50) => {
    await render(element);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, settleMs));
    });
  };

  const remount = () => {
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
  };

  const cleanup = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };

  return { container, render, renderAndSettle, remount, cleanup };
}

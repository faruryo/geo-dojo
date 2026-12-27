import { importLibrary, setOptions } from '@googlemaps/js-api-loader';
import type { Topology } from 'topojson-specification';
import { clearMunicipalityTopologyCache } from '@/lib/map/municipality-topology';

export const JAPAN_TOPOJSON_URL = '/japan.topojson';

export type MapLoadErrorReason = 'transient' | 'fatal';

export class MapLoadError extends Error {
  readonly reason: MapLoadErrorReason;

  constructor(reason: MapLoadErrorReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MapLoadError';
    this.reason = reason;
  }
}

export function classifyMapLoadError(error: unknown): MapLoadErrorReason {
  if (error instanceof MapLoadError) {
    return error.reason;
  }
  return 'transient';
}

let japanTopologyPromise: Promise<Topology> | null = null;
let googleMapsLibraryPromise: Promise<google.maps.MapsLibrary> | null = null;

async function fetchTopology(url: string, errorMessage: string): Promise<Topology> {
  const response = await fetch(url);
  if (response.ok === false) {
    throw new MapLoadError('transient', `${errorMessage} (${response.status})`);
  }
  const data: unknown = await response.json();
  return data as Topology;
}

export function loadJapanTopology(): Promise<Topology> {
  if (japanTopologyPromise) return japanTopologyPromise;
  const promise = fetchTopology(JAPAN_TOPOJSON_URL, 'Failed to load Japan map data').catch(
    (error: unknown) => {
      if (japanTopologyPromise === promise) {
        japanTopologyPromise = null;
      }
      throw error;
    },
  );
  japanTopologyPromise = promise;
  return promise;
}

export function loadGoogleMapsLibrary(): Promise<google.maps.MapsLibrary> {
  if (googleMapsLibraryPromise) return googleMapsLibraryPromise;
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim();
  if (!apiKey) {
    return Promise.reject(
      new MapLoadError('fatal', 'NEXT_PUBLIC_GOOGLE_MAPS_API_KEY is not set'),
    );
  }
  setOptions({ key: apiKey, v: 'weekly' });
  const promise = importLibrary('maps').catch((error: unknown) => {
    if (googleMapsLibraryPromise === promise) {
      googleMapsLibraryPromise = null;
    }
    throw error;
  });
  googleMapsLibraryPromise = promise;
  return promise;
}

export function resetMapLoadersForTest(): void {
  japanTopologyPromise = null;
  googleMapsLibraryPromise = null;
  clearMunicipalityTopologyCache();
}

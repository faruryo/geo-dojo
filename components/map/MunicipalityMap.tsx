'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { setOptions, importLibrary } from '@googlemaps/js-api-loader';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import { mergeMunicipalityFeaturesByCode } from '@/lib/map/merge-municipality-features';
import { isUnassignedMunicipality } from '@/lib/map/municipality-filter';
import { prefectureCenter } from '@/lib/quiz/prefecture-center';

function isRenderablePrefectureFeature(f: GeoJSON.Feature, prefecture: string): boolean {
  const props = f.properties as Record<string, string> | null;
  if (props?.pref_ja !== prefecture) return false;
  return !isUnassignedMunicipality(props.code, props.nam_ja);
}

const GEO_URL = '/japan-municipalities.topojson';

interface MunicipalityMapProps {
  prefecture: string;
  onMunicipalityClick: (code: string, name: string) => void;
  highlightCodes?: string[];
  wrongCodes?: string[];
  isIncorrect?: boolean;
  qIdx?: number;
  onLoadError?: () => void;
}

let mapsLibraryPromise: Promise<google.maps.MapsLibrary> | null = null;
let topologyPromise: Promise<Topology> | null = null;

function getMapsLibrary(): Promise<google.maps.MapsLibrary> {
  if (mapsLibraryPromise) return mapsLibraryPromise;
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return Promise.reject(new Error('NEXT_PUBLIC_GOOGLE_MAPS_API_KEY is not set'));
  }
  setOptions({ key: apiKey, v: 'weekly' });
  mapsLibraryPromise = importLibrary('maps');
  return mapsLibraryPromise;
}

function getTopology(): Promise<Topology> {
  if (topologyPromise) return topologyPromise;
  topologyPromise = fetch(GEO_URL).then((r) => {
    if (!r.ok) throw new Error('Failed to load municipality map data');
    return r.json();
  });
  return topologyPromise;
}

export function MunicipalityMap({
  prefecture,
  onMunicipalityClick,
  highlightCodes = [],
  wrongCodes = [],
  isIncorrect = false,
  qIdx,
  onLoadError,
}: MunicipalityMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const dataLayerRef = useRef<google.maps.Data | null>(null);
  const clickListenerRef = useRef<google.maps.MapsEventListener | null>(null);
  const clickHandlerRef = useRef(onMunicipalityClick);
  const [ready, setReady] = useState(false);

  // Keep latest click handler in a ref so the map listener (registered once)
  // always calls the current closure without re-binding on every render.
  useEffect(() => {
    clickHandlerRef.current = onMunicipalityClick;
  }, [onMunicipalityClick]);

  // ── Initialize map + load + render features for prefecture ──
  useEffect(() => {
    let cancelled = false;
    const center = prefectureCenter[prefecture] ?? { center: [136, 36] as [number, number], scale: 2000 };

    // Google calls this global on auth failure (invalid key, referrer block,
    // Maps JS API not enabled). Wire it to onLoadError so the page falls back
    // to mode C instead of showing the in-canvas "エラーが発生しました" overlay.
    (window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
      if (!cancelled) onLoadError?.();
    };

    void (async () => {
      try {
        const [maps, topology] = await Promise.all([getMapsLibrary(), getTopology()]);
        if (cancelled || !containerRef.current) return;

        // Initialize map once
        if (!mapRef.current) {
          mapRef.current = new maps.Map(containerRef.current, {
            center: { lat: center.center[1], lng: center.center[0] },
            zoom: 9,
            mapTypeId: 'roadmap',
            disableDefaultUI: false,
            zoomControl: true,
            // 上端・下端の HUD と指が重ならないよう、既定の右下から側面中央へ寄せる。
            zoomControlOptions: { position: google.maps.ControlPosition.RIGHT_CENTER },
            streetViewControl: false,
            mapTypeControl: false,
            fullscreenControl: false,
            gestureHandling: 'greedy',
            clickableIcons: false,
          });

          dataLayerRef.current = new maps.Data({ map: mapRef.current });
          clickListenerRef.current = dataLayerRef.current.addListener(
            'click',
            (e: google.maps.Data.MouseEvent) => {
              const code = e.feature.getProperty('code') as string | undefined;
              const name = e.feature.getProperty('nam_ja') as string | undefined;
              if (code && name) clickHandlerRef.current(code, name);
            },
          );
        }

        // Replace features for the current prefecture
        const data = dataLayerRef.current!;
        data.forEach((f) => data.remove(f));

        const objKey = Object.keys(topology.objects)[0];
        const fc = feature(topology, topology.objects[objKey] as GeometryCollection) as GeoJSON.FeatureCollection;
        const prefFeatures = fc.features.filter((f) => isRenderablePrefectureFeature(f, prefecture));

        const mergedFeatures = mergeMunicipalityFeaturesByCode(prefFeatures);
        data.addGeoJson({ type: 'FeatureCollection', features: mergedFeatures }, { idPropertyName: 'code' });

        // Fit map to features so different-sized prefectures all frame nicely.
        // LatLngBounds lives in the 'core' library; google.maps namespace is
        // populated once any library is loaded, so accessing it globally is safe here.
        const bounds = new google.maps.LatLngBounds();
        data.forEach((f) => {
          f.getGeometry()?.forEachLatLng((ll) => bounds.extend(ll));
        });
        if (!bounds.isEmpty()) {
          mapRef.current.fitBounds(bounds, { top: 24, right: 24, bottom: 24, left: 24 });
        }

        setReady(true);
      } catch (err) {
        console.error('MunicipalityMap load error:', err);
        if (!cancelled) onLoadError?.();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [prefecture, onLoadError]);

  // ── Apply dynamic styling whenever highlight/wrong sets change ──
  const applyStyle = useCallback(() => {
    const data = dataLayerRef.current;
    if (!data) return;
    const highlightSet = new Set(highlightCodes);
    const wrongSet = new Set(wrongCodes);
    data.setStyle((f) => {
      const code = f.getProperty('code') as string | undefined;
      const isCorrect = code ? highlightSet.has(code) : false;
      const isWrong = code ? wrongSet.has(code) : false;
      const isCorrectSuccess = isCorrect && !isIncorrect;
      const fillColor = isCorrect ? '#22c55e' : isWrong ? '#ef4444' : '#3b82f6';
      let fillOpacity = 0.15;
      if (isCorrectSuccess) {
        fillOpacity = 0.7;
      } else if (isCorrect || isWrong) {
        fillOpacity = 0.55;
      }
      return {
        fillColor,
        fillOpacity,
        strokeColor: isCorrect ? '#16a34a' : isWrong ? '#dc2626' : '#1d4ed8',
        strokeWeight: isCorrectSuccess ? 2.2 : 1.2,
        clickable: true,
        cursor: 'pointer',
      };
    });
  }, [highlightCodes, wrongCodes, isIncorrect]);

  useEffect(() => {
    if (ready) applyStyle();
  }, [ready, applyStyle]);

  // ── Autofocus to correct + wrong bounds on incorrect feedback (B006) ──
  useEffect(() => {
    if (!ready || !mapRef.current || !dataLayerRef.current) return;
    if (isIncorrect && (highlightCodes.length > 0 || wrongCodes.length > 0)) {
      const map = mapRef.current;
      const data = dataLayerRef.current;
      const targetSet = new Set([...highlightCodes, ...wrongCodes]);
      const bounds = new google.maps.LatLngBounds();
      data.forEach((f) => {
        const code = f.getProperty('code') as string | undefined;
        if (code && targetSet.has(code)) {
          f.getGeometry()?.forEachLatLng((ll) => bounds.extend(ll));
        }
      });
      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, { top: 40, right: 40, bottom: 40, left: 40 });
        // Clamp maxZoom to 12 asynchronously after fitBounds settles (FR-01.4)
        google.maps.event.addListenerOnce(map, 'idle', () => {
          const currentZoom = map.getZoom();
          if (currentZoom !== undefined && currentZoom > 12) {
            map.setZoom(12);
          }
        });
      }
    }
  }, [ready, isIncorrect, highlightCodes, wrongCodes]);

  const prevQIdxRef = useRef<number | undefined>(qIdx);

  // ── Reset map framing when qIdx changes to a new question (FR-03.2) ──
  useEffect(() => {
    if (!ready || !mapRef.current || !dataLayerRef.current) return;
    if (prevQIdxRef.current !== undefined && prevQIdxRef.current !== qIdx && !isIncorrect) {
      const data = dataLayerRef.current;
      const bounds = new google.maps.LatLngBounds();
      data.forEach((f) => {
        f.getGeometry()?.forEachLatLng((ll) => bounds.extend(ll));
      });
      if (!bounds.isEmpty()) {
        mapRef.current.fitBounds(bounds, { top: 24, right: 24, bottom: 24, left: 24 });
      }
    }
    prevQIdxRef.current = qIdx;
  }, [ready, qIdx, prefecture, isIncorrect]);

  // ── Cleanup on unmount ──
  useEffect(() => {
    return () => {
      if (clickListenerRef.current) {
        clickListenerRef.current.remove();
        clickListenerRef.current = null;
      }
      if (dataLayerRef.current) {
        dataLayerRef.current.setMap(null);
        dataLayerRef.current = null;
      }
      mapRef.current = null;
    };
  }, []);

  // Prevent page scroll / browser zoom when interacting with the map.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    function onWheel(e: WheelEvent) { e.stopPropagation(); }
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return <div ref={containerRef} className="w-full h-full overflow-hidden touch-none" />;
}

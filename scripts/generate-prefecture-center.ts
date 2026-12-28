import * as fs from 'fs';
import * as path from 'path';
import { geoBounds, geoCentroid } from 'd3-geo';
import { readSplitMunicipalityFeatures } from './lib/municipality-topojson';

const byPrefecture: Record<string, GeoJSON.Feature[]> = {};
for (const f of readSplitMunicipalityFeatures()) {
  const pref = typeof f.properties?.pref_ja === 'string' ? f.properties.pref_ja : undefined;
  if (!pref) continue;
  (byPrefecture[pref] ||= []).push(f);
}

const result: Record<string, { center: [number, number]; scale: number }> = {};
for (const [pref, feats] of Object.entries(byPrefecture)) {
  const fc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: feats };
  const [[w, s], [e, n]] = geoBounds(fc);
  const center = geoCentroid(fc);
  const span = Math.max(e - w, (n - s) * 1.4);
  const scale = Math.round(8000 / span);
  result[pref] = { center, scale };
}

const outPath = path.join(process.cwd(), 'lib', 'quiz', 'prefecture-center.ts');
fs.writeFileSync(
  outPath,
  `export const prefectureCenter: Record<string, { center: [number, number]; scale: number }> = ${JSON.stringify(result, null, 2)} as const;\n`,
);
console.log(`Generated ${Object.keys(result).length} prefecture centers → ${outPath}`);

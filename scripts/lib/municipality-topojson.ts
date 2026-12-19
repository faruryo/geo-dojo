import * as fs from 'fs';
import * as path from 'path';
import { feature } from 'topojson-client';
import type { Topology } from 'topojson-specification';

export function readSplitMunicipalityFeatures(
  topoDir = path.join(process.cwd(), 'public', 'maps', 'municipalities'),
): GeoJSON.Feature[] {
  const topoFiles = fs
    .readdirSync(topoDir)
    .filter((name) => name.endsWith('.topojson'))
    .sort((a, b) => a.localeCompare(b));

  const features: GeoJSON.Feature[] = [];
  for (const fileName of topoFiles) {
    const topoPath = path.join(topoDir, fileName);
    const topology = JSON.parse(fs.readFileSync(topoPath, 'utf-8')) as Topology;
    const geomCollection = Object.values(topology.objects)[0];
    if (!geomCollection) continue;

    const geojson = feature(
      topology,
      geomCollection as Parameters<typeof feature>[1],
    ) as GeoJSON.FeatureCollection;
    features.push(...geojson.features);
  }
  return features;
}

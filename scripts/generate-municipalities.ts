import * as fs from 'fs';
import * as path from 'path';
import { feature } from 'topojson-client';
import type { Topology } from 'topojson-specification';
import { PREFECTURE_TO_REGION } from '../lib/quiz/municipality-data';

const topoDir = path.join(process.cwd(), 'public', 'maps', 'municipalities');
const topoFiles = fs
  .readdirSync(topoDir)
  .filter((name) => name.endsWith('.topojson'))
  .sort((a, b) => a.localeCompare(b));

const seen = new Set<string>();
const municipalities: Array<{ code: string; name: string; prefecture: string; region: string }> = [];

// Note: The split TopoJSON files exclude null-only geometries, so the two
// `所属未定地` entries (`30000` in 和歌山県, `40000` in 福岡県) that have no
// polygon geometry cannot be rendered on Mode D maps and are omitted here.
for (const fileName of topoFiles) {
  const topoPath = path.join(topoDir, fileName);
  const topology = JSON.parse(fs.readFileSync(topoPath, 'utf-8')) as Topology;
  const geomCollection = Object.values(topology.objects)[0];
  if (!geomCollection) continue;

  const geojson = feature(
    topology,
    geomCollection as Parameters<typeof feature>[1],
  ) as GeoJSON.FeatureCollection;

  for (const f of geojson.features) {
    const props = f.properties;
    const code = typeof props?.code === 'string' ? props.code : undefined;
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const name = typeof props?.nam_ja === 'string' ? props.nam_ja : '';
    const prefecture = typeof props?.pref_ja === 'string' ? props.pref_ja : '';
    const region = PREFECTURE_TO_REGION[prefecture] ?? '不明';
    municipalities.push({ code, name, prefecture, region });
  }
}

municipalities.sort((a, b) => a.code.localeCompare(b.code));

const outPath = path.join(process.cwd(), 'public', 'municipalities.json');
fs.writeFileSync(outPath, JSON.stringify(municipalities));
const sizeKB = (fs.statSync(outPath).size / 1024).toFixed(1);
console.log(`Generated ${municipalities.length} municipalities → ${outPath} (${sizeKB} KB)`);

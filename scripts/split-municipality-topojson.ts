import * as fs from 'fs';
import * as path from 'path';
import type {
  Arc,
  GeometryCollection,
  MultiPolygon,
  NullObject,
  Polygon,
  Topology,
  Transform,
} from 'topojson-specification';
import { getPrefectureCode } from '../lib/quiz/municipality-data';

interface MunicipalityProperties {
  code?: string;
  pref_ja?: string;
  nam_ja?: string;
}

type MunicipalityGeometry =
  | Polygon<MunicipalityProperties>
  | MultiPolygon<MunicipalityProperties>
  | NullObject;

function remapRing(
  ring: number[],
  sourceArcs: Arc[],
  arcIndexMap: Map<number, number>,
  nextArcs: Arc[],
): number[] {
  return ring.map((arcIdx) => {
    const reversed = arcIdx < 0;
    const origIdx = reversed ? ~arcIdx : arcIdx;
    let mappedIdx = arcIndexMap.get(origIdx);
    if (mappedIdx === undefined) {
      const arc = sourceArcs.at(origIdx);
      if (!arc) {
        throw new Error(`Arc index out of bounds: ${origIdx}`);
      }
      mappedIdx = nextArcs.length;
      arcIndexMap.set(origIdx, mappedIdx);
      nextArcs.push(arc);
    }
    return reversed ? ~mappedIdx : mappedIdx;
  });
}

function buildPrefectureTopology(
  objKey: string,
  geometries: Array<Polygon<MunicipalityProperties> | MultiPolygon<MunicipalityProperties>>,
  sourceArcs: Arc[],
  transform?: Transform,
): Topology {
  const arcIndexMap = new Map<number, number>();
  const nextArcs: Arc[] = [];

  const remappedGeometries = geometries.map((geom) => {
    if (geom.type === 'Polygon') {
      return {
        type: 'Polygon' as const,
        arcs: geom.arcs.map((ring) => remapRing(ring, sourceArcs, arcIndexMap, nextArcs)),
        properties: geom.properties,
      };
    }
    return {
      type: 'MultiPolygon' as const,
      arcs: geom.arcs.map((polygon) =>
        polygon.map((ring) => remapRing(ring, sourceArcs, arcIndexMap, nextArcs)),
      ),
      properties: geom.properties,
    };
  });

  const topology: Topology = {
    type: 'Topology',
    arcs: nextArcs,
    objects: {
      [objKey]: {
        type: 'GeometryCollection',
        geometries: remappedGeometries,
      },
    },
  };

  if (transform) {
    topology.transform = transform;
  }

  return topology;
}

/**
 * Splits the nationwide municipality TopoJSON into 47 per-prefecture files
 * (`public/maps/municipalities/01.topojson` .. `47.topojson`), stripping null
 * geometries and pruning unreferenced arcs.
 *
 * Note: Two null-only `所属未定地` entries (`30000` in 和歌山県, `40000` in 福岡県)
 * have no polygon geometry in the source TopoJSON and cannot be rendered on Mode D maps.
 */
function main(): void {
  const inputPath = process.argv[2]
    ? path.resolve(process.cwd(), process.argv[2])
    : path.join(process.cwd(), 'public', 'japan-municipalities.topojson');
  const outDir = path.join(process.cwd(), 'public', 'maps', 'municipalities');

  const raw = fs.readFileSync(inputPath, 'utf-8');
  const topology = JSON.parse(raw) as Topology;
  const objKey = Object.keys(topology.objects)[0];
  if (!objKey) {
    throw new Error('Input TopoJSON has no objects');
  }

  const collection = Object.values(topology.objects)[0] as GeometryCollection<MunicipalityProperties>;
  const byPrefCode = new Map<
    string,
    Array<Polygon<MunicipalityProperties> | MultiPolygon<MunicipalityProperties>>
  >();

  let nullCount = 0;
  let keptCount = 0;

  for (const geom of collection.geometries as MunicipalityGeometry[]) {
    if (geom.type === null) {
      nullCount += 1;
      continue;
    }
    const prefName = geom.properties?.pref_ja;
    const prefCode = prefName ? getPrefectureCode(prefName) : undefined;
    if (!prefCode) {
      throw new Error(`Unknown prefecture in geometry: ${JSON.stringify(geom.properties)}`);
    }
    const list = byPrefCode.get(prefCode) ?? [];
    list.push(geom);
    byPrefCode.set(prefCode, list);
    keptCount += 1;
  }

  fs.mkdirSync(outDir, { recursive: true });

  const sortedCodes = [...byPrefCode.keys()].sort((a, b) => a.localeCompare(b));
  for (const prefCode of sortedCodes) {
    const geoms = byPrefCode.get(prefCode) ?? [];
    const prefTopo = buildPrefectureTopology(objKey, geoms, topology.arcs, topology.transform);
    const outPath = path.join(outDir, `${prefCode}.topojson`);
    fs.writeFileSync(outPath, JSON.stringify(prefTopo));
  }

  console.log(
    `Split ${keptCount} geometries (stripped ${nullCount} null geometries) into ${sortedCodes.length} files → ${outDir}`,
  );
}

main();

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import mapshaper from 'mapshaper';

const TARGET_DIR = 'public/maps/municipalities';
const EXPECTED_OBJECT_KEY = 'N03-20240101';

async function compactSingleFile(targetFile) {
  const command = [
    '-i',
    targetFile,
    "-filter 'this.area > 0'",
    '-simplify visvalingam 30% keep-shapes',
    '-o',
    targetFile,
    'format=topojson',
    'quantization=1e5',
    'force',
  ].join(' ');

  await mapshaper.runCommands(command);

  const topology = JSON.parse(fs.readFileSync(targetFile, 'utf-8'));
  const objectEntries = Object.entries(topology.objects);
  if (objectEntries.length !== 1 || objectEntries[0][0] !== EXPECTED_OBJECT_KEY) {
    throw new Error(
      `Unexpected TopoJSON objects keys in ${targetFile}: ${objectEntries.map(([k]) => k).join(', ')}`,
    );
  }

  const collection = objectEntries[0][1];
  const beforeCount = collection.geometries.length;
  collection.geometries = collection.geometries.filter((g) => g.type !== null);
  const removedNulls = beforeCount - collection.geometries.length;

  const output = JSON.stringify(topology);
  fs.writeFileSync(targetFile, output);

  const rawBuf = Buffer.from(output, 'utf-8');
  const gzipBuf = zlib.gzipSync(rawBuf, { level: 6 });
  const codes = collection.geometries.map((g) => g.properties?.code).filter(Boolean);

  return {
    rawBytes: rawBuf.length,
    gzipBytes: gzipBuf.length,
    polygons: collection.geometries.length,
    removedNulls,
    codes,
  };
}

async function compactMunicipalityTopoJson() {
  const files = fs
    .readdirSync(TARGET_DIR)
    .filter((name) => name.endsWith('.topojson'))
    .sort((a, b) => a.localeCompare(b));

  let totalRaw = 0;
  let totalGzip = 0;
  let totalPolygons = 0;
  let totalRemovedNulls = 0;
  const uniqueCodes = new Set();

  for (const fileName of files) {
    const result = await compactSingleFile(path.join(TARGET_DIR, fileName));
    totalRaw += result.rawBytes;
    totalGzip += result.gzipBytes;
    totalPolygons += result.polygons;
    totalRemovedNulls += result.removedNulls;
    for (const code of result.codes) {
      uniqueCodes.add(code);
    }
  }

  console.log(
    `Compacted ${files.length} files in ${TARGET_DIR}: ${totalRaw.toLocaleString()} bytes raw, ` +
      `${totalGzip.toLocaleString()} bytes gzip-6, ` +
      `${totalPolygons} polygons (${totalRemovedNulls} post-quantization null geometries removed), ` +
      `${uniqueCodes.size} unique municipality codes`,
  );
}

await compactMunicipalityTopoJson();

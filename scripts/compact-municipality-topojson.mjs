import * as fs from 'node:fs';
import * as zlib from 'node:zlib';
import mapshaper from 'mapshaper';

const TARGET_FILE = 'public/japan-municipalities.topojson';
const EXPECTED_OBJECT_KEY = 'N03-20240101';

async function compactMunicipalityTopoJson() {
  const command = [
    '-i',
    TARGET_FILE,
    "-filter 'this.area > 0'",
    '-simplify visvalingam 30% keep-shapes',
    '-o',
    TARGET_FILE,
    'format=topojson',
    'quantization=1e5',
    'force',
  ].join(' ');

  await mapshaper.runCommands(command);

  const topology = JSON.parse(fs.readFileSync(TARGET_FILE, 'utf-8'));
  const objectEntries = Object.entries(topology.objects);
  if (objectEntries.length !== 1 || objectEntries[0][0] !== EXPECTED_OBJECT_KEY) {
    throw new Error(
      `Unexpected TopoJSON objects keys: ${objectEntries.map(([k]) => k).join(', ')}`,
    );
  }

  const collection = objectEntries[0][1];
  const beforeCount = collection.geometries.length;
  collection.geometries = collection.geometries.filter((g) => g.type !== null);
  const removedNulls = beforeCount - collection.geometries.length;

  const output = JSON.stringify(topology);
  fs.writeFileSync(TARGET_FILE, output);

  const rawBuf = Buffer.from(output, 'utf-8');
  const gzipBuf = zlib.gzipSync(rawBuf, { level: 6 });
  const uniqueCodes = new Set(
    collection.geometries.map((g) => g.properties?.code).filter(Boolean),
  );

  console.log(
    `Compacted ${TARGET_FILE}: ${rawBuf.length.toLocaleString()} bytes raw, ` +
      `${gzipBuf.length.toLocaleString()} bytes gzip-6, ` +
      `${collection.geometries.length} polygons (${removedNulls} post-quantization null geometries removed), ` +
      `${uniqueCodes.size} unique municipality codes`,
  );
}

await compactMunicipalityTopoJson();

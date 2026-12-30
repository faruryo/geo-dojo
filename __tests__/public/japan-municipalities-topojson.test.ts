import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

const TOPOJSON_DIR = path.resolve(
  __dirname,
  '..',
  '..',
  'public',
  'maps',
  'municipalities',
);

interface TopoGeometry {
  type: string | null;
  properties?: {
    code?: string;
    pref_ja?: string;
    nam_ja?: string;
  };
}

interface MunicipalityTopology {
  type: string;
  objects: Record<string, { type: string; geometries: TopoGeometry[] }>;
}

describe('public/maps/municipalities/*.topojson compaction and split invariants', () => {
  const files = fs
    .readdirSync(TOPOJSON_DIR)
    .filter((name) => name.endsWith('.topojson'))
    .sort((a, b) => a.localeCompare(b));

  const entries = files.map((fileName) => {
    const rawBuf = fs.readFileSync(path.join(TOPOJSON_DIR, fileName));
    const topology = JSON.parse(rawBuf.toString('utf-8')) as MunicipalityTopology;
    const objectEntries = Object.entries(topology.objects);
    const geometries = objectEntries[0]?.[1]?.geometries ?? [];
    return { fileName, rawBuf, objectEntries, geometries };
  });

  it('provides all 47 per-prefecture files (01.topojson .. 47.topojson) within compacted size budgets', () => {
    const expectedFiles = Array.from(
      { length: 47 },
      (_, idx) => `${String(idx + 1).padStart(2, '0')}.topojson`,
    );
    expect(files).toEqual(expectedFiles);

    let totalRaw = 0;
    let maxRaw = 0;
    let maxGzip = 0;
    for (const { rawBuf } of entries) {
      const gzipBuf = zlib.gzipSync(rawBuf, { level: 6 });
      totalRaw += rawBuf.length;
      if (rawBuf.length > maxRaw) maxRaw = rawBuf.length;
      if (gzipBuf.length > maxGzip) maxGzip = gzipBuf.length;
    }

    expect(totalRaw).toBeLessThan(2_500_000);
    expect(maxRaw).toBeLessThan(350_000);
    expect(maxGzip).toBeLessThan(100_000);
  });

  it('preserves the single N03-20240101 object key and contains zero null geometries in every file', () => {
    for (const { objectEntries, geometries } of entries) {
      expect(objectEntries.map(([key]) => key)).toEqual(['N03-20240101']);
      const nullGeometries = geometries.filter((g) => g.type === null);
      expect(nullGeometries).toHaveLength(0);
    }
  });

  it('retains all 1,903 mapped municipality codes across 47 prefectures with required properties', () => {
    const codes = new Set<string>();
    const prefectures = new Set<string>();
    for (const { geometries } of entries) {
      for (const geom of geometries) {
        const code = geom.properties?.code;
        const pref = geom.properties?.pref_ja;
        const name = geom.properties?.nam_ja;
        expect(typeof code).toBe('string');
        expect(typeof pref).toBe('string');
        expect(typeof name).toBe('string');
        if (code) codes.add(code);
        if (pref) prefectures.add(pref);
      }
    }
    expect(codes.size).toBe(1903);
    expect(prefectures.size).toBe(47);
  });
});

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

const TOPOJSON_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  'public',
  'japan-municipalities.topojson',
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

describe('public/japan-municipalities.topojson compaction invariants', () => {
  const rawBuf = fs.readFileSync(TOPOJSON_PATH);
  const topology = JSON.parse(rawBuf.toString('utf-8')) as MunicipalityTopology;
  const objectEntries = Object.entries(topology.objects);
  const geometries = objectEntries[0]?.[1]?.geometries ?? [];

  it('stays within compacted raw (< 2.5 MB) and gzip-6 (< 600 KB) size budgets', () => {
    const gzipBuf = zlib.gzipSync(rawBuf, { level: 6 });
    expect(rawBuf.length).toBeLessThan(2_500_000);
    expect(gzipBuf.length).toBeLessThan(600_000);
  });

  it('preserves the single N03-20240101 object key and contains zero null geometries', () => {
    expect(objectEntries.map(([key]) => key)).toEqual(['N03-20240101']);
    const nullGeometries = geometries.filter((g) => g.type === null);
    expect(nullGeometries).toHaveLength(0);
  });

  it('retains all 1,903 mapped municipality codes across 47 prefectures with required properties', () => {
    const codes = new Set<string>();
    const prefectures = new Set<string>();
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
    expect(codes.size).toBe(1903);
    expect(prefectures.size).toBe(47);
  });
});

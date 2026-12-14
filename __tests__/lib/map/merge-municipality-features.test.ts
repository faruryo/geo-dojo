import { describe, expect, it } from 'vitest';
import { mergeMunicipalityFeaturesByCode } from '@/lib/map/merge-municipality-features';
import { isUnassignedMunicipality } from '@/lib/map/municipality-filter';

function poly(code: string, nam_ja: string, pref_ja = '北海道'): GeoJSON.Feature {
  return {
    type: 'Feature',
    properties: { code, nam_ja, pref_ja },
    geometry: {
      type: 'Polygon',
      coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
    },
  };
}

describe('isUnassignedMunicipality', () => {
  it('returns true for prefecture-aggregate XX000 codes', () => {
    expect(isUnassignedMunicipality('13000', '東京都')).toBe(true);
    expect(isUnassignedMunicipality('46000', '')).toBe(true);
    expect(isUnassignedMunicipality('47000')).toBe(true);
  });

  it('returns true when name contains 所属未定地', () => {
    expect(isUnassignedMunicipality('13999', '所属未定地')).toBe(true);
    expect(isUnassignedMunicipality(undefined, '東京都所属未定地')).toBe(true);
  });

  it('returns false for valid municipalities including designated-city wards and Tokyo 23 wards', () => {
    expect(isUnassignedMunicipality('01101', '札幌市')).toBe(false);
    expect(isUnassignedMunicipality('13101', '千代田区')).toBe(false);
    expect(isUnassignedMunicipality('14101', '横浜市')).toBe(false);
    expect(isUnassignedMunicipality('01202', '函館市')).toBe(false);
    expect(isUnassignedMunicipality('', '')).toBe(false);
    expect(isUnassignedMunicipality(null, null)).toBe(false);
  });
});

describe('mergeMunicipalityFeaturesByCode', () => {
  it('does not merge different codes that share nam_ja', () => {
    const merged = mergeMunicipalityFeaturesByCode([
      poly('01101', '札幌市'),
      poly('01102', '札幌市'),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged.map((f) => String(f.properties?.code ?? ''))).toEqual(
      expect.arrayContaining(['01101', '01102']),
    );
  });

  it('keeps a single feature for a unique code', () => {
    const merged = mergeMunicipalityFeaturesByCode([poly('01202', '函館市')]);
    expect(merged).toHaveLength(1);
  });

  it('excludes XX000 and 所属未定地 features while preserving valid designated-city ward codes', () => {
    const merged = mergeMunicipalityFeaturesByCode([
      poly('13000', '所属未定地', '東京都'),
      poly('46000', '境界未定地', '鹿児島県'),
      poly('40999', '所属未定地', '福岡県'),
      poly('01101', '札幌市', '北海道'),
      poly('01102', '札幌市', '北海道'),
      poly('13101', '千代田区', '東京都'),
    ]);
    expect(merged.map((f) => String(f.properties?.code ?? ''))).toEqual([
      '01101',
      '01102',
      '13101',
    ]);
  });
});

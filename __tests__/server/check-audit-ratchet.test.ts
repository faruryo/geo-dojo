import { describe, it, expect } from 'vitest';
import {
  extractHighCriticalAdvisories,
  compareAuditInventory,
} from '@/scripts/check-audit-ratchet.mjs';

describe('check-audit-ratchet.mjs', () => {
  it('extracts only high and critical advisories sorted deterministically', () => {
    const report = {
      advisories: {
        '1': {
          id: 1,
          github_advisory_id: 'GHSA-low-1',
          module_name: 'low-pkg',
          severity: 'low',
          title: 'Low severity issue',
        },
        '2': {
          id: 2,
          github_advisory_id: 'GHSA-mod-2',
          module_name: 'mod-pkg',
          severity: 'moderate',
          title: 'Moderate severity issue',
        },
        '3': {
          id: 3,
          github_advisory_id: 'GHSA-high-3',
          module_name: 'zebra-pkg',
          severity: 'high',
          title: 'High severity issue',
        },
        '4': {
          id: 4,
          github_advisory_id: 'GHSA-crit-4',
          module_name: 'alpha-pkg',
          severity: 'critical',
          title: 'Critical severity issue',
        },
      },
    };

    expect(extractHighCriticalAdvisories(report)).toEqual([
      {
        id: 'GHSA-crit-4',
        moduleName: 'alpha-pkg',
        severity: 'critical',
        title: 'Critical severity issue',
      },
      {
        id: 'GHSA-high-3',
        moduleName: 'zebra-pkg',
        severity: 'high',
        title: 'High severity issue',
      },
    ]);
  });

  it('passes with no new advisories when current matches baseline', () => {
    const baseline = [
      {
        id: 'GHSA-high-3',
        moduleName: 'zebra-pkg',
        severity: 'high',
        title: 'High severity issue',
      },
    ];
    const diff = compareAuditInventory(baseline, baseline);
    expect(diff.newAdvisories).toEqual([]);
    expect(diff.resolvedAdvisories).toEqual([]);
  });

  it('detects a new high or critical advisory not present in baseline', () => {
    const baseline = [
      {
        id: 'GHSA-high-3',
        moduleName: 'zebra-pkg',
        severity: 'high',
        title: 'Existing advisory',
      },
    ];
    const current = [
      ...baseline,
      {
        id: 'GHSA-crit-9',
        moduleName: 'new-vuln-pkg',
        severity: 'critical',
        title: 'New critical advisory',
      },
    ];
    const diff = compareAuditInventory(current, baseline);
    expect(diff.newAdvisories).toEqual([
      {
        id: 'GHSA-crit-9',
        moduleName: 'new-vuln-pkg',
        severity: 'critical',
        title: 'New critical advisory',
      },
    ]);
    expect(diff.resolvedAdvisories).toEqual([]);
  });

  it('reports resolved advisories without failing when debt decreases', () => {
    const baseline = [
      {
        id: 'GHSA-high-3',
        moduleName: 'zebra-pkg',
        severity: 'high',
        title: 'Resolved advisory',
      },
    ];
    const diff = compareAuditInventory([], baseline);
    expect(diff.newAdvisories).toEqual([]);
    expect(diff.resolvedAdvisories).toEqual(baseline);
  });
});

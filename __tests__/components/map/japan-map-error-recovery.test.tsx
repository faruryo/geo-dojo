// @vitest-environment happy-dom
import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JapanMap } from '@/components/map/JapanMap';
import { resetMapLoadersForTest } from '@/lib/map/map-loaders';
import { mountTestRoot, type MountedTestRoot } from './google-maps-test-harness';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

const realJapanTopology: unknown = JSON.parse(readFileSync('public/japan.topojson', 'utf8'));

describe('JapanMap error recovery', () => {
  let mounted: MountedTestRoot;

  beforeEach(() => {
    resetMapLoadersForTest();
    mounted = mountTestRoot();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    mounted.cleanup();
    resetMapLoadersForTest();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders error panel with retry button on fetch failure and recovers on click', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => realJapanTopology });
    vi.stubGlobal('fetch', fetchMock);

    await mounted.render(<JapanMap onPrefectureClick={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(mounted.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(mounted.container.textContent).toContain('地図の読み込みに失敗しました');
    const retryButton = [...mounted.container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('再試行'),
    );
    expect(retryButton).toBeDefined();
    expect(mounted.container.querySelectorAll('.rsm-geography')).toHaveLength(0);

    await act(async () => {
      retryButton?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mounted.container.querySelector('[role="alert"]')).toBeNull();
    expect(mounted.container.querySelectorAll('.rsm-geography')).toHaveLength(47);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

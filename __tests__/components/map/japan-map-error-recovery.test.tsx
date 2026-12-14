// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JapanMap } from '@/components/map/JapanMap';
import { resetMapLoadersForTest } from '@/lib/map/map-loaders';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

const realJapanTopology: unknown = JSON.parse(readFileSync('public/japan.topojson', 'utf8'));

describe('JapanMap error recovery', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetMapLoadersForTest();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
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

    await act(async () => {
      root.render(<JapanMap onPrefectureClick={vi.fn()} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).toContain('地図の読み込みに失敗しました');
    const retryButton = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('再試行'),
    );
    expect(retryButton).toBeDefined();
    expect(host.querySelectorAll('.rsm-geography')).toHaveLength(0);

    await act(async () => {
      retryButton?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelectorAll('.rsm-geography')).toHaveLength(47);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

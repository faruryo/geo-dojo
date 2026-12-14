// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { OfflineBanner } from '@/components/ui/offline-banner';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

function setNavigatorOnLine(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value,
  });
}

describe('OfflineBanner', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    setNavigatorOnLine(true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    if (container && container.parentNode) {
      container.parentNode.removeChild(container);
    }
    setNavigatorOnLine(true);
    vi.restoreAllMocks();
  });

  it('renders nothing when online', async () => {
    setNavigatorOnLine(true);

    await act(async () => {
      root?.render(<OfflineBanner />);
    });

    expect(container?.innerHTML).toBe('');
    expect(container?.querySelector('[role="status"]')).toBeNull();
  });

  it('shows accessible offline banner when offline event fires and hides on online event', async () => {
    setNavigatorOnLine(true);

    await act(async () => {
      root?.render(<OfflineBanner />);
    });
    expect(container?.querySelector('[role="status"]')).toBeNull();

    setNavigatorOnLine(false);
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
    });

    const banner = container?.querySelector('[role="status"]');
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute('aria-live')).toBe('polite');
    expect(banner?.textContent).toContain('オフラインです。通信が復帰すると自動で再開します');

    setNavigatorOnLine(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    expect(container?.querySelector('[role="status"]')).toBeNull();
  });

  it('shows banner immediately on client mount when navigator.onLine is already false', async () => {
    setNavigatorOnLine(false);

    await act(async () => {
      root?.render(<OfflineBanner />);
    });

    const banner = container?.querySelector('[role="status"]');
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute('aria-live')).toBe('polite');
  });

  it('defaults to online during SSR to avoid hydration mismatches', () => {
    setNavigatorOnLine(false);

    const html = renderToString(<OfflineBanner />);

    expect(html).toBe('');
  });

  it('removes window event listeners on unmount', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    await act(async () => {
      root?.render(<OfflineBanner />);
    });

    expect(addSpy).toHaveBeenCalledWith('online', expect.any(Function));
    expect(addSpy).toHaveBeenCalledWith('offline', expect.any(Function));

    await act(async () => {
      root?.unmount();
    });
    root = null;

    expect(removeSpy).toHaveBeenCalledWith('online', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('offline', expect.any(Function));
  });
});

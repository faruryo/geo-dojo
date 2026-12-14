import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getClientEnv, parseClientEnv } from '@/lib/env/client';

describe('lib/env/client', () => {
  const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const originalPublishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  });

  afterEach(() => {
    if (originalSupabaseUrl === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
    }

    if (originalPublishableKey === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = originalPublishableKey;
    }
  });

  describe('parseClientEnv', () => {
    it('returns trimmed values when all required variables are provided', () => {
      const env = parseClientEnv({
        NEXT_PUBLIC_SUPABASE_URL: '  http://127.0.0.1:54321  ',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '  sb_publishable_test_key  ',
      });

      expect(env).toEqual({
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
      });
    });

    it.each([
      { label: 'undefined', value: undefined },
      { label: 'empty string', value: '' },
      { label: 'whitespace-only string', value: '   ' },
    ])('throws naming NEXT_PUBLIC_SUPABASE_URL when it is $label', ({ value }) => {
      expect(() =>
        parseClientEnv({
          NEXT_PUBLIC_SUPABASE_URL: value,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
        }),
      ).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
    });

    it.each([
      { label: 'undefined', value: undefined },
      { label: 'empty string', value: '' },
      { label: 'whitespace-only string', value: ' \t\n ' },
    ])('throws naming NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY when it is $label', ({ value }) => {
      expect(() =>
        parseClientEnv({
          NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: value,
        }),
      ).toThrow(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/);
    });
  });

  describe('getClientEnv', () => {
    it('reads NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY from process.env', () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key';

      expect(getClientEnv()).toEqual({
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
      });
    });

    it('throws with the missing variable name when process.env is unset', () => {
      expect(() => getClientEnv()).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
    });
  });
});

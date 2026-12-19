import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { getServerEnv, parseServerEnv, validateServerEnv } from '@/lib/env/server';

const VALID_ENV = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
};

describe('lib/env/server', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const originalPublishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  beforeEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  });

  afterEach(() => {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }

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

  describe('parseServerEnv', () => {
    it('returns trimmed values when all required server variables are set', () => {
      const env = parseServerEnv({
        DATABASE_URL: `  ${VALID_ENV.DATABASE_URL}  `,
        NEXT_PUBLIC_SUPABASE_URL: `  ${VALID_ENV.NEXT_PUBLIC_SUPABASE_URL}  `,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: `  ${VALID_ENV.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY}  `,
      });

      expect(env).toEqual(VALID_ENV);
    });

    it.each([
      { key: 'DATABASE_URL' as const, label: 'undefined', value: undefined },
      { key: 'DATABASE_URL' as const, label: 'empty', value: '' },
      { key: 'DATABASE_URL' as const, label: 'whitespace', value: '   ' },
      { key: 'NEXT_PUBLIC_SUPABASE_URL' as const, label: 'undefined', value: undefined },
      { key: 'NEXT_PUBLIC_SUPABASE_URL' as const, label: 'empty', value: '' },
      { key: 'NEXT_PUBLIC_SUPABASE_URL' as const, label: 'whitespace', value: '  ' },
      { key: 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY' as const, label: 'undefined', value: undefined },
      { key: 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY' as const, label: 'empty', value: '' },
      { key: 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY' as const, label: 'whitespace', value: '\t' },
    ])('throws naming $key when it is $label', ({ key, value }) => {
      expect(() =>
        parseServerEnv({
          ...VALID_ENV,
          [key]: value,
        }),
      ).toThrow(key);
    });

    it('lists every missing variable when multiple required keys are unset', () => {
      let caught: unknown;
      try {
        parseServerEnv({});
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('NEXT_PUBLIC_SUPABASE_URL');
      expect(message).toContain('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
    });
  });

  describe('getServerEnv and validateServerEnv', () => {
    it('returns parsed values and succeeds validation when process.env is complete', () => {
      process.env.DATABASE_URL = VALID_ENV.DATABASE_URL;
      process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_ENV.NEXT_PUBLIC_SUPABASE_URL;
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY =
        VALID_ENV.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

      expect(getServerEnv()).toEqual(VALID_ENV);
      expect(() => validateServerEnv()).not.toThrow();
    });

    it('throws from validateServerEnv when required variables are missing', () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_ENV.NEXT_PUBLIC_SUPABASE_URL;
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY =
        VALID_ENV.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

      expect(() => validateServerEnv()).toThrow(/DATABASE_URL/);
    });
  });
});

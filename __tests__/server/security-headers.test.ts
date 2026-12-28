import { describe, expect, it } from 'vitest';
import nextConfig from '@/next.config';
import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  parseOrigin,
} from '@/lib/security/headers';

function getDirective(csp: string, name: string): string | undefined {
  return csp
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name} `));
}

describe('parseOrigin', () => {
  it('returns the normalized origin for valid http and https URLs', () => {
    expect(parseOrigin('https://example.supabase.co')).toBe(
      'https://example.supabase.co',
    );
    expect(parseOrigin('https://example.supabase.co/rest/v1/')).toBe(
      'https://example.supabase.co',
    );
    expect(parseOrigin('  http://127.0.0.1:54321/auth/v1  ')).toBe(
      'http://127.0.0.1:54321',
    );
  });

  it('returns null for missing, empty, malformed, or non-http(s) URLs', () => {
    expect(parseOrigin(undefined)).toBeNull();
    expect(parseOrigin('')).toBeNull();
    expect(parseOrigin('   ')).toBeNull();
    expect(parseOrigin('not-a-valid-url')).toBeNull();
    expect(parseOrigin('javascript:alert(1)')).toBeNull();
    expect(parseOrigin('data:text/html,test')).toBeNull();
  });
});

describe('buildContentSecurityPolicy', () => {
  it('includes baseline directives and configured Supabase origin in connect-src', () => {
    const csp = buildContentSecurityPolicy({
      supabaseUrl: 'https://abc123.supabase.co/rest/v1',
      isDev: false,
    });

    expect(getDirective(csp, 'default-src')).toBe("default-src 'self'");
    expect(getDirective(csp, 'frame-ancestors')).toBe("frame-ancestors 'none'");
    expect(getDirective(csp, 'object-src')).toBe("object-src 'none'");
    expect(getDirective(csp, 'base-uri')).toBe("base-uri 'self'");
    expect(getDirective(csp, 'form-action')).toBe("form-action 'self'");
    expect(getDirective(csp, 'worker-src')).toBe("worker-src 'self'");
    expect(getDirective(csp, 'connect-src')).toContain("'self'");
    expect(getDirective(csp, 'connect-src')).toContain(
      'https://abc123.supabase.co',
    );
    expect(getDirective(csp, 'script-src')).toContain("'unsafe-inline'");
    expect(getDirective(csp, 'script-src')).not.toContain("'unsafe-eval'");
    expect(getDirective(csp, 'style-src')).toContain("'unsafe-inline'");
  });

  it('omits Supabase origin gracefully when NEXT_PUBLIC_SUPABASE_URL is unset or invalid', () => {
    const csp = buildContentSecurityPolicy({
      supabaseUrl: 'invalid-url',
      isDev: false,
    });

    expect(getDirective(csp, 'connect-src')).toBe(
      "connect-src 'self' https://maps.googleapis.com",
    );
  });

  it('allows unsafe-eval in script-src only during development', () => {
    const prodCsp = buildContentSecurityPolicy({ isDev: false });
    const devCsp = buildContentSecurityPolicy({ isDev: true });

    expect(getDirective(prodCsp, 'script-src')).not.toContain("'unsafe-eval'");
    expect(getDirective(devCsp, 'script-src')).toContain("'unsafe-eval'");
  });
});

describe('buildSecurityHeaders', () => {
  it('returns all required baseline HTTP security headers', () => {
    const headers = buildSecurityHeaders({
      supabaseUrl: 'https://project.supabase.co',
      isDev: false,
    });
    const byKey = new Map(headers.map((h) => [h.key, h.value]));

    expect(byKey.get('X-Frame-Options')).toBe('DENY');
    expect(byKey.get('X-Content-Type-Options')).toBe('nosniff');
    expect(byKey.get('Referrer-Policy')).toBe(
      'strict-origin-when-cross-origin',
    );
    expect(byKey.get('Permissions-Policy')).toBe(
      'camera=(), microphone=(), geolocation=()',
    );
    expect(byKey.get('Strict-Transport-Security')).toBe(
      'max-age=63072000; includeSubDomains',
    );
    expect(byKey.get('Content-Security-Policy')).toContain(
      'https://project.supabase.co',
    );
  });
});

describe('next.config.ts security header configuration', () => {
  it('disables X-Powered-By and registers /:path* security headers', async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(typeof nextConfig.headers).toBe('function');

    const rules = nextConfig.headers ? await nextConfig.headers() : [];
    const catchAllRule = rules.find((rule) => rule.source === '/:path*');
    expect(catchAllRule).toBeDefined();

    const headerKeys = new Set(
      (catchAllRule?.headers ?? []).map((header) => header.key.toLowerCase()),
    );
    expect(headerKeys.has('content-security-policy')).toBe(true);
    expect(headerKeys.has('x-frame-options')).toBe(true);
    expect(headerKeys.has('x-content-type-options')).toBe(true);
    expect(headerKeys.has('referrer-policy')).toBe(true);
    expect(headerKeys.has('permissions-policy')).toBe(true);
    expect(headerKeys.has('strict-transport-security')).toBe(true);
  });
});

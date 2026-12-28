export interface SecurityHeader {
  readonly key: string;
  readonly value: string;
}

export interface SecurityHeaderOptions {
  readonly supabaseUrl?: string;
  readonly isDev?: boolean;
}

const GOOGLE_MAPS_API_ORIGIN = 'https://maps.googleapis.com';
const GOOGLE_MAPS_STATIC_ORIGIN = 'https://maps.gstatic.com';
const GOOGLE_FONTS_STYLE_ORIGIN = 'https://fonts.googleapis.com';
const GOOGLE_FONTS_STATIC_ORIGIN = 'https://fonts.gstatic.com';

export function parseOrigin(url: string | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed || !URL.canParse(trimmed)) {
    return null;
  }

  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  return parsed.origin;
}

export function buildContentSecurityPolicy(
  options: SecurityHeaderOptions = {},
): string {
  const { supabaseUrl, isDev = false } = options;
  const supabaseOrigin = parseOrigin(supabaseUrl);

  const scriptSrc = [
    "'self'",
    "'unsafe-inline'",
    ...(isDev ? ["'unsafe-eval'"] : []),
    GOOGLE_MAPS_API_ORIGIN,
  ];

  const connectSrc = [
    "'self'",
    ...(supabaseOrigin ? [supabaseOrigin] : []),
    GOOGLE_MAPS_API_ORIGIN,
  ];

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    `style-src 'self' 'unsafe-inline' ${GOOGLE_FONTS_STYLE_ORIGIN}`,
    `img-src 'self' data: blob: ${GOOGLE_MAPS_STATIC_ORIGIN} ${GOOGLE_MAPS_API_ORIGIN}`,
    `font-src 'self' ${GOOGLE_FONTS_STATIC_ORIGIN} data:`,
    `connect-src ${connectSrc.join(' ')}`,
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  return directives.join('; ');
}

export function buildSecurityHeaders(
  options: SecurityHeaderOptions = {},
): SecurityHeader[] {
  return [
    {
      key: 'Content-Security-Policy',
      value: buildContentSecurityPolicy(options),
    },
    {
      key: 'X-Frame-Options',
      value: 'DENY',
    },
    {
      key: 'X-Content-Type-Options',
      value: 'nosniff',
    },
    {
      key: 'Referrer-Policy',
      value: 'strict-origin-when-cross-origin',
    },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=()',
    },
    {
      key: 'Strict-Transport-Security',
      value: 'max-age=63072000; includeSubDomains',
    },
  ];
}

import crypto from 'node:crypto';
import type { NextConfig } from 'next';
import withSerwist from '@serwist/next';
import { buildSecurityHeaders } from './lib/security/headers';

const isDev = process.env.NODE_ENV === 'development';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: buildSecurityHeaders({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          isDev,
        }),
      },
    ];
  },
};

const offlineFallbackRevision = crypto.randomUUID();

// withSerwist adds webpack config that breaks Turbopack (`next dev --turbopack`).
// Skip it entirely in development — SWs are not needed there anyway.
export default isDev
  ? nextConfig
  : withSerwist({
      swSrc: 'app/sw.ts',
      swDest: 'public/sw.js',
      // Large map files are handled by CacheFirst runtime caching in sw.ts instead of precaching.
      exclude: [/\/maps\/municipalities\/.*\.topojson$/, /municipalities\.json$/],
      globPublicPatterns: ['!(maps)/**/*', '!(municipalities.json)'],
      manifestTransforms: [
        (manifestEntries) => ({
          manifest: [
            ...manifestEntries,
            { url: '/offline', revision: offlineFallbackRevision, size: 0 },
          ],
        }),
      ],
    })(nextConfig);

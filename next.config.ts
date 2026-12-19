import crypto from 'node:crypto';
import type { NextConfig } from 'next';
import withSerwist from '@serwist/next';

const nextConfig: NextConfig = {};

const offlineFallbackRevision = crypto.randomUUID();

// withSerwist adds webpack config that breaks Turbopack (`next dev --turbopack`).
// Skip it entirely in development — SWs are not needed there anyway.
export default process.env.NODE_ENV === 'development'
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

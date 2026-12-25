import type { NextConfig } from 'next';

// The browser only talks to this site. Next.js passes /api/v1 on to the API, so the
// login cookie stays first-party and the API needs no cross-site (CORS) access.
// This address is fixed when the image is built.
const api = process.env.API_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  // A local model can need more than the usual 30 seconds.
  experimental: { proxyTimeout: 200_000 },
  rewrites: async () => [{ source: '/api/v1/:path*', destination: `${api}/api/v1/:path*` }],
  headers: async () => [{
    source: '/:path*',
    headers: [
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'" },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ],
  }],
};
export default config;

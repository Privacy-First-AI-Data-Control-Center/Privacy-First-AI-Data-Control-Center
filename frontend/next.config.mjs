// Keep the existing React screens out of the Pages Router.
const api = process.env.PFAI_API_ORIGIN || 'http://127.0.0.1:8080';
if (
  ![
    'http://127.0.0.1:3000',
    'http://127.0.0.1:8080',
    'http://api:3000',
  ].includes(api)
) {
  throw new Error('Unsupported local API origin');
}
export default {
  pageExtensions: ['next.tsx', 'next.ts'],
  ...(process.env.PFAI_STANDALONE === '1' ? { output: 'standalone' } : {}),
  poweredByHeader: false,
  experimental: { cpus: 2 },
  webpack(config, { dev }) {
    if (!dev) config.cache = false;
    return config;
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/api/v1/:path*', destination: `${api}/api/v1/:path*` },
      ],
    };
  },
};

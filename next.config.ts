import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  experimental: {
    // Allow large video uploads through the proxy/middleware.
    proxyClientMaxBodySize: '500mb',
  },
  serverExternalPackages: ['@deepgram/sdk'],
};

export default config;

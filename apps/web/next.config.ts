import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
  transpilePackages: ['@krikbuzz/shared'],
};

export default nextConfig;

import type { NextConfig } from 'next';

import path from 'node:path';

const config: NextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: path.join(__dirname),
  // googleapis is large and Node-only; keep it out of the bundler.
  serverExternalPackages: ['googleapis'],
};

export default config;

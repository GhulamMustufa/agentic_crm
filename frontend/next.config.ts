import type { NextConfig } from 'next';
import path from 'path';

// GitHub Actions CI has no NEXT_PUBLIC_API_URL, and Playwright mocks
// **/api/v1/** — the app must still build API URLs there. Fallback is
// GitHub-Actions-only: Vercel/production keep the clear config error
// when the env var is missing.
const ciApiFallback =
  process.env.GITHUB_ACTIONS === 'true' && !process.env.NEXT_PUBLIC_API_URL
    ? { NEXT_PUBLIC_API_URL: 'http://localhost:4000/api/v1' }
    : {};

const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(__dirname),
  },
  env: ciApiFallback,
};

export default nextConfig;

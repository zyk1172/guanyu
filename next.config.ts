import type { NextConfig } from "next";

const allowedDevOrigins = process.env.NEXT_ALLOWED_DEV_ORIGINS
  ?.split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  output: process.env.VERCEL ? undefined : 'standalone',
  // The TypeScript 6 compatibility package provides the API used by Next.js and ESLint.
  // build:app also checks the generated route types with the TypeScript 7 CLI.
  experimental: { useTypeScriptCli: false },
  ...(allowedDevOrigins?.length ? { allowedDevOrigins } : {}),
  serverExternalPackages: ['subset-font'],
  outputFileTracingIncludes: {
    '/api/billing/orders/\[id\]/qr': ['./lib/payment-assets/*.jpg'],
    '/api/audits/\\[id\\]/export': [
      './node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm',
      './public/fonts/NotoSansSC-Regular.ttf',
      './public/fonts/NotoSerifSC-SemiBold.ttf',
      './public/fonts/NotoSansSC-Bold.ttf',
      './public/fonts/NotoSansKR-Regular.ttf',
      './public/fonts/NotoSansKR-Bold.ttf',
    ],
  },
  turbopack: {
    root: __dirname,
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      ],
    }];
  },
};

export default nextConfig;

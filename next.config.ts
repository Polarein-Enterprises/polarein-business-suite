import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const nextConfig: NextConfig = {
  devIndicators: false,
  // The dev log would print Server Function arguments (saved keys and secrets): off (docs: logging.serverFunctions).
  logging: { serverFunctions: false },
  // `NEXT_DIST_DIR=.next-build pnpm build` checks a production build without touching the running dev server's .next.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Open the dev server from phones and laptops on the office network (private ranges only).
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "*.local"],
  // Plain Node require on the server: bundling exceljs drags in unzipper's optional @aws-sdk/client-s3 and fails `next build`.
  serverExternalPackages: ["exceljs"],
  // 7.6.8: public link pages stay out of search engines (the page also sets robots metadata).
  async headers() {
    return [{ source: "/s/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "no-referrer" }] }];
  },
  // Fresh by default: every page is rendered per request, and the browser Router Cache keeps nothing for them (static 30 s is Next's minimum: loading shells only) (docs/CACHING.md).
  experimental: { staleTimes: { dynamic: 0, static: 30 } },
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
};

// Source maps upload only when SENTRY_AUTH_TOKEN is set (CI / release builds); otherwise the build is untouched and offline.
export default withSentryConfig(nextConfig, {
  org: "polarein-users",
  project: "pbs",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
});

import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { withSentryConfig } from "@sentry/nextjs/config";

/*
 * Security headers on every route. headers() is read when the app is built (routes-manifest), so PBS_PLAIN_HTTP is the
 * build-time value: browsers ignore Strict-Transport-Security sent over plain http, so an http-only office install is
 * unaffected, and an https deployment gets HSTS without any setting. No script-src policy: Next, BlockNote and Sentry
 * need inline scripts, and a broken app is worse than a missing directive.
 */
const baseHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Meetings record the microphone and share a tab (getDisplayMedia); nothing else needs a device.
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self), display-capture=(self)" },
  ...(process.env.NODE_ENV === "production" && process.env.PBS_PLAIN_HTTP !== "1" ? [{ key: "Strict-Transport-Security", value: "max-age=15552000" }] : []),
];
const csp = (frameAncestors: string) => ({ key: "Content-Security-Policy", value: `frame-ancestors ${frameAncestors}; object-src 'none'; base-uri 'self'` });
// Files are shown in PBS's own <iframe> (the PDF preview in the file block, on pages and on public links), so only they may be framed, and only by PBS itself.
const FRAMED_BY_PBS = ["/api/files/:id", "/s/:token/f/:id"];

const nextConfig: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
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
    return [
      { source: "/:path*", headers: [...baseHeaders, { key: "X-Frame-Options", value: "DENY" }, csp("'none'")] },
      ...FRAMED_BY_PBS.map((source) => ({ source, headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }, csp("'self'")] })),
      { source: "/s/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }, { key: "X-Content-Type-Options", value: "nosniff" }, { key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "no-referrer" }] },
      // 7.7: API, MCP and OAuth answers are per person and per token; the digest unsubscribe page is public but never cached or indexed.
      ...["/api/v1/:path*", "/mcp", "/oauth/:path*"].map((source) => ({ source, headers: [{ key: "Cache-Control", value: "no-store" }] })),
      // 7.8: setup and invitation pages are public and carry one-time codes; exports are a person's own.
      ...["/setup", "/invite/:path*"].map((source) => ({ source, headers: [{ key: "Cache-Control", value: "private, no-store" }, { key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "no-referrer" }] })),
      { source: "/api/organisation/exports/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
      { source: "/unsubscribe/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }, { key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "no-referrer" }] },
    ];
  },
  // Fresh by default: every page is rendered per request, and the browser Router Cache keeps nothing for them (static 30 s is Next's minimum: loading shells only) (docs/CACHING.md).
  experimental: { staleTimes: { dynamic: 0, static: 30 } },
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
};

// 7.8 GP-14: next-intl reads src/i18n/request.ts.
const withNextIntl = createNextIntlPlugin();

// Source maps upload only when SENTRY_AUTH_TOKEN is set (CI / release builds); otherwise the build is untouched and offline.
export default withSentryConfig(withNextIntl(nextConfig), {
  org: "polarein-users",
  project: "pbs",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
});

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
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
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
};

export default nextConfig;

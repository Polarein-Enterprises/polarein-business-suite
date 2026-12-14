import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // 7.6.8: public link pages stay out of search engines (the page also sets robots metadata).
  async headers() {
    return [{ source: "/s/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "no-referrer" }] }];
  },
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
};

export default nextConfig;

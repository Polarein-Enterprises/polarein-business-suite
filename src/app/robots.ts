import type { MetadataRoute } from "next";

// 7.6 AC-12: public link pages stay out of search engines (they also send X-Robots-Tag and robots metadata).
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/s/" } };
}

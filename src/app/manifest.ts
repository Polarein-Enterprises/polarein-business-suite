import type { MetadataRoute } from "next";

/** Add-to-home-screen, with Quick capture (WS-17) as a shortcut. ponytail: no icons yet (the app has no imagery), so browsers use a screenshot or letter. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Polarein Business Suite",
    short_name: "PBS",
    start_url: "/",
    display: "standalone",
    background_color: "#000000",
    theme_color: "#000000",
    shortcuts: [{ name: "Quick capture", url: "/capture" }],
  };
}

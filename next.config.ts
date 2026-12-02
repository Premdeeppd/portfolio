import type { NextConfig } from "next";
import postRedirects from "./content/redirects.json";

const nextConfig: NextConfig = {
  // Post URLs that moved when a slug changed. content/redirects.json maps each old
  // URL to the post's current one, and the Notion sync adds an entry on every rename.
  async redirects() {
    return Object.entries(postRedirects).map(([source, destination]) => ({
      source,
      destination,
      permanent: true,
    }));
  },
};

export default nextConfig;

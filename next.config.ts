import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Docker image only (see Dockerfile): `next start` warns on standalone output, so local and CI builds keep the default.
  output: process.env.NEXT_STANDALONE === "1" ? "standalone" : undefined,
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

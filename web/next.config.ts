import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Compute offline, serve static (SPEC §3): the site is pure static files.
  output: "export",
};

export default nextConfig;

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle for the container image (ADR-032).
  output: "standalone",
  outputFileTracingRoot: new URL("../../", import.meta.url).pathname,
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;

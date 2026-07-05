/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The engram engine (compiled to ../dist) shells out to gcloud and uses node:fs/child_process.
  // Keep it as a runtime require on the server rather than bundling it into the webpack graph.
  webpack: (config, { isServer }) => {
    if (isServer) {
      config.resolve.extensionAlias = { ".js": [".js", ".ts"], ...(config.resolve.extensionAlias || {}) };
    }
    return config;
  },
};
export default nextConfig;

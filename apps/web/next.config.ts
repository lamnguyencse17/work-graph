import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  agentRules: false,
  serverExternalPackages: ["better-sqlite3"],
  // The desktop shell ships this server inside the app bundle and starts it as a
  // child process, so the build has to be self-contained rather than relying on a
  // repository checkout and a dev toolchain being present on the machine.
  output: "standalone",
};

export default config;

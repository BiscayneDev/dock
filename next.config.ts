import type { NextConfig } from "next";
const typeAssets = ["./desktop/typography.css", "./desktop/GeistVF.woff", "./desktop/GeistMonoVF.woff"]

const nextConfig: NextConfig = {
  // Approval previews: the headless Chromium (@sparticuz/chromium) must load from node_modules unbundled,
  // and its binary files must ship with the worker tick function that captures previews.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
  // Runtime user data and local credentials must never enter server bundles.
  outputFileTracingExcludes: {
    "/*": ["./data/**/*", "./.data/**/*", "./.config/**/*", "./.env*"],
  },
  outputFileTracingIncludes: {
    "/home": typeAssets,
    "/s/tinker": typeAssets,
    "/tinker": ["./app/tinker/canvas.html","./app/tinker/sync.mjs", ...typeAssets],
    "/tinker/agency": ["./lib/tinker/scene.txt", "./lib/tinker/aex.txt"],
    "/api/worker/tick/pinpoint": ["./scripts/pinpoint-regression.mjs"],
    "/api/worker/tick": ["./node_modules/@sparticuz/chromium/bin/**/*"],
  },
};

export default nextConfig;

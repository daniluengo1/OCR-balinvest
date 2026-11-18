import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ['puppeteer-core', '@sparticuz/chromium', '@napi-rs/canvas', 'tesseract.js'],
};

export default nextConfig;

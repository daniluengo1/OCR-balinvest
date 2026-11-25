import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ['puppeteer-core', '@sparticuz/chromium', '@napi-rs/canvas', 'tesseract.js', '@react-pdf/renderer'],
  outputFileTracingIncludes: {
    '/**': ['./public/spa.traineddata', './spa.traineddata'],
  },
};

export default nextConfig;

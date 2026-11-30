import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ['puppeteer-core', '@sparticuz/chromium', '@napi-rs/canvas', 'tesseract.js', '@react-pdf/renderer'],
  outputFileTracingIncludes: {
    // pdfkit (usado por @react-pdf) carga Helvetica/Times desde ficheros que la traza de Vercel no detecta sola
    '/**': ['./public/spa.traineddata', './spa.traineddata', './node_modules/pdfkit/js/standard-fonts/**/*', './node_modules/pdfkit/js/data/**/*'],
  },
};

export default nextConfig;

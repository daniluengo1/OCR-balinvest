import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ['puppeteer-core', '@sparticuz/chromium', '@napi-rs/canvas', 'tesseract.js', '@react-pdf/renderer'],
  outputFileTracingIncludes: {
    // pdfkit (usado por @react-pdf) carga Helvetica/Times desde ficheros que la traza de Vercel no detecta sola
    // @napi-rs/canvas se importa en tiempo de ejecución (getCanvasModule) y la traza no lo ve: sin él no se pueden
    // renderizar las páginas de un PDF escaneado y el OCR local devuelve vacío.
    '/**': ['./public/spa.traineddata', './spa.traineddata', './node_modules/@napi-rs/canvas/**/*', './node_modules/@napi-rs/canvas-linux-x64-gnu/**/*', './node_modules/tesseract.js-core/tesseract-core*', './node_modules/pdfkit/js/standard-fonts/**/*', './node_modules/pdfkit/js/data/**/*'],
  },
};

export default nextConfig;

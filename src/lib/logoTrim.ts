'use client';

/**
 * Recorta márgenes vacíos (transparentes o blancos sólidos en esquinas) de un logo en Data URL
 * y opcionalmente elimina el fondo blanco exterior mediante flood-fill desde los bordes.
 */
export async function optimizeAndTrimImageUrl(
  rawUrl: string,
  opts: { trimMargins?: boolean; removeWhiteBg?: boolean; maxW?: number; maxH?: number } = {}
): Promise<string> {
  if (!rawUrl || rawUrl.startsWith('data:image/svg+xml')) return rawUrl;
  const { trimMargins = true, removeWhiteBg = false, maxW = 640, maxH = 260 } = opts;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('La imagen no es válida.'));
    el.src = rawUrl;
  });

  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return rawUrl;

  const work = document.createElement('canvas');
  work.width = srcW;
  work.height = srcH;
  const wCtx = work.getContext('2d', { willReadFrequently: true });
  if (!wCtx) return rawUrl;
  wCtx.clearRect(0, 0, srcW, srcH);
  wCtx.drawImage(img, 0, 0, srcW, srcH);

  const imgData = wCtx.getImageData(0, 0, srcW, srcH);
  const d = imgData.data;

  // Umbral generoso para blancos con compresión JPEG alrededor de logos
  const isNearWhite = (idx: number) => d[idx + 3] >= 180 && d[idx] >= 235 && d[idx + 1] >= 235 && d[idx + 2] >= 235;
  const isTransparent = (idx: number) => d[idx + 3] < 20;

  const cornerCoords = [
    [0, 0],
    [srcW - 1, 0],
    [0, srcH - 1],
    [srcW - 1, srcH - 1],
  ];
  const whiteCorners = cornerCoords.filter(([x, y]) => isNearWhite((y * srcW + x) * 4)).length;
  const hasWhiteBg = whiteCorners >= 3;

  if (removeWhiteBg && hasWhiteBg) {
    const visited = new Uint8Array(srcW * srcH);
    const queue: number[] = [];
    const pushIfWhite = (x: number, y: number) => {
      const p = y * srcW + x;
      if (visited[p]) return;
      const idx = p * 4;
      if (isNearWhite(idx) || isTransparent(idx)) {
        visited[p] = 1;
        queue.push(p);
      }
    };
    for (let x = 0; x < srcW; x++) {
      pushIfWhite(x, 0);
      pushIfWhite(x, srcH - 1);
    }
    for (let y = 0; y < srcH; y++) {
      pushIfWhite(0, y);
      pushIfWhite(srcW - 1, y);
    }
    let head = 0;
    while (head < queue.length) {
      const p = queue[head++];
      const idx = p * 4;
      d[idx + 3] = 0;
      const x = p % srcW;
      const y = (p - x) / srcW;
      if (x > 0) pushIfWhite(x - 1, y);
      if (x + 1 < srcW) pushIfWhite(x + 1, y);
      if (y > 0) pushIfWhite(x, y - 1);
      if (y + 1 < srcH) pushIfWhite(x, y + 1);
    }
    wCtx.putImageData(imgData, 0, 0);
  }

  let minX = 0;
  let minY = 0;
  let maxX = srcW - 1;
  let maxY = srcH - 1;

  if (trimMargins) {
    let found = false;
    let tMinX = srcW;
    let tMinY = srcH;
    let tMaxX = 0;
    let tMaxY = 0;

    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const idx = (y * srcW + x) * 4;
        const empty = isTransparent(idx) || (hasWhiteBg && isNearWhite(idx));
        if (!empty) {
          found = true;
          if (x < tMinX) tMinX = x;
          if (x > tMaxX) tMaxX = x;
          if (y < tMinY) tMinY = y;
          if (y > tMaxY) tMaxY = y;
        }
      }
    }

    if (found && tMaxX > tMinX && tMaxY > tMinY) {
      const pad = Math.max(1, Math.round(Math.min(srcW, srcH) * 0.01));
      minX = Math.max(0, tMinX - pad);
      minY = Math.max(0, tMinY - pad);
      maxX = Math.min(srcW - 1, tMaxX + pad);
      maxY = Math.min(srcH - 1, tMaxY + pad);
    }
  }

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;

  // Si no pidió quitar fondo y apenas se recortó (<6%), devolver tal cual
  if (!removeWhiteBg && cropW >= srcW * 0.94 && cropH >= srcH * 0.94 && srcW <= maxW && srcH <= maxH) {
    return rawUrl;
  }

  let outW = cropW;
  let outH = cropH;
  if (outW > maxW || outH > maxH) {
    const ratio = Math.min(maxW / outW, maxH / outH);
    outW = Math.max(1, Math.round(outW * ratio));
    outH = Math.max(1, Math.round(outH * ratio));
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return rawUrl;
  ctx.clearRect(0, 0, outW, outH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(work, minX, minY, cropW, cropH, 0, 0, outW, outH);

  const pngUrl = canvas.toDataURL('image/png');
  if (pngUrl.length <= 420_000) return pngUrl;
  const webpUrl = canvas.toDataURL('image/webp', 0.92);
  if (webpUrl.length <= 420_000) return webpUrl;
  return canvas.toDataURL('image/jpeg', 0.88);
}

const trimMemo = new Map<string, string>();

/**
 * Versión con caché en memoria para recortar márgenes vacíos automáticamente al renderizar
 * logotipos ya guardados anteriormente (sin obligar al usuario a volver a subirlos).
 */
export async function getTrimmedDisplayLogo(rawUrl: string): Promise<string> {
  if (!rawUrl || rawUrl.startsWith('data:image/svg+xml')) return rawUrl;
  const cached = trimMemo.get(rawUrl);
  if (cached) return cached;
  try {
    const trimmed = await optimizeAndTrimImageUrl(rawUrl, { trimMargins: true, removeWhiteBg: false });
    trimMemo.set(rawUrl, trimmed);
    return trimmed;
  } catch {
    return rawUrl;
  }
}

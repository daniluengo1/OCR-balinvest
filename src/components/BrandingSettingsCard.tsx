'use client';

import React, { useRef, useState } from 'react';
import {
  Check,
  Crop,
  Eraser,
  ImagePlus,
  Moon,
  Palette,
  PanelLeft,
  RotateCcw,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { useBranding, type LogoSize, type ThemeMode } from '@/contexts/BrandingContext';

const COLOR_PRESETS: Array<{ label: string; hex: string }> = [
  { label: 'Índigo', hex: '#4f46e5' },
  { label: 'Negro', hex: '#0b0b0c' },
  { label: 'Cian', hex: '#0891b2' },
  { label: 'Azul', hex: '#2563eb' },
  { label: 'Esmeralda', hex: '#059669' },
  { label: 'Ámbar', hex: '#d97706' },
  { label: 'Carmesí', hex: '#e11d48' },
  { label: 'Violeta', hex: '#7c3aed' },
];

async function optimizeAndTrimImageUrl(rawUrl: string, opts: { trimMargins?: boolean; removeWhiteBg?: boolean } = {}): Promise<string> {
  const { trimMargins = true, removeWhiteBg = false } = opts;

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

  const isNearWhite = (idx: number) => d[idx + 3] >= 200 && d[idx] >= 242 && d[idx + 1] >= 242 && d[idx + 2] >= 242;
  const isTransparent = (idx: number) => d[idx + 3] < 16;

  // Detectar si las esquinas tienen fondo blanco sólido (caso típico de JPG con márgenes blancos)
  const cornerCoords = [
    [0, 0],
    [srcW - 1, 0],
    [0, srcH - 1],
    [srcW - 1, srcH - 1],
  ];
  const whiteCorners = cornerCoords.filter(([x, y]) => isNearWhite((y * srcW + x) * 4)).length;
  const hasWhiteBg = whiteCorners >= 3;

  // Opcional: quitar fondo blanco exterior mediante flood-fill desde los bordes (respeta blancos interiores)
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

  // Recorte automático de márgenes vacíos (transparentes o blancos) para que el logo llene bien el recuadro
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
      const pad = Math.max(2, Math.round(Math.min(srcW, srcH) * 0.02));
      minX = Math.max(0, tMinX - pad);
      minY = Math.max(0, tMinY - pad);
      maxX = Math.min(srcW - 1, tMaxX + pad);
      maxY = Math.min(srcH - 1, tMaxY + pad);
    }
  }

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;

  const maxW = 640;
  const maxH = 260;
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

async function fileToOptimizedDataUrl(file: File): Promise<string> {
  // SVG: conservar vectorial tal cual si es pequeño
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo SVG.'));
      reader.readAsDataURL(file);
    });
    if (dataUrl.length > 420_000) {
      throw new Error('El SVG supera el tamaño máximo permitido (300 KB).');
    }
    return dataUrl;
  }

  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.readAsDataURL(file);
  });

  return optimizeAndTrimImageUrl(rawUrl, { trimMargins: true, removeWhiteBg: false });
}

export function BrandingSettingsCard() {
  const { branding, saving, clientName, updateBranding, resetBranding } = useBranding();
  const fileRef = useRef<HTMLInputElement>(null);
  const [hexInput, setHexInput] = useState(branding.topBarColor);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  React.useEffect(() => {
    setHexInput(branding.topBarColor);
  }, [branding.topBarColor]);

  const notify = (type: 'ok' | 'err', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 3500);
  };

  const applyPatch = async (patch: Parameters<typeof updateBranding>[0], okText: string) => {
    const res = await updateBranding(patch);
    if (res.ok) notify('ok', okText);
    else notify('err', res.error || 'Error guardando apariencia.');
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const okType = /^image\/(png|jpeg|jpg|webp|svg\+xml|gif)$/i.test(file.type) || /\.(png|jpe?g|webp|svg|gif)$/i.test(file.name);
    if (!okType) {
      notify('err', 'Formato no válido. Sube un archivo PNG, SVG, JPG o WebP.');
      return;
    }
    try {
      const dataUrl = await fileToOptimizedDataUrl(file);
      await applyPatch({ logoDataUrl: dataUrl }, 'Logotipo ajustado y actualizado en la cabecera.');
    } catch (e: any) {
      notify('err', e?.message || 'No se pudo procesar el logotipo.');
    }
  };

  const handleTrimExisting = async (removeWhiteBg: boolean) => {
    if (!branding.logoDataUrl) return;
    if (branding.logoDataUrl.startsWith('data:image/svg+xml')) {
      notify('err', 'Los archivos SVG ya son vectoriales y no requieren recorte.');
      return;
    }
    try {
      const nextUrl = await optimizeAndTrimImageUrl(branding.logoDataUrl, { trimMargins: true, removeWhiteBg });
      await applyPatch(
        { logoDataUrl: nextUrl },
        removeWhiteBg ? 'Fondo blanco eliminado y márgenes recortados.' : 'Márgenes vacíos recortados y logo centrado.'
      );
    } catch (e: any) {
      notify('err', e?.message || 'No se pudo optimizar el logotipo.');
    }
  };

  const handleColorSelect = (hex: string) => {
    setHexInput(hex);
    void applyPatch({ topBarColor: hex }, 'Color principal actualizado.');
  };

  const handleHexCommit = () => {
    const normalized = hexInput.trim().startsWith('#') ? hexInput.trim() : `#${hexInput.trim()}`;
    if (/^#[0-9a-fA-F]{6}$/.test(normalized)) {
      handleColorSelect(normalized.toLowerCase());
    } else {
      setHexInput(branding.topBarColor);
    }
  };

  const themeOptions: Array<{
    mode: ThemeMode;
    title: string;
    desc: string;
    icon: React.ReactNode;
    preview: React.ReactNode;
  }> = [
    {
      mode: 'day',
      title: 'Modo Día',
      desc: 'Estilo claro actual en barra lateral y área de trabajo.',
      icon: <Sun size={15} />,
      preview: (
        <div className="h-16 rounded-lg border border-gray-200 overflow-hidden flex flex-col bg-slate-50">
          <div className="h-1.5 w-full" style={{ backgroundColor: branding.topBarColor }} />
          <div className="flex flex-1">
            <div className="w-1/3 bg-white border-r border-gray-200 p-1.5 space-y-1">
              <div className="h-2 w-8 rounded bg-slate-300" />
              <div className="h-1.5 w-full rounded bg-indigo-100" />
              <div className="h-1.5 w-3/4 rounded bg-slate-200" />
            </div>
            <div className="flex-1 p-1.5 space-y-1.5">
              <div className="h-3 w-full rounded bg-white border border-gray-200" />
              <div className="h-5 w-full rounded bg-white border border-gray-200" />
            </div>
          </div>
        </div>
      ),
    },
    {
      mode: 'bam',
      title: 'Barra Negra (Estilo Ejecutivo)',
      desc: 'Barra lateral negra con logo nítido y pantalla principal clara.',
      icon: <PanelLeft size={15} />,
      preview: (
        <div className="h-16 rounded-lg border border-gray-300 overflow-hidden flex flex-col bg-[#f5f3ef]">
          <div className="h-1.5 w-full" style={{ backgroundColor: branding.topBarColor }} />
          <div className="flex flex-1">
            <div className="w-1/3 bg-[#0b0b0c] p-1.5 space-y-1">
              <div className="h-2 w-8 rounded bg-white/85" />
              <div className="h-1.5 w-full rounded bg-white/25" />
              <div className="h-1.5 w-3/4 rounded bg-white/15" />
            </div>
            <div className="flex-1 p-1.5 space-y-1.5">
              <div className="h-3 w-full rounded bg-white border border-stone-200" />
              <div className="h-5 w-full rounded bg-white border border-stone-200" />
            </div>
          </div>
        </div>
      ),
    },
    {
      mode: 'night',
      title: 'Modo Noche',
      desc: 'Pantalla negra completa de alto contraste para trabajar con poca luz.',
      icon: <Moon size={15} />,
      preview: (
        <div className="h-16 rounded-lg border border-zinc-700 overflow-hidden flex flex-col bg-[#0e0e11]">
          <div className="h-1.5 w-full" style={{ backgroundColor: branding.topBarColor }} />
          <div className="flex flex-1">
            <div className="w-1/3 bg-[#09090b] border-r border-zinc-800 p-1.5 space-y-1">
              <div className="h-2 w-8 rounded bg-white/85" />
              <div className="h-1.5 w-full rounded bg-zinc-700" />
              <div className="h-1.5 w-3/4 rounded bg-zinc-800" />
            </div>
            <div className="flex-1 p-1.5 space-y-1.5">
              <div className="h-3 w-full rounded bg-[#18181b] border border-zinc-800" />
              <div className="h-5 w-full rounded bg-[#18181b] border border-zinc-800" />
            </div>
          </div>
        </div>
      ),
    },
  ];

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="flex items-start sm:items-center gap-3">
          <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl border border-indigo-200">
            <Palette size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-gray-900">Apariencia y Marca de la Plataforma</h2>
              {clientName && (
                <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  {clientName}
                </span>
              )}
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              Se guarda en el Setup de la empresa (igual que los IDs de conexión) para que todos sus usuarios reciban directamente el logotipo, el color superior y el modo de pantalla.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          {saving && (
            <span className="text-xs font-medium text-indigo-600">Guardando…</span>
          )}
          {notice && (
            <span
              className={`text-xs font-semibold px-2.5 py-1 rounded-md border ${
                notice.type === 'ok'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-red-50 text-red-700 border-red-200'
              }`}
            >
              {notice.text}
            </span>
          )}
          <button
            type="button"
            onClick={() => void resetBranding().then((r) => notify(r.ok ? 'ok' : 'err', r.ok ? 'Apariencia restablecida.' : r.error || 'Error'))}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-900 border border-gray-300 rounded-lg px-2.5 py-1.5 hover:bg-gray-50 cursor-pointer"
            title="Restaurar logotipo, color y modo por defecto"
          >
            <RotateCcw size={13} />
            <span>Restablecer</span>
          </button>
        </div>
      </div>

      {/* 1. Logo de empresa */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-3">
          <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider">
            1. Logotipo de cabecera
          </label>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="h-24 w-52 rounded-xl border border-gray-200 bg-white flex items-center justify-center p-2.5 overflow-hidden shadow-2xs"
                title="Vista previa en fondo claro"
              >
                {branding.logoDataUrl ? (
                  <img src={branding.logoDataUrl} alt="Logo claro" className="max-h-20 w-full object-contain object-center" />
                ) : (
                  <span className="text-[11px] text-gray-400 flex items-center gap-1">
                    <ImagePlus size={14} /> Por defecto
                  </span>
                )}
              </div>
              <div
                className="h-24 w-52 rounded-xl border border-zinc-700 bg-[#0b0b0c] flex items-center justify-center p-2.5 overflow-hidden shadow-2xs"
                title="Vista previa en barra negra"
              >
                {branding.logoDataUrl ? (
                  <img
                    src={branding.logoDataUrl}
                    alt="Logo oscuro"
                    className={`max-h-20 w-full object-contain object-center ${branding.logoInvertDark ? 'brightness-0 invert' : ''}`}
                  />
                ) : (
                  <span className="text-[11px] text-zinc-400 flex items-center gap-1">
                    <ImagePlus size={14} /> Barra negra
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/svg+xml,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  void handleFile(f);
                }}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg text-white shadow-sm cursor-pointer transition-opacity hover:opacity-90"
                style={{ backgroundColor: branding.topBarColor }}
              >
                <Upload size={14} />
                <span>{branding.logoDataUrl ? 'Cambiar logo' : 'Subir logo'}</span>
              </button>
              {branding.logoDataUrl && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleTrimExisting(false)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 cursor-pointer"
                    title="Recortar los márgenes blancos o vacíos alrededor del logo para que se vea más grande"
                  >
                    <Crop size={14} />
                    <span>Recortar márgenes</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTrimExisting(true)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 cursor-pointer"
                    title="Eliminar el fondo blanco exterior (ideal para JPG sobre Barra Negra / Noche)"
                  >
                    <Eraser size={14} />
                    <span>Quitar fondo blanco</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void applyPatch({ logoDataUrl: null }, 'Logotipo restaurado al original.')}
                    className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-2 rounded-lg border border-gray-300 text-gray-600 hover:text-red-600 hover:border-red-200 hover:bg-red-50 cursor-pointer"
                    title="Quitar logo personalizado"
                  >
                    <Trash2 size={14} />
                  </button>
                </>
              )}
            </div>

            {branding.logoDataUrl && (
              <div className="flex items-center gap-2 pt-0.5">
                <span className="text-[11px] font-semibold text-gray-600">Tamaño en cabecera:</span>
                <div className="inline-flex rounded-lg border border-gray-200 bg-slate-50 p-0.5 text-[11px] font-semibold">
                  {(
                    [
                      { id: 'md' as LogoSize, label: 'Normal' },
                      { id: 'lg' as LogoSize, label: 'Grande' },
                      { id: 'xl' as LogoSize, label: 'Extra grande' },
                    ] as const
                  ).map((sz) => {
                    const active = (branding.logoSize || 'lg') === sz.id;
                    return (
                      <button
                        key={sz.id}
                        type="button"
                        onClick={() => void applyPatch({ logoSize: sz.id }, `Tamaño del logo: ${sz.label}.`)}
                        className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                          active ? 'text-white shadow-2xs' : 'text-gray-600 hover:text-gray-900'
                        }`}
                        style={active ? { backgroundColor: branding.topBarColor } : undefined}
                      >
                        {sz.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-gray-600 cursor-pointer select-none pt-1">
            <input
              type="checkbox"
              checked={branding.logoInvertDark}
              onChange={(e) =>
                void applyPatch(
                  { logoInvertDark: e.target.checked },
                  e.target.checked ? 'Logo adaptado a blanco en barra oscura.' : 'Colores originales del logo restaurados.'
                )
              }
              className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>Convertir el logo a blanco sobre barra negra / modo noche (útil para logos con texto negro)</span>
          </label>
          <p className="text-[11px] text-gray-400">
            Formatos recomendados: PNG o SVG con fondo transparente. Se ajusta automáticamente para una carga instantánea.
          </p>
        </div>

        {/* 2. Color de la línea superior principal */}
        <div className="space-y-3">
          <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider">
            2. Color de la línea superior principal
          </label>
          <div className="rounded-lg border border-gray-200 overflow-hidden bg-gray-50">
            <div className="h-2.5 w-full transition-colors duration-200" style={{ backgroundColor: branding.topBarColor }} />
            <div className="px-3 py-2 text-[11px] text-gray-500 flex items-center justify-between">
              <span>Línea superior de pantalla y cabecera principal</span>
              <span className="font-mono font-semibold text-gray-700">{branding.topBarColor.toUpperCase()}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {COLOR_PRESETS.map((preset) => {
              const selected = branding.topBarColor.toLowerCase() === preset.hex.toLowerCase();
              return (
                <button
                  key={preset.hex}
                  type="button"
                  onClick={() => handleColorSelect(preset.hex)}
                  title={`${preset.label} (${preset.hex})`}
                  className={`w-7 h-7 rounded-full border-2 flex items-center justify-center transition-transform hover:scale-110 cursor-pointer ${
                    selected ? 'border-gray-900 scale-110 ring-2 ring-offset-1 ring-gray-400' : 'border-white shadow-sm'
                  }`}
                  style={{ backgroundColor: preset.hex }}
                >
                  {selected && <Check size={13} className="text-white drop-shadow" />}
                </button>
              );
            })}

            <div className="flex items-center gap-1.5 ml-1 pl-2 border-l border-gray-200">
              <input
                type="color"
                value={branding.topBarColor}
                onChange={(e) => handleColorSelect(e.target.value)}
                className="w-8 h-8 rounded cursor-pointer border border-gray-300 bg-transparent p-0.5"
                title="Elegir color personalizado"
              />
              <input
                type="text"
                value={hexInput}
                onChange={(e) => setHexInput(e.target.value)}
                onBlur={handleHexCommit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleHexCommit();
                  }
                }}
                maxLength={7}
                className="w-24 text-xs font-mono border border-gray-300 rounded-md px-2 py-1.5 text-gray-800 uppercase"
                placeholder="#4F46E5"
              />
            </div>
          </div>
        </div>
      </div>

      {/* 3. Modo Día / Barra Negra / Modo Noche */}
      <div className="space-y-3 pt-4 border-t border-gray-100">
        <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider">
          3. Modo de pantalla (Día / Barra negra / Noche)
        </label>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {themeOptions.map((opt) => {
            const active = branding.themeMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                onClick={() => void applyPatch({ themeMode: opt.mode }, `Modo «${opt.title}» activado.`)}
                className={`text-left rounded-xl border-2 p-3 space-y-2.5 transition-all cursor-pointer ${
                  active
                    ? 'border-indigo-600 bg-indigo-50/40 shadow-sm'
                    : 'border-gray-200 hover:border-gray-300 bg-white'
                }`}
                style={active ? { borderColor: branding.topBarColor } : undefined}
              >
                {opt.preview}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                    {opt.icon}
                    {opt.title}
                  </span>
                  {active && (
                    <span
                      className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full text-white"
                      style={{ backgroundColor: branding.topBarColor }}
                    >
                      <Check size={10} /> Activo
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-gray-500 leading-snug">{opt.desc}</p>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

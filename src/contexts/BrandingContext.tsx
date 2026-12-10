'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { BrandingSettings, LogoSize, ThemeMode } from '@/app/api/settings/branding/route';
import { getTrimmedDisplayLogo } from '@/lib/logoTrim';

export type { BrandingSettings, LogoSize, ThemeMode };

export const DEFAULT_BRANDING: BrandingSettings = {
  logoDataUrl: null,
  logoInvertDark: false,
  logoSize: 'lg',
  topBarColor: '#4f46e5',
  themeMode: 'day',
};

const STORAGE_KEY = 'app_branding_v1';

interface BrandingContextValue {
  branding: BrandingSettings;
  /** Versión recortada automáticamente sin márgenes vacíos para mostrar el logo grande y nítido. */
  displayLogoUrl: string | null;
  saving: boolean;
  loaded: boolean;
  clientName: string | null;
  updateBranding: (patch: Partial<BrandingSettings>) => Promise<{ ok: boolean; error?: string }>;
  resetBranding: () => Promise<{ ok: boolean; error?: string }>;
  refreshBranding: () => Promise<void>;
}

const BrandingContext = createContext<BrandingContextValue>({
  branding: DEFAULT_BRANDING,
  displayLogoUrl: null,
  saving: false,
  loaded: false,
  clientName: null,
  updateBranding: async () => ({ ok: false }),
  resetBranding: async () => ({ ok: false }),
  refreshBranding: async () => {},
});

function hexToRgb(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '79, 70, 229';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '79, 70, 229';
  return `${r}, ${g}, ${b}`;
}

function applyBrandingToDom(b: BrandingSettings) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = b.themeMode;
  root.style.setProperty('--brand-accent', b.topBarColor);
  root.style.setProperty('--brand-accent-rgb', hexToRgb(b.topBarColor));
}

export function BrandingProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [branding, setBranding] = useState<BrandingSettings>(DEFAULT_BRANDING);
  const [displayLogoUrl, setDisplayLogoUrl] = useState<string | null>(null);
  const [clientName, setClientName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  // Recorte automático en cliente de márgenes blancos/vacíos incluso para logotipos subidos anteriormente
  useEffect(() => {
    const raw = branding.logoDataUrl;
    if (!raw) {
      setDisplayLogoUrl(null);
      return;
    }
    let cancelled = false;
    setDisplayLogoUrl(raw);
    void getTrimmedDisplayLogo(raw).then((trimmed) => {
      if (!cancelled && trimmed) setDisplayLogoUrl(trimmed);
    });
    return () => {
      cancelled = true;
    };
  }, [branding.logoDataUrl]);

  const fetchServerBranding = useCallback(async () => {
    try {
      const res = await fetch('/api/settings/branding', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data?.ok || !data.branding) return;
      setClientName(data.clientName || null);

      // Si el servidor no tiene nada guardado todavía y el navegador sí tiene una marca local personalizada,
      // la promovemos automáticamente al almacén compartido del servidor para que el resto de usuarios la vean.
      if (data.hasStored === false) {
        try {
          const cached = localStorage.getItem(STORAGE_KEY);
          if (cached) {
            const parsed = JSON.parse(cached) as Partial<BrandingSettings>;
            if (parsed.logoDataUrl || (parsed.themeMode && parsed.themeMode !== 'day') || (parsed.topBarColor && parsed.topBarColor !== DEFAULT_BRANDING.topBarColor)) {
              const promoted: BrandingSettings = {
                logoDataUrl: typeof parsed.logoDataUrl === 'string' ? parsed.logoDataUrl : null,
                logoInvertDark: Boolean(parsed.logoInvertDark),
                logoSize: parsed.logoSize === 'md' || parsed.logoSize === 'xl' ? parsed.logoSize : 'lg',
                topBarColor:
                  typeof parsed.topBarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.topBarColor)
                    ? parsed.topBarColor
                    : DEFAULT_BRANDING.topBarColor,
                themeMode: parsed.themeMode === 'night' || parsed.themeMode === 'bam' ? parsed.themeMode : 'day',
              };
              void fetch('/api/settings/branding', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(promoted),
              }).catch(() => {});
              return;
            }
          }
        } catch {}
      }

      const next: BrandingSettings = {
        logoDataUrl: data.branding.logoDataUrl ?? null,
        logoInvertDark: Boolean(data.branding.logoInvertDark),
        logoSize: data.branding.logoSize === 'md' || data.branding.logoSize === 'xl' ? data.branding.logoSize : 'lg',
        topBarColor: data.branding.topBarColor || DEFAULT_BRANDING.topBarColor,
        themeMode: data.branding.themeMode === 'night' || data.branding.themeMode === 'bam' ? data.branding.themeMode : 'day',
      };
      setBranding(next);
      applyBrandingToDom(next);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {}
    } catch {
      // mantener estado actual
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    try {
      const cached = localStorage.getItem(STORAGE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as Partial<BrandingSettings>;
        const merged: BrandingSettings = {
          logoDataUrl: typeof parsed.logoDataUrl === 'string' ? parsed.logoDataUrl : null,
          logoInvertDark: Boolean(parsed.logoInvertDark),
          logoSize: parsed.logoSize === 'md' || parsed.logoSize === 'xl' ? parsed.logoSize : 'lg',
          topBarColor:
            typeof parsed.topBarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.topBarColor)
              ? parsed.topBarColor
              : DEFAULT_BRANDING.topBarColor,
          themeMode: parsed.themeMode === 'night' || parsed.themeMode === 'bam' ? parsed.themeMode : 'day',
        };
        setBranding(merged);
        applyBrandingToDom(merged);
      } else {
        applyBrandingToDom(DEFAULT_BRANDING);
      }
    } catch {
      applyBrandingToDom(DEFAULT_BRANDING);
    }
  }, []);

  // Reaplicar atributos de tema al DOM en cada cambio de ruta (evita inconsistencias entre vistas)
  useEffect(() => {
    applyBrandingToDom(branding);
  }, [branding, pathname]);

  // Sincronizar siempre con el servidor al cargar o tras iniciar sesión
  useEffect(() => {
    void fetchServerBranding();
  }, [pathname === '/login', fetchServerBranding]);

  const updateBranding = useCallback(
    async (patch: Partial<BrandingSettings>): Promise<{ ok: boolean; error?: string }> => {
      const optimistic: BrandingSettings = { ...branding, ...patch };
      setBranding(optimistic);
      applyBrandingToDom(optimistic);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(optimistic));
      } catch {}

      setSaving(true);
      try {
        const res = await fetch('/api/settings/branding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(optimistic),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) {
          return { ok: false, error: data?.error || 'No se pudo guardar la apariencia.' };
        }
        if (data.branding) {
          setBranding(data.branding);
          applyBrandingToDom(data.branding);
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(data.branding));
          } catch {}
        }
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Error de conexión al guardar.' };
      } finally {
        setSaving(false);
      }
    },
    [branding]
  );

  const resetBranding = useCallback(() => updateBranding(DEFAULT_BRANDING), [updateBranding]);

  return (
    <BrandingContext.Provider
      value={{ branding, displayLogoUrl, saving, loaded, clientName, updateBranding, resetBranding, refreshBranding: fetchServerBranding }}
    >
      {children}
    </BrandingContext.Provider>
  );
}

export function useBranding() {
  return useContext(BrandingContext);
}

'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { BrandingSettings, ThemeMode } from '@/app/api/settings/branding/route';

export type { BrandingSettings, ThemeMode };

export const DEFAULT_BRANDING: BrandingSettings = {
  logoDataUrl: null,
  logoInvertDark: false,
  topBarColor: '#4f46e5',
  themeMode: 'day',
};

const STORAGE_KEY = 'app_branding_v1';

interface BrandingContextValue {
  branding: BrandingSettings;
  saving: boolean;
  loaded: boolean;
  updateBranding: (patch: Partial<BrandingSettings>) => Promise<{ ok: boolean; error?: string }>;
  resetBranding: () => Promise<{ ok: boolean; error?: string }>;
}

const BrandingContext = createContext<BrandingContextValue>({
  branding: DEFAULT_BRANDING,
  saving: false,
  loaded: false,
  updateBranding: async () => ({ ok: false }),
  resetBranding: async () => ({ ok: false }),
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
  const [branding, setBranding] = useState<BrandingSettings>(DEFAULT_BRANDING);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    try {
      const cached = localStorage.getItem(STORAGE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as Partial<BrandingSettings>;
        const merged: BrandingSettings = {
          logoDataUrl: typeof parsed.logoDataUrl === 'string' ? parsed.logoDataUrl : null,
          logoInvertDark: Boolean(parsed.logoInvertDark),
          topBarColor: typeof parsed.topBarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.topBarColor) ? parsed.topBarColor : DEFAULT_BRANDING.topBarColor,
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

    let alive = true;
    fetch('/api/settings/branding', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!alive || !data?.ok || !data.branding) return;
        const next: BrandingSettings = {
          logoDataUrl: data.branding.logoDataUrl ?? null,
          logoInvertDark: Boolean(data.branding.logoInvertDark),
          topBarColor: data.branding.topBarColor || DEFAULT_BRANDING.topBarColor,
          themeMode: data.branding.themeMode === 'night' || data.branding.themeMode === 'bam' ? data.branding.themeMode : 'day',
        };
        setBranding(next);
        applyBrandingToDom(next);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {}
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoaded(true);
      });

    return () => {
      alive = false;
    };
  }, []);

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
    <BrandingContext.Provider value={{ branding, saving, loaded, updateBranding, resetBranding }}>
      {children}
    </BrandingContext.Provider>
  );
}

export function useBranding() {
  return useContext(BrandingContext);
}

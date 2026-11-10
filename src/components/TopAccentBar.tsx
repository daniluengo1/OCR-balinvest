'use client';

import { usePathname } from 'next/navigation';
import { useBranding } from '@/contexts/BrandingContext';

export default function TopAccentBar() {
  const pathname = usePathname();
  const { branding } = useBranding();

  if (pathname === '/login') return null;

  return (
    <div
      className="app-top-accent-bar w-full h-1.5 shrink-0 transition-colors duration-200 rpt-noprint"
      style={{ backgroundColor: branding.topBarColor }}
      aria-hidden="true"
    />
  );
}

import type { Metadata } from 'next';
import './globals.css';
import Sidebar from '@/components/Sidebar';
import TopAccentBar from '@/components/TopAccentBar';
import { CompanyProvider } from '@/contexts/CompanyContext';
import { BrandingProvider } from '@/contexts/BrandingContext';

export const metadata: Metadata = {
  title: 'Plataforma de Gestión Empresarial | Business Central',
  description: 'Gestión empresarial automatizada con OCR conectada a Microsoft Dynamics 365 Business Central',
};

const THEME_INIT_SCRIPT = `(function(){try{var s=localStorage.getItem('app_branding_v1');if(!s)return;var b=JSON.parse(s);if(b&&b.themeMode){document.documentElement.dataset.theme=b.themeMode;}if(b&&/^#[0-9a-fA-F]{6}$/.test(b.topBarColor||'')){document.documentElement.style.setProperty('--brand-accent',b.topBarColor);}}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="flex flex-col h-screen bg-slate-50 text-slate-900 overflow-hidden font-sans antialiased">
        <BrandingProvider>
          <CompanyProvider>
            <TopAccentBar />
            <div className="flex flex-1 min-h-0 overflow-hidden">
              <Sidebar />
              <main className="app-main flex-1 overflow-auto bg-slate-50">
                {children}
              </main>
            </div>
          </CompanyProvider>
        </BrandingProvider>
      </body>
    </html>
  );
}
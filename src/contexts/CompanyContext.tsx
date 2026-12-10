'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import { flushPending } from '@/app/_informe/pending';
import { useRouter } from 'next/navigation';
import { SIN_BC } from '@/lib/memoria/sin-bc';

export type CompanyItem = {
  id: string;
  name: string;
  displayName: string;
  subtenantId?: string;
  subtenantLabel?: string;
};

type CompanyContextType = {
  companies: CompanyItem[];
  selectedCompany: string;
  setSelectedCompany: (company: string) => void;
  refreshCompanies: () => Promise<void>;
  isLoading: boolean;
};

const CompanyContext = createContext<CompanyContextType | undefined>(undefined);

export function CompanyProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [companies, setCompanies] = useState<CompanyItem[]>([]);
  const [selectedCompany, setSelectedCompanyState] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isMounted, setIsMounted] = useState<boolean>(false);

  const fetchCompanies = async () => {
    try {
      setIsLoading(true);
      const res = await fetch('/api/bc-config');
      if (res.ok) {
        let data = await res.json();
        let list: CompanyItem[] = data.companies || [];

        // Si el servidor no tiene empresas conectadas (o aún no está guardado en el almacén compartido de la plataforma),
        // rehidratar/promover automáticamente desde localStorage para que todos los usuarios de la plataforma queden conectados.
        if ((list.length === 0 || (data.sharedSaved === false && data.persistence?.shared === true)) && typeof window !== 'undefined') {
          try {
            const raw = localStorage.getItem('bc_app_credentials');
            if (raw) {
              const creds = JSON.parse(raw);
              if (creds.clientSecret) {
                const rehydrated = await fetch('/api/bc-config', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    tenantId: creds.tenantId,
                    clientId: creds.clientId,
                    clientSecret: creds.clientSecret,
                    environment: creds.environment,
                  }),
                });
                if (rehydrated.ok) {
                  const reData = await rehydrated.json();
                  if (Array.isArray(reData.companies) && reData.companies.length > 0) {
                    data = reData;
                    list = reData.companies;
                  }
                }
              }
            }
          } catch {}
        }

        if (list.length > 0) {
          setCompanies(list);
          if (typeof window !== 'undefined') {
            try { localStorage.setItem('bc_companies_cache', JSON.stringify(list)); } catch {}
          }
        } else if (typeof window !== 'undefined') {
          try {
            const cached = localStorage.getItem('bc_companies_cache');
            if (cached) {
              const parsed = JSON.parse(cached);
              if (Array.isArray(parsed) && parsed.length > 0) {
                list = parsed;
                setCompanies(parsed);
              }
            }
          } catch {}
        }

        const stored = localStorage.getItem('empresa_activa');
        const defaultCompany = (data.config?.companyId && list.some(c => c.name === data.config.companyId))
          ? data.config.companyId
          : (list[0]?.name || '');

        let compToSelect = '';
        if (stored === SIN_BC) {
          // Empresa sin BC (Comptes Anuals desde Excel): se mantiene tal cual.
          setSelectedCompanyState(SIN_BC);
          document.cookie = `empresa_activa=${encodeURIComponent(SIN_BC)}; path=/; max-age=315360000`;
          return;
        }
        if (stored && list.some(c => c.name === stored)) {
          compToSelect = stored;
        } else if (defaultCompany) {
          compToSelect = defaultCompany;
        }

        if (compToSelect) {
          setSelectedCompanyState(compToSelect);
          localStorage.setItem('empresa_activa', compToSelect);
          document.cookie = `empresa_activa=${encodeURIComponent(compToSelect)}; path=/; max-age=315360000`;
          document.cookie = `craze_selected_company=${encodeURIComponent(compToSelect)}; path=/; max-age=315360000`;
          fetch('/api/company/active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ company: compToSelect }),
          }).catch(console.error);
        } else {
          setSelectedCompanyState('');
        }
      }
    } catch (e) {
      console.error('Error al cargar empresas de BC:', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    setIsMounted(true);
    if (typeof window !== 'undefined') {
      try {
        const cached = localStorage.getItem('bc_companies_cache');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setCompanies(parsed);
            setIsLoading(false);
          }
        }
        const stored = localStorage.getItem('empresa_activa');
        if (stored) setSelectedCompanyState(stored);
      } catch {}
    }
    fetchCompanies();
  }, []);

  const setSelectedCompany = (company: string) => {
    // Comptes Anuals: antes de cambiar se guarda lo último escrito en la empresa actual.
    flushPending()
      .catch(() => {})
      .then(() => applySelectedCompany(company));
  };

  const applySelectedCompany = (company: string) => {
    setSelectedCompanyState(company);
    localStorage.setItem('empresa_activa', company);
    document.cookie = `empresa_activa=${encodeURIComponent(company)}; path=/; max-age=31536000`;
    document.cookie = `craze_selected_company=${encodeURIComponent(company)}; path=/; max-age=31536000`;

    // Empresa sin BC: no es una empresa de Business Central, no se guarda en su configuración.
    if (company === SIN_BC) {
      router.refresh();
      return;
    }

    // Notificar y sincronizar inmediatamente con el backend y la base de datos
    fetch('/api/company/active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ company }),
    })
      .then(() => {
        router.refresh();
      })
      .catch(console.error);
  };

  if (!isMounted) {
    return null;
  }

  return (
    <CompanyContext.Provider
      value={{
        companies,
        selectedCompany,
        setSelectedCompany,
        refreshCompanies: fetchCompanies,
        isLoading,
      }}
    >
      {children}
    </CompanyContext.Provider>
  );
}

export function useCompany() {
  const context = useContext(CompanyContext);
  if (context === undefined) {
    throw new Error('useCompany must be used within a CompanyProvider');
  }
  return context;
}
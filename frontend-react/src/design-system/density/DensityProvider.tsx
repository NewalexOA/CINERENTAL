import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  DENSITY_STORAGE_KEY,
  DensityContext,
  type Density,
} from './context';

function isDensity(value: string | null): value is Density {
  return value === 'comfortable' || value === 'compact';
}

function readStoredDensity(): Density {
  try {
    const stored = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    return isDensity(stored) ? stored : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

interface DensityProviderProps {
  children: ReactNode;
}

export function DensityProvider({ children }: DensityProviderProps) {
  const [density, setDensityState] = useState<Density>(readStoredDensity);

  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== DENSITY_STORAGE_KEY) return;
      setDensityState(isDensity(event.newValue) ? event.newValue : 'comfortable');
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const setDensity = useCallback((next: Density) => {
    setDensityState(next);

    try {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, next);
    } catch {
      // Storage can be blocked; the density still applies for this page view.
    }
  }, []);

  const toggleDensity = useCallback(() => {
    setDensity(density === 'compact' ? 'comfortable' : 'compact');
  }, [density, setDensity]);

  const value = useMemo(
    () => ({ density, setDensity, toggleDensity }),
    [density, setDensity, toggleDensity],
  );

  return <DensityContext.Provider value={value}>{children}</DensityContext.Provider>;
}

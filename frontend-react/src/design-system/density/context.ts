import { createContext, useContext } from 'react';

export type Density = 'comfortable' | 'compact';

export const DENSITY_STORAGE_KEY = 'cinerental-density';

export interface DensityContextValue {
  density: Density;
  setDensity: (density: Density) => void;
  toggleDensity: () => void;
}

export const DensityContext = createContext<DensityContextValue | null>(null);

export function useDensity(): DensityContextValue {
  const context = useContext(DensityContext);

  if (!context) {
    throw new Error('useDensity must be used within DensityProvider');
  }

  return context;
}

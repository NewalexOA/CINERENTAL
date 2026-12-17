import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DENSITY_STORAGE_KEY, useDensity } from '../context';
import { DensityProvider } from '../DensityProvider';

function Probe() {
  const { density, toggleDensity } = useDensity();

  return (
    <div>
      <span data-testid="density">{density}</span>
      <button type="button" onClick={toggleDensity}>
        toggle
      </button>
    </div>
  );
}

describe('DensityProvider', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.density;
  });

  it('applies and persists the density', () => {
    render(
      <DensityProvider>
        <Probe />
      </DensityProvider>,
    );

    expect(screen.getByTestId('density')).toHaveTextContent('comfortable');
    expect(document.documentElement.dataset.density).toBe('comfortable');

    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));

    expect(screen.getByTestId('density')).toHaveTextContent('compact');
    expect(document.documentElement.dataset.density).toBe('compact');
    expect(window.localStorage.getItem(DENSITY_STORAGE_KEY)).toBe('compact');
  });
});

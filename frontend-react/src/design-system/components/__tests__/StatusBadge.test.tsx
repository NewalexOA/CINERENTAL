import { render, screen } from '@testing-library/react';
import { Check } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { StatusBadge } from '../StatusBadge';

describe('StatusBadge', () => {
  it('renders the label and exposes its tone', () => {
    render(<StatusBadge tone="success">Доступно</StatusBadge>);

    const badge = screen.getByText('Доступно');

    expect(badge).toHaveAttribute('data-tone', 'success');
    expect(badge).toHaveClass('bg-success-subtle');
  });

  it('renders no dot by default', () => {
    const { container } = render(<StatusBadge tone="danger">Сломано</StatusBadge>);

    expect(container.querySelector('span > span')).toBeNull();
  });

  it('renders the dot only when asked and hides it from assistive technology', () => {
    const { container } = render(
      <StatusBadge tone="danger" dot>
        Сломано
      </StatusBadge>,
    );

    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it('renders an icon instead of the dot when one is provided', () => {
    const { container } = render(
      <StatusBadge tone="info" icon={Check}>
        В аренде
      </StatusBadge>,
    );

    expect(container.querySelector('svg')).not.toBeNull();
  });
});

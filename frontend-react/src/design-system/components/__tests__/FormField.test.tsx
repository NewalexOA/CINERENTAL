import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Input } from '@/components/ui/input';
import { FormField } from '../FormField';

describe('FormField', () => {
  it('links the error to the control and marks it invalid', () => {
    render(
      <FormField label="Название" error="Укажите название" required>
        <Input />
      </FormField>,
    );

    const input = screen.getByLabelText(/Название/);
    const error = screen.getByText('Укажите название');
    const describedBy = input.getAttribute('aria-describedby');

    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(describedBy?.split(' ')).toContain(error.id);
  });

  it('keeps required and aria-invalid set on the control itself', () => {
    render(
      <FormField label="Код">
        <Input required aria-invalid="true" />
      </FormField>,
    );

    const input = screen.getByLabelText('Код');

    expect(input).toBeRequired();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('links the description when there is no error', () => {
    render(
      <FormField label="Серийный номер" description="Уникальный идентификатор">
        <Input />
      </FormField>,
    );

    const input = screen.getByLabelText('Серийный номер');
    const description = screen.getByText('Уникальный идентификатор');

    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(description.id);
  });
});

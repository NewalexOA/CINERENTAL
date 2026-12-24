import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaymentStatusChanger } from '../PaymentStatusChanger';
import { projectsService } from '../../../../services/projects';
import { ProjectPaymentStatus } from '../../../../types/project';

function renderControl(currentStatus = ProjectPaymentStatus.UNPAID) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <PaymentStatusChanger projectId={10} currentStatus={currentStatus} />
    </QueryClientProvider>,
  );
  return screen.getByRole('combobox');
}

/** Radix Select needs the pointer-capture methods jsdom does not implement. */
function openStatusSelect() {
  const trigger = screen.getByRole('combobox');
  if (!trigger.hasPointerCapture) trigger.hasPointerCapture = () => false;
  if (!trigger.releasePointerCapture) trigger.releasePointerCapture = () => undefined;
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
  return trigger;
}

function chooseStatus(label: string) {
  openStatusSelect();
  fireEvent.click(screen.getByRole('option', { name: label }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PaymentStatusChanger', () => {
  it('shows the select without a code field until another status is chosen', () => {
    renderControl();

    expect(screen.getByRole('combobox')).toHaveTextContent('Не оплачен');
    expect(screen.getByLabelText('Статус оплаты')).toBe(
      screen.getByRole('combobox'),
    );
    expect(screen.queryByText('Оплата:')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Код/)).not.toBeInTheDocument();
  });

  it('reveals the code field and marks the status as not saved', async () => {
    renderControl();

    chooseStatus('Оплачен');

    const code = await screen.findByLabelText(/Код/);
    expect(code).toHaveAttribute('inputmode', 'numeric');
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    expect(code).toHaveAccessibleDescription(/4 цифры/);
    expect(screen.getByText('не сохранён')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(code));
  });

  it('submits the chosen status with the four-digit code', async () => {
    const applySpy = vi
      .spyOn(projectsService, 'updatePaymentStatus')
      .mockResolvedValue({ payment_status: ProjectPaymentStatus.PAID } as never);
    renderControl();

    chooseStatus('Оплачен');
    const code = await screen.findByLabelText(/Код/);
    fireEvent.change(code, { target: { value: '1234' } });

    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(10, ProjectPaymentStatus.PAID, '1234'),
    );
    await waitFor(() => expect(screen.queryByLabelText(/Код/)).not.toBeInTheDocument());
    expect(screen.getByRole('combobox')).toHaveTextContent('Оплачен');
  });

  it('keeps the code field open and names the error on a wrong code', async () => {
    const error = new AxiosError('bad request');
    error.response = {
      headers: { 'x-error-type': 'CAPTCHA_ERROR' },
      data: {},
    } as never;
    vi.spyOn(projectsService, 'updatePaymentStatus').mockRejectedValue(error);
    renderControl();

    chooseStatus('Оплачен');
    const code = await screen.findByLabelText(/Код/);
    fireEvent.change(code, { target: { value: '0000' } });

    expect(await screen.findByText('Неверный код. Попробуйте снова.')).toBeInTheDocument();
    expect(code).toHaveAttribute('aria-invalid', 'true');
    expect(code).toHaveValue('');
    expect(screen.getByLabelText(/Код/)).toBeInTheDocument();
  });

  it('cancels the pending status on Escape', async () => {
    renderControl();

    chooseStatus('Оплачен');
    const code = await screen.findByLabelText(/Код/);
    fireEvent.keyDown(code, { key: 'Escape' });

    expect(screen.queryByLabelText(/Код/)).not.toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveTextContent('Не оплачен');
  });
});

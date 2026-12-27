import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { InlineEditableText } from '../InlineEditableText';

describe('InlineEditableText', () => {
  it('renders a subtle text-like trigger in view mode', () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <InlineEditableText
        value="Забрать утром"
        onSave={onSave}
        label="Заметки"
        multiline
        displayClassName="block w-full text-xs text-foreground"
        testId="notes"
      />,
    );

    const trigger = screen.getByTestId('notes');
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveTextContent('Забрать утром');
    expect(trigger).toHaveClass('focus-visible:ring-1', 'focus-visible:ring-ring/40');
    expect(trigger).not.toHaveClass('focus-visible:ring-2');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    rerender(
      <InlineEditableText
        value=""
        onSave={onSave}
        label="Заметки"
        emptyText="Добавить заметки"
        multiline
        displayClassName="block w-full text-xs text-foreground"
        testId="notes"
      />,
    );

    const emptyTrigger = screen.getByTestId('notes');
    expect(emptyTrigger).toHaveTextContent('Добавить заметки');
    expect(emptyTrigger).toHaveClass('text-muted-foreground');
  });

  it('edits multiline text inline without resize or a heavy focus ring', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <InlineEditableText
        value="Старые заметки"
        onSave={onSave}
        label="Заметки"
        placeholder="Заметки отгрузки"
        multiline
        displayClassName="block w-full text-xs text-foreground"
        inputClassName="min-h-[60px] w-full min-w-0 text-xs"
        testId="notes"
      />,
    );

    fireEvent.click(screen.getByTestId('notes'));
    const textarea = screen.getByLabelText('Заметки');

    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea).toHaveClass('resize-none', 'w-full', 'min-w-0', 'leading-relaxed');
    expect(textarea).toHaveClass('border-0', 'bg-transparent', 'px-0', 'py-0');
    expect(textarea).toHaveClass(
      'focus-visible:ring-1',
      'focus-visible:ring-ring/40',
      'focus-visible:ring-offset-0',
    );
    expect(textarea).not.toHaveClass('focus-visible:ring-2');
    expect(textarea).not.toHaveClass('focus-visible:ring-0');
    expect(textarea.parentElement).toHaveClass('flex', 'w-full', 'items-start');

    fireEvent.change(textarea, { target: { value: 'Новые заметки' } });
    fireEvent.blur(textarea);

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('Новые заметки'));
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('notes')).toHaveTextContent('Старые заметки');
  });

  it('cancels multiline editing on Escape without saving', () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <InlineEditableText
        value="Старые заметки"
        onSave={onSave}
        label="Заметки"
        multiline
        testId="notes"
      />,
    );

    fireEvent.click(screen.getByTestId('notes'));
    const textarea = screen.getByLabelText('Заметки');
    fireEvent.change(textarea, { target: { value: 'Черновик' } });
    fireEvent.keyDown(textarea, { key: 'Escape' });

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByTestId('notes')).toHaveTextContent('Старые заметки');
    expect(screen.queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();
  });

  it('edits single-line text inline and commits on Enter', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <InlineEditableText
        value="Отгрузка №1"
        onSave={onSave}
        label="Название отгрузки"
        inputClassName="h-7 w-56 max-w-full text-xs"
        testId="name"
      />,
    );

    fireEvent.click(screen.getByTestId('name'));
    const input = screen.getByLabelText('Название отгрузки');

    expect(input.tagName).toBe('INPUT');
    expect(input).toHaveClass('border-0', 'bg-transparent', 'px-0', 'py-0');
    expect(input).toHaveClass(
      'focus-visible:ring-1',
      'focus-visible:ring-ring/40',
      'focus-visible:ring-offset-0',
    );
    expect(input).not.toHaveClass('focus-visible:ring-0');
    expect(input).not.toHaveClass('focus-visible:ring-2');

    fireEvent.change(input, { target: { value: 'Отгрузка №2' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('Отгрузка №2'));
  });

  it('renders a disabled fallback without an edit tooltip or click-to-edit affordance', () => {
    render(
      <InlineEditableText
        value=""
        onSave={vi.fn()}
        label="Заметки"
        emptyText="—"
        disabled
        testId="notes"
      />,
    );

    const trigger = screen.getByTestId('notes');
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAccessibleName('Заметки');
    expect(screen.getByRole('button', { name: 'Заметки' })).toBe(trigger);
    expect(trigger).toHaveTextContent('—');
    expect(trigger).not.toHaveAttribute('title');
    expect(trigger).toHaveClass('cursor-default');
    expect(trigger).not.toHaveClass('cursor-text');
  });
});

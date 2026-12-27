import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { ShipmentInlineHeader } from '../ShipmentInlineHeader';

function StatefulHeader({
  onSaveNotes = vi.fn().mockResolvedValue(undefined),
}: {
  onSaveNotes?: (next: string) => Promise<void>;
}) {
  const [notes, setNotes] = useState('');
  const noop = vi.fn().mockResolvedValue(undefined);

  return (
    <ShipmentInlineHeader
      title="Добавить оборудование"
      projectName="Шахты"
      leftTestId="header-left"
      name={{ value: 'Отгрузка №1', onSave: noop }}
      contact={{
        open: false,
        onOpenChange: vi.fn(),
        clients: [],
        selectedId: null,
        onSelect: vi.fn(),
      }}
      period={{
        start: '2026-02-12',
        end: '2026-02-14',
        onSave: noop,
        validate: () => null,
      }}
      notes={{
        value: notes,
        onSave: async (next) => {
          await onSaveNotes(next);
          setNotes(next);
        },
      }}
    />
  );
}

describe('ShipmentInlineHeader', () => {
  it('splits the desktop header into 3fr left and 2fr notes columns', () => {
    render(<StatefulHeader />);

    const header = screen.getByTestId('shipment-editor-header');
    const grid = header.firstElementChild as HTMLElement;
    const left = screen.getByTestId('header-left');
    const notes = screen.getByTestId('shipment-header-notes');

    expect(grid).toHaveClass('grid', 'grid-cols-1', 'sm:grid-cols-[3fr_2fr]');
    expect(grid).toHaveClass('sm:gap-0');
    expect(grid.children).toHaveLength(2);
    expect(grid.children[0]).toBe(left);
    expect(grid.children[1]).toBe(notes);

    expect(left).toHaveClass('min-w-0');
    expect(notes).toHaveClass('min-w-0', 'border-t', 'pt-3', 'sm:border-l', 'sm:border-t-0', 'sm:pl-4', 'sm:pt-0');
    expect(notes).not.toHaveClass('sm:w-56');
    expect(notes).not.toHaveClass('lg:w-64');
    expect(left).not.toHaveClass('flex-1');
  });

  it('keeps notes inline-editable and saves on blur inside the notes column', async () => {
    const onSaveNotes = vi.fn().mockResolvedValue(undefined);
    render(<StatefulHeader onSaveNotes={onSaveNotes} />);

    const notes = screen.getByTestId('shipment-header-notes');
    const trigger = within(notes).getByTestId('shipment-notes');
    expect(trigger).toHaveTextContent('Добавить заметки');
    expect(trigger).toHaveClass('text-muted-foreground');
    expect(within(notes).queryByRole('textbox')).not.toBeInTheDocument();

    fireEvent.click(trigger);

    const textarea = within(notes).getByLabelText('Заметки');
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea).toHaveClass(
      'w-full',
      'min-w-0',
      'resize-none',
      'leading-relaxed',
      'border-0',
      'bg-transparent',
      'px-0',
      'py-0',
      'focus-visible:ring-1',
      'focus-visible:ring-ring/40',
      'focus-visible:ring-offset-0',
    );
    expect(textarea).not.toHaveClass('focus-visible:ring-0');
    expect(textarea).not.toHaveClass('focus-visible:ring-2');
    expect(textarea.parentElement).toHaveClass('flex', 'w-full');

    fireEvent.change(textarea, { target: { value: 'Забрать утром' } });
    fireEvent.blur(textarea);

    await waitFor(() => expect(onSaveNotes).toHaveBeenCalledWith('Забрать утром'));
    await waitFor(() =>
      expect(within(notes).getByTestId('shipment-notes')).toHaveTextContent(
        'Забрать утром',
      ),
    );
    expect(within(notes).queryByRole('textbox', { name: 'Заметки' })).not.toBeInTheDocument();
  });
});

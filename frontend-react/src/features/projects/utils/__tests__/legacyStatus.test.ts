import { beforeEach, describe, expect, it } from 'vitest';

// @ts-expect-error legacy ES module outside the TypeScript project
import { getStatusBadgeClass, getStatusColor, getStatusName } from '../../../../../../frontend/static/js/projects-common.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { getStatusClass, getStatusText } from '../../../../../../frontend/static/js/project/project-utils.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { createProjectRow } from '../../../../../../frontend/static/js/client-detail.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { renderCardView, renderTableView } from '../../../../../../frontend/static/js/projects-list.js';

describe('legacy project status helpers', () => {
  it('maps TAILS to «Хвосты» and the warning tone', () => {
    expect(getStatusName('TAILS')).toBe('Хвосты');
    expect(getStatusName('tails')).toBe('Хвосты');
    expect(getStatusColor('TAILS')).toBe('warning');
    expect(getStatusBadgeClass('TAILS')).toBe('bg-warning');
  });

  it('normalizes the status case in project-utils', () => {
    expect(getStatusText('TAILS')).toBe('Хвосты');
    expect(getStatusText('tails')).toBe('Хвосты');
    expect(getStatusClass('TAILS')).toBe('warning');
    expect(getStatusClass('tails')).toBe('warning');
  });

  it('renders «Хвосты» with warning classes in the legacy projects table', () => {
    document.body.innerHTML = '<table><tbody id="projectsList"></tbody></table>';
    renderTableView([
      {
        id: 1,
        name: 'Проект',
        client_name: 'Клиент',
        status: 'TAILS',
        payment_status: 'UNPAID',
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
      },
    ]);

    const html = document.getElementById('projectsList')!.innerHTML;
    expect(html).toContain('<span class="badge bg-warning">Хвосты</span>');
    expect(html).not.toContain('>TAILS<');
  });

  it('renders «Хвосты» with warning classes and the payment badge in the legacy projects card view', () => {
    document.body.innerHTML = `
      <div id="draftProjects">
        <div id="draftProjectsList"></div>
        <div id="emptyDraftMessage"></div>
      </div>
      <div id="activeProjects">
        <div id="activeProjectsList"></div>
        <div id="emptyActiveMessage"></div>
      </div>
      <div id="completedProjects">
        <div id="completedProjectsList"></div>
        <div id="emptyCompletedMessage"></div>
      </div>
      <div id="cancelledProjects">
        <div id="cancelledProjectsList"></div>
        <div id="emptyCancelledMessage"></div>
      </div>
      <div id="cardViewEmptyState"></div>
    `;
    renderCardView([
      {
        id: 1,
        name: 'Проект',
        client_name: 'Клиент',
        status: 'TAILS',
        payment_status: 'UNPAID',
        start_date: '2026-05-10T09:00:00Z',
        end_date: '2026-05-17T12:00:00Z',
      },
    ]);

    const html = document.getElementById('draftProjectsList')!.innerHTML;
    expect(html).toContain('<span class="badge bg-warning">Хвосты</span>');
    expect(html).not.toContain('>TAILS<');
    expect(html).toContain(
      '<span class="badge payment-status-badge payment-status-unpaid">Не оплачен</span>',
    );
    expect(
      document.getElementById('draftProjects')!.classList.contains('d-none'),
    ).toBe(false);
    expect(
      document.getElementById('emptyDraftMessage')!.classList.contains('d-none'),
    ).toBe(true);
  });

  it('renders «Хвосты» and warning color on the legacy client detail row', () => {
    const html = createProjectRow({
      id: 1,
      name: 'Проект',
      status: 'TAILS',
      start_date: new Date('2026-05-10T09:00:00Z'),
      end_date: new Date('2026-05-17T12:00:00Z'),
      equipment: [{ id: 1, name: 'Камера', quantity: 1 }],
    });

    expect(html).toContain('<span class="badge bg-warning">');
    expect(html).toContain('Хвосты');
    expect(html).not.toContain('>TAILS<');
  });
});

beforeEach(() => {
  document.body.innerHTML = '';
});

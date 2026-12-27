import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../../frontend/static/js/utils/api.js', () => ({
  api: { get: vi.fn(), patch: vi.fn() },
}));
vi.mock('../../../../../../frontend/static/js/utils/common.js', () => ({
  showToast: vi.fn(),
  formatDate: vi.fn((value: string) => value),
  formatDateTime: vi.fn((value: string) => value),
}));
vi.mock('../../../../../../frontend/static/js/project/equipment/ui.js', () => ({
  renderEquipmentSection: vi.fn(),
}));
vi.mock('../../../../../../frontend/static/js/project/project-form.js', () => ({
  initializeEditProjectModal: vi.fn(),
  fillEditProjectForm: vi.fn(),
  saveProjectChanges: vi.fn(),
}));
vi.mock('../../../../../../frontend/static/js/project/project-actions.js', () => ({
  updateProjectStatus: vi.fn(),
  deleteProject: vi.fn(),
}));
vi.mock('../../../../../../frontend/static/js/project/payment-status.js', () => ({
  initPaymentStatusChanger: vi.fn(),
}));

// @ts-expect-error legacy ES module outside the TypeScript project
import { api } from '../../../../../../frontend/static/js/utils/api.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { showToast } from '../../../../../../frontend/static/js/utils/common.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { initializeProjectDetails, renderProjectDetails } from '../../../../../../frontend/static/js/project/project-details.js';

interface LegacyProject {
  id: number;
  name: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  bookings?: unknown[];
  shipments?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

const STATUS_BADGES: Record<string, { className: string; text: string }> = {
  TAILS: { className: 'badge bg-warning fs-6', text: 'Хвосты' },
  ACTIVE: { className: 'badge bg-success fs-6', text: 'Активный' },
  COMPLETED: { className: 'badge bg-info fs-6', text: 'Завершенный' },
  CANCELLED: { className: 'badge bg-danger fs-6', text: 'Отмененный' },
};

function makeProject(overrides: Partial<LegacyProject> = {}): LegacyProject {
  return {
    id: 10,
    name: 'Проект',
    status: 'ACTIVE',
    start_date: null,
    end_date: null,
    shipments: [],
    ...overrides,
  };
}

function buildDetailsDom() {
  document.body.innerHTML = `
    <select id="projectStatus">
      <option value="TAILS">Хвосты</option>
      <option value="ACTIVE">Активный</option>
      <option value="COMPLETED">Завершен</option>
      <option value="CANCELLED">Отменен</option>
    </select>
    <input type="hidden" id="project-status" value="">
    <span id="project-status-badge"></span>
  `;
}

function completedOption(): HTMLOptionElement {
  return document.querySelector(
    '#projectStatus option[value="COMPLETED"]',
  ) as HTMLOptionElement;
}

function expectStatusBadge(status: string) {
  const badge = document.getElementById('project-status-badge') as HTMLElement;
  expect(badge.className).toBe(STATUS_BADGES[status].className);
  expect(badge.textContent).toBe(STATUS_BADGES[status].text);
  expect((document.getElementById('project-status') as HTMLInputElement).value).toBe(
    status,
  );
}

describe('legacy renderProjectDetails completion lock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildDetailsDom();
  });

  it.each([
    ['ACTIVE', 'BOOKED'],
    ['ACTIVE', 'ACTIVE'],
    ['ACTIVE', 'OVERDUE'],
    ['TAILS', 'BOOKED'],
    ['TAILS', 'ACTIVE'],
    ['TAILS', 'OVERDUE'],
  ])(
    'blocks COMPLETED for a %s project with a live %s shipment',
    (projectStatus, shipmentStatus) => {
      renderProjectDetails(
        makeProject({
          status: projectStatus,
          shipments: [{ id: 1, number: 1, status: shipmentStatus }],
        }),
      );

      const option = completedOption();
      expect(option.disabled).toBe(true);
      expect(option.title).toBe(
        'Нельзя завершить проект: есть незавершённые отгрузки',
      );
      expect(option.textContent).toBe(
        'Завершен — есть незавершённые отгрузки',
      );
      expectStatusBadge(projectStatus);
    },
  );

  it('keeps COMPLETED available for an already completed project with a live shipment', () => {
    renderProjectDetails(
      makeProject({
        status: 'COMPLETED',
        shipments: [{ id: 1, number: 1, status: 'ACTIVE' }],
      }),
    );

    const option = completedOption();
    expect(option.disabled).toBe(false);
    expect(option.title).toBe('');
    expect(option.textContent).toBe('Завершен');
    expect(option.selected).toBe(true);
    expectStatusBadge('COMPLETED');
  });

  it('does not block completion for closed, cancelled or deleted shipments', () => {
    renderProjectDetails(
      makeProject({
        status: 'ACTIVE',
        shipments: [
          { id: 1, number: 1, status: 'COMPLETED' },
          { id: 2, number: 2, status: 'CANCELLED' },
          {
            id: 3,
            number: 3,
            status: 'ACTIVE',
            deleted_at: '2026-05-10T09:00:00Z',
          },
        ],
      }),
    );

    const option = completedOption();
    expect(option.disabled).toBe(false);
    expect(option.title).toBe('');
    expect(option.textContent).toBe('Завершен');
    expectStatusBadge('ACTIVE');
  });

  it('does not block completion when the project has no shipments', () => {
    const option = completedOption();
    option.disabled = true;
    option.title = 'Прежнее состояние';

    renderProjectDetails(makeProject({ status: 'ACTIVE', shipments: [] }));

    expect(option.disabled).toBe(false);
    expect(option.title).toBe('');
    expect(option.textContent).toBe('Завершен');
  });

  it('keeps the previous COMPLETED lock when a PATCH response has no shipments field', () => {
    const option = completedOption();
    option.disabled = true;
    option.title = 'Прежнее состояние';

    const project = makeProject({ status: 'ACTIVE' });
    delete project.shipments;
    renderProjectDetails(project);

    expect(option.disabled).toBe(true);
    expect(option.title).toBe('Прежнее состояние');
  });

  it('keeps the COMPLETED lock after saving notes through the PATCH response without shipments', async () => {
    document.body.innerHTML = `
      <form id="notesForm"><textarea id="notes"></textarea></form>
      <select id="projectStatus">
        <option value="TAILS">Хвосты</option>
        <option value="ACTIVE">Активный</option>
        <option value="COMPLETED">Завершен</option>
        <option value="CANCELLED">Отменен</option>
      </select>
      <input type="hidden" id="project-status" value="ACTIVE">
      <span id="project-status-badge"></span>
    `;
    const liveProject = makeProject({
      id: 10,
      name: 'Проект с отгрузкой',
      status: 'ACTIVE',
      bookings: [],
      shipments: [{ id: 1, number: 1, status: 'ACTIVE' }],
    });
    const savedProject = {
      id: 10,
      name: 'Проект с отгрузкой',
      status: 'ACTIVE',
      notes: 'Новые заметки',
      bookings: [],
    };
    vi.mocked(api.get).mockResolvedValueOnce(liveProject);
    vi.mocked(api.patch).mockResolvedValueOnce(savedProject);

    initializeProjectDetails('10');
    await vi.waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/projects/10');
      expect(completedOption().disabled).toBe(true);
    });

    (document.getElementById('notes') as HTMLTextAreaElement).value =
      'Новые заметки';
    document
      .getElementById('notesForm')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/projects/10', {
        notes: 'Новые заметки',
      });
      expect(showToast).toHaveBeenCalledWith('Заметки сохранены', 'success');
    });

    const option = completedOption();
    expect(option.disabled).toBe(true);
    expect(option.title).toBe(
      'Нельзя завершить проект: есть незавершённые отгрузки',
    );
    expect(option.textContent).toBe(
      'Завершен — есть незавершённые отгрузки',
    );
    expectStatusBadge('ACTIVE');
    expect(
      (window as unknown as { projectData?: { shipments?: unknown[] } })
        .projectData?.shipments,
    ).toHaveLength(1);
    expect(
      (window as unknown as { projectData?: { notes?: string } }).projectData
        ?.notes,
    ).toBe('Новые заметки');
  });
});

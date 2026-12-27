import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../../frontend/static/js/utils/api.js', () => ({
  api: { patch: vi.fn(), get: vi.fn() },
}));
vi.mock('../../../../../../frontend/static/js/utils/common.js', () => ({
  showToast: vi.fn(),
}));
vi.mock('../../../../../../frontend/static/js/project/project-details.js', () => ({
  renderProjectDetails: vi.fn(),
  updateProjectData: vi.fn(),
}));

// @ts-expect-error legacy ES module outside the TypeScript project
import { api } from '../../../../../../frontend/static/js/utils/api.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { showToast } from '../../../../../../frontend/static/js/utils/common.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { updateProjectData } from '../../../../../../frontend/static/js/project/project-details.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { updateProjectStatus } from '../../../../../../frontend/static/js/project/project-actions.js';

function buildStatusDom() {
  document.body.innerHTML = `
    <input type="hidden" id="project-status" value="ACTIVE">
    <select id="projectStatus">
      <option value="TAILS">Хвосты</option>
      <option value="ACTIVE">Активный</option>
      <option value="COMPLETED" disabled selected>Завершен</option>
    </select>
  `;
}

describe('legacy updateProjectStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildStatusDom();
  });

  it('restores the confirmed status and refetches the project after a backend rejection', async () => {
    const errorMessage = 'Нельзя завершить проект: есть незавершённые отгрузки';
    const freshProject = {
      id: 10,
      status: 'ACTIVE',
      shipments: [{ id: 1, number: 1, status: 'ACTIVE' }],
    };
    vi.mocked(api.patch).mockRejectedValueOnce(new Error(errorMessage));
    vi.mocked(api.get).mockResolvedValueOnce(freshProject);

    await updateProjectStatus('10', 'COMPLETED');

    const select = document.getElementById('projectStatus') as HTMLSelectElement;
    expect(select.value).toBe('ACTIVE');
    expect(api.get).toHaveBeenCalledWith('/projects/10');
    expect(updateProjectData).toHaveBeenCalledWith(freshProject);
    expect(showToast).toHaveBeenCalledWith(errorMessage, 'danger');
  });

  it('keeps the rolled-back status when the refresh after a rejection fails', async () => {
    const errorMessage = 'Нельзя завершить проект: есть незавершённые отгрузки';
    vi.mocked(api.patch).mockRejectedValueOnce(new Error(errorMessage));
    vi.mocked(api.get).mockRejectedValueOnce(new Error('Сеть недоступна'));

    await updateProjectStatus('10', 'COMPLETED');

    const select = document.getElementById('projectStatus') as HTMLSelectElement;
    expect(select.value).toBe('ACTIVE');
    expect(updateProjectData).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(errorMessage, 'danger');
  });
});

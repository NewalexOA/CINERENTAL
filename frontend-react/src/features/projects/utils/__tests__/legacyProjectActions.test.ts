import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../../frontend/static/js/utils/api.js', () => ({
  api: { patch: vi.fn(), get: vi.fn() },
}));
vi.mock('../../../../../../frontend/static/js/utils/common.js', () => ({
  showToast: vi.fn(),
}));
vi.mock('../../../../../../frontend/static/js/project/project-details.js', () => ({
  renderProjectDetails: vi.fn(),
}));

// @ts-expect-error legacy ES module outside the TypeScript project
import { api } from '../../../../../../frontend/static/js/utils/api.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { showToast } from '../../../../../../frontend/static/js/utils/common.js';
// @ts-expect-error legacy ES module outside the TypeScript project
import { updateProjectStatus } from '../../../../../../frontend/static/js/project/project-actions.js';

describe('legacy updateProjectStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('restores the confirmed status in the select after a backend rejection', async () => {
    document.body.innerHTML = `
      <input type="hidden" id="project-status" value="ACTIVE">
      <select id="projectStatus">
        <option value="TAILS">Хвосты</option>
        <option value="ACTIVE">Активный</option>
        <option value="COMPLETED" disabled selected>Завершен</option>
      </select>
    `;
    const errorMessage = 'Нельзя завершить проект: есть незавершённые отгрузки';
    vi.mocked(api.patch).mockRejectedValueOnce(new Error(errorMessage));

    await updateProjectStatus('10', 'COMPLETED');

    const select = document.getElementById('projectStatus') as HTMLSelectElement;
    expect(select.value).toBe('ACTIVE');
    expect(showToast).toHaveBeenCalledWith(errorMessage, 'danger');
  });
});

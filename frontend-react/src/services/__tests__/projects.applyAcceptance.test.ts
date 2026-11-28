import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosResponse } from 'axios';

import api from '../../lib/axios';
import { projectsService, AcceptancePayload } from '../projects';
import { Project, ProjectStatus } from '../../types/project';

// The service imports the axios client's default export and calls `.post`.
vi.mock('../../lib/axios', () => ({
  default: { post: vi.fn() },
}));

const postMock = vi.mocked(api.post);

const PROJECT: Project = {
  id: 10,
  name: 'Проект',
  client_id: 1,
  start_date: '2026-05-10T09:00:00Z',
  end_date: '2026-05-17T12:00:00Z',
  status: ProjectStatus.ACTIVE,
  bookings: [],
};

describe('projectsService.applyAcceptance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('posts the acceptance payload to the project endpoint and returns the response body', async () => {
    postMock.mockResolvedValue({ data: PROJECT } as AxiosResponse<Project>);

    const payload: AcceptancePayload = {
      acceptance_date: '2026-05-17',
      accepted_booking_ids: [1, 2],
      reverted_booking_ids: [3],
    };

    const result = await projectsService.applyAcceptance(10, payload);

    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith('/projects/10/acceptance', {
      acceptance_date: '2026-05-17',
      accepted_booking_ids: [1, 2],
      reverted_booking_ids: [3],
    });
    expect(result).toBe(PROJECT);
  });
});

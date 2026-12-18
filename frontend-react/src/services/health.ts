import api from '../lib/axios';

export interface HealthResponse {
  status: string;
  version?: string;
}

export const healthService = {
  get: async (): Promise<HealthResponse> => {
    const response = await api.get<HealthResponse>('/health');
    return response.data;
  },
};

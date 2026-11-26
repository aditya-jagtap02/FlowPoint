import api from './api';

export const getDashboardSummaryRequest = async () => {
  const { data } = await api.get('/dashboard/summary');
  return data;
};

export const getAuditsRequest = async (params = {}) => {
  const cleanParams = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      cleanParams[key] = value;
    }
  }
  const { data } = await api.get('/audits', { params: cleanParams });
  return data;
};

export const getAuditDetailRequest = async (auditId) => {
  const { data } = await api.get(`/audits/${auditId}`);
  return data;
};

export const getAuditPagesRequest = async (auditId, params = {}) => {
  const cleanParams = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      cleanParams[key] = value;
    }
  }
  const { data } = await api.get(`/audits/${auditId}/pages`, { params: cleanParams });
  return data;
};

export const getWebsitesForFilterRequest = async () => {
  const { data } = await api.get('/websites', { params: { page: 1, limit: 50 } });
  return data;
};

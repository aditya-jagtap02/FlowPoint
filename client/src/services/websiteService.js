import api from './api';

export const getWebsitesRequest = async (params = {}) => {
  const cleanParams = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      cleanParams[key] = value;
    }
  }
  const { data } = await api.get('/websites', { params: cleanParams });
  return data;
};

export const getWebsiteByIdRequest = async (websiteId) => {
  const { data } = await api.get(`/websites/${websiteId}`);
  return data;
};

export const createWebsiteRequest = async ({ name, url }) => {
  const { data } = await api.post('/websites', { name, url });
  return data;
};

export const updateWebsiteRequest = async (websiteId, payload) => {
  const { data } = await api.patch(`/websites/${websiteId}`, payload);
  return data;
};

export const pauseWebsiteRequest = async (websiteId) => {
  const { data } = await api.patch(`/websites/${websiteId}/pause`);
  return data;
};

export const resumeWebsiteRequest = async (websiteId) => {
  const { data } = await api.patch(`/websites/${websiteId}/resume`);
  return data;
};

export const deleteWebsiteRequest = async (websiteId) => {
  const { data } = await api.delete(`/websites/${websiteId}`);
  return data;
};

export const triggerWebsiteAuditRequest = async (websiteId) => {
  const { data } = await api.post(`/websites/${websiteId}/audits`);
  return data;
};

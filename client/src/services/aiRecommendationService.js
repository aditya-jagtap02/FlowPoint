import api from './api';

export const getAuditRecommendationsRequest = async (auditId, { signal } = {}) => {
  const { data } = await api.get(`/audits/${auditId}/recommendations`, { signal });
  return data;
};

export const generateAuditRecommendationsRequest = async (
  auditId,
  { regenerate = false, signal } = {}
) => {
  const { data } = await api.post(
    `/audits/${auditId}/recommendations`,
    { regenerate: Boolean(regenerate) },
    { signal }
  );
  return data;
};

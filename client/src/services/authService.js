import api from './api';

export const registerRequest = async ({ name, email, password }) => {
  const { data } = await api.post('/auth/register', { name, email, password });
  return data;
};

export const loginRequest = async ({ email, password }) => {
  const { data } = await api.post('/auth/login', { email, password });
  return data;
};

export const refreshSessionRequest = async () => {
  const { data } = await api.post('/auth/refresh');
  return data;
};

export const logoutRequest = async () => {
  const { data } = await api.post('/auth/logout');
  return data;
};

export const forgotPasswordRequest = async ({ email }) => {
  const { data } = await api.post('/auth/forgot-password', { email });
  return data;
};

export const resetPasswordRequest = async ({ token, password }) => {
  const { data } = await api.post('/auth/reset-password', { token, password });
  return data;
};

export const getMeRequest = async () => {
  const { data } = await api.get('/auth/me');
  return data;
};

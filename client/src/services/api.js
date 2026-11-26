import axios from 'axios';

export const resolveApiBaseUrl = ({
  viteApiUrl = import.meta.env.VITE_API_URL,
  isProd = import.meta.env.PROD,
} = {}) => {
  const trimmed = typeof viteApiUrl === 'string' ? viteApiUrl.trim().replace(/\/+$/, '') : '';
  if (isProd && !trimmed) {
    throw new Error(
      'Missing required VITE_API_URL environment variable for production deployment.'
    );
  }
  if (!trimmed) {
    return 'http://localhost:5000/api';
  }
  // Backend routes are mounted strictly under /api, so bare origin URLs must preserve the /api prefix.
  return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
};

const API_BASE_URL = resolveApiBaseUrl();

const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  },
});

const AUTH_BYPASS_PATHS = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/auth/forgot-password',
  '/auth/reset-password',
];

export const isAxiosCancelError = (error) =>
  Boolean(
    axios.isCancel(error) ||
      error?.code === 'ERR_CANCELED' ||
      error?.name === 'CanceledError' ||
      error?.name === 'AbortError'
  );

export const normalizeApiError = (error) => {
  const status = error?.response?.status;
  const isCanceled = isAxiosCancelError(error);
  const code = error?.response?.data?.code || error?.code || (isCanceled ? 'ERR_CANCELED' : undefined);
  const message =
    error?.response?.data?.message || error?.message || 'An unexpected request error occurred';

  const normalizedError = new Error(message);
  normalizedError.status = status;
  if (code) {
    normalizedError.code = code;
  }
  if (isCanceled) {
    normalizedError.name = error?.name === 'AbortError' ? 'AbortError' : 'CanceledError';
    normalizedError.isCanceled = true;
  } else if (error?.name && error.name !== 'Error') {
    normalizedError.name = error.name;
  }
  return normalizedError;
};

let interceptorsConfigured = false;
let authHandlers = {
  getAccessToken: () => null,
  refreshAccessToken: async () => null,
  onAuthFailure: () => {},
};

export const configureAuthInterceptors = (handlers) => {
  authHandlers = handlers;

  if (interceptorsConfigured) {
    return;
  }
  interceptorsConfigured = true;

  api.interceptors.request.use((config) => {
    const token = authHandlers.getAccessToken();
    if (token && !config.headers.Authorization) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });

  api.interceptors.response.use(
    (response) => response,
    async (error) => {
      const originalRequest = error.config;
      const status = error.response?.status;
      const rawPath = (originalRequest?.url || '').split('?')[0];
      const requestPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      const shouldBypassRefresh = AUTH_BYPASS_PATHS.some(
        (path) => requestPath === path || requestPath.endsWith(path)
      );

      if (status === 401 && originalRequest && !originalRequest._retry && !shouldBypassRefresh) {
        originalRequest._retry = true;
        let newAccessToken = null;
        let refreshError = null;

        try {
          newAccessToken = await authHandlers.refreshAccessToken();
        } catch (err) {
          refreshError = err;
        }

        if (refreshError || !newAccessToken) {
          authHandlers.onAuthFailure();
          return Promise.reject(normalizeApiError(refreshError || error));
        }

        if (originalRequest.headers && typeof originalRequest.headers.set === 'function') {
          originalRequest.headers.set('Authorization', `Bearer ${newAccessToken}`);
        } else {
          originalRequest.headers = {
            ...(originalRequest.headers || {}),
            Authorization: `Bearer ${newAccessToken}`,
          };
        }

        // Return retried request outside refresh try/catch so retried 403/404/409/429/500/cancel
        // responses reject cleanly without wiping the newly refreshed session.
        return api(originalRequest);
      }

      return Promise.reject(normalizeApiError(error));
    }
  );
};

export const fetchHealthStatus = async () => {
  const { data } = await api.get('/health');
  return data;
};

export default api;

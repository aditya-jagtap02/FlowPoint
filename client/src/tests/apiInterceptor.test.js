import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';
import api, { configureAuthInterceptors, resolveApiBaseUrl } from '../services/api';

const makeAxiosResponse = (config, status, data = {}) => ({
  data,
  status,
  statusText: String(status),
  headers: {},
  config,
});

const makeAxiosHttpError = (config, status, data = {}, extra = {}) => {
  const err = new Error(extra.message || data.message || `Request failed with status ${status}`);
  err.name = extra.name || 'AxiosError';
  err.code = extra.code;
  err.config = config;
  err.response = makeAxiosResponse(config, status, data);
  return err;
};

describe('Axios 401 refresh interceptor & error normalization', () => {
  let originalAdapter;
  let currentToken;
  let onAuthFailureMock;

  beforeEach(() => {
    originalAdapter = api.defaults.adapter;
    currentToken = 'expired-token';
    onAuthFailureMock = vi.fn(() => {
      currentToken = null;
    });
  });

  afterEach(() => {
    api.defaults.adapter = originalAdapter;
    configureAuthInterceptors({
      getAccessToken: () => null,
      refreshAccessToken: async () => null,
      onAuthFailure: () => {},
    });
    vi.restoreAllMocks();
  });

  it('refreshes once on 401 and returns 200 without calling onAuthFailure', async () => {
    let attempts = 0;
    api.defaults.adapter = vi.fn(async (config) => {
      attempts += 1;
      if (attempts === 1) {
        throw makeAxiosHttpError(config, 401, { message: 'Access token expired' });
      }
      expect(config.headers.Authorization).toBe('Bearer fresh-token');
      expect(config.headers['X-Custom-Header']).toBe('preserved');
      expect(JSON.parse(config.data)).toEqual({ name: 'Site A' });
      return makeAxiosResponse(config, 200, { ok: true });
    });

    const refreshAccessToken = vi.fn(async () => {
      currentToken = 'fresh-token';
      return 'fresh-token';
    });

    configureAuthInterceptors({
      getAccessToken: () => currentToken,
      refreshAccessToken,
      onAuthFailure: onAuthFailureMock,
    });

    const res = await api.post(
      '/websites',
      { name: 'Site A' },
      { headers: { 'X-Custom-Header': 'preserved' } }
    );

    expect(res.data).toEqual({ ok: true });
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(onAuthFailureMock).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'FORBIDDEN_ACTION', 'Insufficient plan permissions'],
    [404, 'RESOURCE_NOT_FOUND', 'Website not found'],
    [409, 'AI_GENERATION_IN_PROGRESS', 'Generation already in progress'],
    [429, 'RATE_LIMIT_EXCEEDED', 'Too many requests'],
    [500, 'INTERNAL_ERROR', 'Unexpected server error'],
  ])(
    'preserves retried %i error (%s) after successful refresh without calling onAuthFailure',
    async (retryStatus, errorCode, errorMessage) => {
      let attempts = 0;
      api.defaults.adapter = vi.fn(async (config) => {
        attempts += 1;
        if (attempts === 1) {
          throw makeAxiosHttpError(config, 401, { message: 'Expired token' });
        }
        throw makeAxiosHttpError(config, retryStatus, {
          code: errorCode,
          message: errorMessage,
        });
      });

      const refreshAccessToken = vi.fn(async () => {
        currentToken = 'fresh-token';
        return 'fresh-token';
      });

      configureAuthInterceptors({
        getAccessToken: () => currentToken,
        refreshAccessToken,
        onAuthFailure: onAuthFailureMock,
      });

      await expect(api.get('/audits/audit-1/recommendations')).rejects.toMatchObject({
        status: retryStatus,
        code: errorCode,
        message: errorMessage,
        name: 'AxiosError',
      });

      expect(attempts).toBe(2);
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(onAuthFailureMock).not.toHaveBeenCalled();
      expect(currentToken).toBe('fresh-token');
    }
  );

  it('calls onAuthFailure when refresh returns null or throws', async () => {
    api.defaults.adapter = vi.fn(async (config) => {
      throw makeAxiosHttpError(config, 401, { message: 'Access token expired' });
    });

    const refreshReturningNull = vi.fn(async () => null);
    configureAuthInterceptors({
      getAccessToken: () => currentToken,
      refreshAccessToken: refreshReturningNull,
      onAuthFailure: onAuthFailureMock,
    });

    await expect(api.get('/audits')).rejects.toMatchObject({
      status: 401,
    });
    expect(onAuthFailureMock).toHaveBeenCalledTimes(1);

    onAuthFailureMock.mockClear();
    currentToken = 'expired-token';
    const refreshThrowing = vi.fn(async () => {
      throw Object.assign(new Error('Refresh token revoked'), { status: 401 });
    });
    configureAuthInterceptors({
      getAccessToken: () => currentToken,
      refreshAccessToken: refreshThrowing,
      onAuthFailure: onAuthFailureMock,
    });

    await expect(api.get('/audits')).rejects.toMatchObject({
      message: 'Refresh token revoked',
    });
    expect(onAuthFailureMock).toHaveBeenCalledTimes(1);
  });

  it('deduplicates simultaneous 401 refreshes via shared refresh promise', async () => {
    let activeSharedRefresh = null;
    let refreshInvocationCount = 0;

    api.defaults.adapter = vi.fn(async (config) => {
      if (config.headers.Authorization === 'Bearer expired-token') {
        throw makeAxiosHttpError(config, 401, { message: 'Expired' });
      }
      return makeAxiosResponse(config, 200, { url: config.url, ok: true });
    });

    const refreshAccessToken = vi.fn(async () => {
      if (!activeSharedRefresh) {
        refreshInvocationCount += 1;
        activeSharedRefresh = Promise.resolve().then(() => {
          currentToken = 'shared-new-token';
          activeSharedRefresh = null;
          return 'shared-new-token';
        });
      }
      return activeSharedRefresh;
    });

    configureAuthInterceptors({
      getAccessToken: () => currentToken,
      refreshAccessToken,
      onAuthFailure: onAuthFailureMock,
    });

    const [resA, resB] = await Promise.all([api.get('/audits'), api.get('/websites')]);
    expect(resA.data.ok).toBe(true);
    expect(resB.data.ok).toBe(true);
    expect(refreshInvocationCount).toBe(1);
    expect(onAuthFailureMock).not.toHaveBeenCalled();
  });

  it('prevents infinite 401 retry loops and does not refresh auth bypass paths', async () => {
    let persistent401Attempts = 0;
    api.defaults.adapter = vi.fn(async (config) => {
      persistent401Attempts += 1;
      throw makeAxiosHttpError(config, 401, { message: 'Still unauthorized' });
    });

    const refreshAccessToken = vi.fn(async () => 'new-token');
    configureAuthInterceptors({
      getAccessToken: () => currentToken,
      refreshAccessToken,
      onAuthFailure: onAuthFailureMock,
    });

    await expect(api.get('/websites')).rejects.toMatchObject({
      status: 401,
      message: 'Still unauthorized',
    });
    expect(persistent401Attempts).toBe(2);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);

    refreshAccessToken.mockClear();
    await expect(api.post('/auth/refresh')).rejects.toMatchObject({
      status: 401,
    });
    expect(refreshAccessToken).not.toHaveBeenCalled();
  });

  it('preserves cancellation metadata and signal on cancelled retried requests without clearing session', async () => {
    const controller = new AbortController();
    let attempts = 0;

    api.defaults.adapter = vi.fn(async (config) => {
      attempts += 1;
      if (attempts === 1) {
        throw makeAxiosHttpError(config, 401, { message: 'Expired' });
      }
      expect(config.signal).toBe(controller.signal);
      throw new axios.CanceledError('canceled');
    });

    const refreshAccessToken = vi.fn(async () => {
      currentToken = 'fresh-token';
      return 'fresh-token';
    });

    configureAuthInterceptors({
      getAccessToken: () => currentToken,
      refreshAccessToken,
      onAuthFailure: onAuthFailureMock,
    });

    await expect(
      api.get('/audits/audit-1/recommendations', { signal: controller.signal })
    ).rejects.toMatchObject({
      name: 'CanceledError',
      code: 'ERR_CANCELED',
      isCanceled: true,
    });

    expect(onAuthFailureMock).not.toHaveBeenCalled();
    expect(currentToken).toBe('fresh-token');
  });

  it('requires VITE_API_URL in production without localhost fallback and preserves /api prefix', () => {
    expect(() => resolveApiBaseUrl({ viteApiUrl: '', isProd: true })).toThrow(
      /VITE_API_URL/
    );
    expect(() => resolveApiBaseUrl({ viteApiUrl: '   ', isProd: true })).toThrow(
      /VITE_API_URL/
    );
    expect(
      resolveApiBaseUrl({ viteApiUrl: 'https://api.flowpilot.app/api/', isProd: true })
    ).toBe('https://api.flowpilot.app/api');
    expect(
      resolveApiBaseUrl({ viteApiUrl: 'https://api.flowpilot.app', isProd: true })
    ).toBe('https://api.flowpilot.app/api');
    expect(
      resolveApiBaseUrl({ viteApiUrl: 'https://api.flowpilot.app/', isProd: true })
    ).toBe('https://api.flowpilot.app/api');
    expect(resolveApiBaseUrl({ viteApiUrl: '/api/', isProd: true })).toBe('/api');
    expect(resolveApiBaseUrl({ viteApiUrl: '', isProd: false })).toBe(
      'http://localhost:5000/api'
    );
  });

  it('resolves login and refresh requests to /api/auth/* without losing /api to leading slashes', () => {
    const bareOriginClient = axios.create({
      baseURL: resolveApiBaseUrl({ viteApiUrl: 'https://api.flowpilot.app', isProd: true }),
      withCredentials: true,
    });
    const apiPrefixClient = axios.create({
      baseURL: resolveApiBaseUrl({ viteApiUrl: 'https://api.flowpilot.app/api/', isProd: true }),
      withCredentials: true,
    });

    expect(bareOriginClient.getUri({ url: '/auth/login' })).toBe(
      'https://api.flowpilot.app/api/auth/login'
    );
    expect(bareOriginClient.getUri({ url: '/auth/refresh' })).toBe(
      'https://api.flowpilot.app/api/auth/refresh'
    );
    expect(apiPrefixClient.getUri({ url: '/auth/login' })).toBe(
      'https://api.flowpilot.app/api/auth/login'
    );
    expect(apiPrefixClient.getUri({ url: '/auth/refresh' })).toBe(
      'https://api.flowpilot.app/api/auth/refresh'
    );
    expect(api.defaults.withCredentials).toBe(true);
    expect(api.defaults.headers['X-Requested-With']).toBe('XMLHttpRequest');
  });
});

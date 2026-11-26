import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthContext } from './authContextObject';
import { configureAuthInterceptors } from '../services/api';
import {
  forgotPasswordRequest,
  loginRequest,
  logoutRequest,
  refreshSessionRequest,
  registerRequest,
  resetPasswordRequest,
} from '../services/authService';

// Module-level single-flight promise prevents duplicate /refresh calls (including React StrictMode double mount).
let activeRefreshPromise = null;

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [accessToken, setAccessToken] = useState(null);
  const [isInitializing, setIsInitializing] = useState(true);

  const accessTokenRef = useRef(null);

  const applySession = useCallback((nextUser, nextToken) => {
    accessTokenRef.current = nextToken;
    setAccessToken(nextToken);
    setUser(nextUser);
  }, []);

  const clearSession = useCallback(() => {
    accessTokenRef.current = null;
    setAccessToken(null);
    setUser(null);
  }, []);

  const refreshSession = useCallback(async () => {
    if (!activeRefreshPromise) {
      activeRefreshPromise = refreshSessionRequest()
        .then((data) => {
          applySession(data.user, data.accessToken);
          return data.accessToken;
        })
        .catch(() => {
          clearSession();
          return null;
        })
        .finally(() => {
          activeRefreshPromise = null;
        });
    }
    return activeRefreshPromise;
  }, [applySession, clearSession]);

  configureAuthInterceptors({
    getAccessToken: () => accessTokenRef.current,
    refreshAccessToken: refreshSession,
    onAuthFailure: clearSession,
  });

  useEffect(() => {
    let isMounted = true;

    const restoreSession = async () => {
      await refreshSession();
      if (isMounted) {
        setIsInitializing(false);
      }
    };

    restoreSession();

    return () => {
      isMounted = false;
    };
  }, [refreshSession]);

  const register = useCallback(
    async ({ name, email, password }) => {
      const data = await registerRequest({ name, email, password });
      applySession(data.user, data.accessToken);
      return data.user;
    },
    [applySession]
  );

  const login = useCallback(
    async ({ email, password }) => {
      const data = await loginRequest({ email, password });
      applySession(data.user, data.accessToken);
      return data.user;
    },
    [applySession]
  );

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } finally {
      clearSession();
    }
  }, [clearSession]);

  const forgotPassword = useCallback(async ({ email }) => forgotPasswordRequest({ email }), []);

  const resetPassword = useCallback(
    async ({ token, password }) => resetPasswordRequest({ token, password }),
    []
  );

  const value = useMemo(
    () => ({
      user,
      accessToken,
      isAuthenticated: Boolean(user && accessToken),
      isInitializing,
      register,
      login,
      logout,
      refreshSession,
      forgotPassword,
      resetPassword,
    }),
    [
      user,
      accessToken,
      isInitializing,
      register,
      login,
      logout,
      refreshSession,
      forgotPassword,
      resetPassword,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

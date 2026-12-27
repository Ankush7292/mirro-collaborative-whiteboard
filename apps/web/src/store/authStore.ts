import { create } from 'zustand';
import { api, getStoredToken, setStoredToken, type AuthUser } from '../lib/api';

interface AuthState {
  token: string | null;
  user: AuthUser | null;
  loading: boolean;
  initialized: boolean;
  hydrate: (overrideToken?: string) => Promise<AuthUser | null>;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, name: string, password: string) => Promise<void>;
  logout: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: getStoredToken(),
  user: null,
  loading: false,
  initialized: false,

  async hydrate(overrideToken?: string) {
    const current = get();
    if (overrideToken) {
      setStoredToken(overrideToken, true);
      if (current.user && current.token === overrideToken && current.initialized) {
        return current.user;
      }
      set({ token: overrideToken });
    }
    const token = overrideToken ?? get().token ?? getStoredToken();
    if (!token) {
      set({ user: null, token: null, loading: false, initialized: true });
      return null;
    }
    if (!overrideToken && current.user && current.token === token && current.initialized) {
      return current.user;
    }

    set({ loading: true });
    try {
      const { user } = await api.me(token);
      set({ token, user, loading: false, initialized: true });
      return user;
    } catch {
      setStoredToken(null);
      set({ token: null, user: null, loading: false, initialized: true });
      return null;
    }
  },

  async login(email, password) {
    set({ loading: true });
    try {
      const { token, user } = await api.login({ email, password });
      setStoredToken(token, false);
      set({ token, user, loading: false, initialized: true });
    } catch (err) {
      set({ loading: false });
      throw err;
    }
  },

  async register(email, name, password) {
    set({ loading: true });
    try {
      const { token, user } = await api.register({ email, name, password });
      setStoredToken(token, false);
      set({ token, user, loading: false, initialized: true });
    } catch (err) {
      set({ loading: false });
      throw err;
    }
  },

  logout() {
    setStoredToken(null);
    set({ token: null, user: null, initialized: true });
  },
}));

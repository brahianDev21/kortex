// SPDX-License-Identifier: AGPL-3.0-or-later
// The single-user access token (SPEC §11.3). The operator copies it from the server console once; we keep
// it in localStorage so a reload stays signed in, and clear it the moment the backend rejects it.
import { create } from "zustand";

const STORAGE_KEY = "kortex.token";

interface AuthState {
  token: string | null;
  setToken: (token: string) => void;
  clearToken: () => void;
}

export const useAuth = create<AuthState>((set) => ({
  token: localStorage.getItem(STORAGE_KEY),
  setToken: (token) => {
    localStorage.setItem(STORAGE_KEY, token);
    set({ token });
  },
  clearToken: () => {
    localStorage.removeItem(STORAGE_KEY);
    set({ token: null });
  },
}));

import { createContext, useContext } from 'react';
import type { User } from './types';

export type AuthState = {
  user: User;
  setUser: (u: User | null) => void;
};

export const AuthContext = createContext<AuthState | null>(null);

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthContext');
  return ctx;
}

import type { Role } from '../../shared/domain.js';
import { get, setCsrf } from './api.js';

export interface Me {
  id: string;
  displayName: string;
  email: string | null;
  roles: Role[];
  employeeId: string | null;
  designation: string | null;
  department: string | null;
  location: string | null;
  managerName: string | null;
  timezone: string;
  themePreference: 'system' | 'light' | 'dark';
  teams: Array<{ id: string; name: string; isLead: boolean }>;
}

let me: Me | null = null;

export async function loadMe(): Promise<Me | null> {
  const r = await get<{ authenticated: boolean; csrfToken?: string; user?: Me }>('/api/v1/me');
  me = r.authenticated && r.user ? r.user : null;
  setCsrf(r.csrfToken ?? null);
  return me;
}

export const currentUser = () => me;
export const hasRole = (r: Role) => !!me?.roles.includes(r);
export const isStaff = () => hasRole('agent') || hasRole('admin');

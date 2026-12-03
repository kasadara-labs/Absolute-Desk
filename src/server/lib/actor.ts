import type { Queryable } from '../db/pool.js';
import type { Role } from '../../shared/domain.js';

export interface Actor {
  id: string;
  displayName: string;
  email: string | null;
  roles: ReadonlySet<Role>;
  teamIds: readonly string[];
  leadTeamIds: readonly string[];
  timezone: string | null;
  themePreference: string;
}

export const isAdmin = (a: Actor) => a.roles.has('admin');
export const isAgent = (a: Actor) => a.roles.has('agent');
export const isManager = (a: Actor) => a.roles.has('manager');
export const isStaff = (a: Actor) => isAdmin(a) || isAgent(a);

export async function loadActor(db: Queryable, userId: string): Promise<Actor | null> {
  const { rows } = await db.query<{
    id: string;
    display_name: string;
    email: string | null;
    is_active: boolean;
    timezone: string | null;
    theme_preference: string;
    roles: Role[];
    team_ids: string[];
    lead_team_ids: string[];
  }>(
    `SELECT u.id, u.display_name, u.email, u.is_active, u.timezone, u.theme_preference,
       coalesce(array(SELECT role_code FROM user_roles WHERE user_id = u.id), '{}') AS roles,
       coalesce(array(SELECT m.team_id FROM support_team_members m JOIN support_teams t ON t.id = m.team_id
                      WHERE m.user_id = u.id AND t.is_active), '{}') AS team_ids,
       coalesce(array(SELECT m.team_id FROM support_team_members m JOIN support_teams t ON t.id = m.team_id
                      WHERE m.user_id = u.id AND m.is_lead AND t.is_active), '{}') AS lead_team_ids
     FROM users u WHERE u.id = $1`,
    [userId],
  );
  const u = rows[0];
  if (!u || !u.is_active) return null;
  const roles = new Set<Role>(u.roles);
  roles.add('employee');
  // Team membership grants queue access only together with the agent role.
  const teamIds = roles.has('agent') ? u.team_ids : [];
  return {
    id: u.id,
    displayName: u.display_name,
    email: u.email,
    roles,
    teamIds,
    leadTeamIds: roles.has('agent') ? u.lead_team_ids : [],
    timezone: u.timezone,
    themePreference: u.theme_preference,
  };
}

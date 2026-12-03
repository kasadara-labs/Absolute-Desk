import { patch } from '../lib/api.js';
import { setThemePreference } from '../lib/branding.js';
import { setTimezone } from '../lib/format.js';
import type { RouteMatch } from '../lib/router.js';
import { currentUser } from '../lib/session.js';
import { buildForm, button, definitionList, notify, pageHeader, section, showError } from '../lib/ui.js';

const ZONES = ['Asia/Kolkata', 'UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Singapore', 'Asia/Dubai', 'Australia/Sydney'];

export function renderProfile(main: HTMLElement, _m: RouteMatch): void {
  const me = currentUser()!;
  main.append(pageHeader('Profile and preferences', 'Profile details come from your organization directory or your administrator.'));
  main.append(section('Profile', definitionList([
    ['Name', me.displayName], ['Email', me.email], ['Employee ID', me.employeeId], ['Designation', me.designation], ['Department', me.department],
    ['Location', me.location], ['Manager', me.managerName], ['Roles', me.roles.join(', ')], ['Support teams', me.teams.map((t) => t.name + (t.isLead ? ' (lead)' : '')).join(', ') || null],
  ])));
  const zones = ZONES.includes(me.timezone) ? ZONES : [me.timezone, ...ZONES];
  const form = buildForm([
    { kind: 'select', name: 'timezone', label: 'Time zone for dates and times', options: zones.map((z) => ({ value: z, label: z })), value: me.timezone },
    { kind: 'select', name: 'themePreference', label: 'Theme', options: [{ value: 'system', label: 'Follow system setting' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], value: me.themePreference },
  ]);
  main.append(section('Preferences', form.el, button('Save preferences', async () => {
    const v = form.values<{ timezone: string; themePreference: 'system' | 'light' | 'dark' }>();
    try {
      await patch('/api/v1/me/preferences', v);
      me.timezone = v.timezone;
      me.themePreference = v.themePreference;
      setTimezone(v.timezone);
      setThemePreference(v.themePreference);
      notify('Preferences saved.');
    } catch (err) {
      showError(err);
    }
  }, { variant: 'primary' })));
}

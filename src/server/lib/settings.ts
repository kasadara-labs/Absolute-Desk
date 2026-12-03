import type { Queryable } from '../db/pool.js';
import { DEFAULT_PRIORITY_MATRIX, type PriorityMatrix } from '../../shared/domain.js';

export interface WorkflowSettings {
  autoCloseDays: number;
  reopenWindowDays: number;
  approvalDueHours: number;
  approvalReminderHours: number;
  slaWarningPercent: number;
  feedbackEditDays: number;
}

export interface AttachmentSettings {
  maxFileBytes: number;
  maxFilesPerSubmission: number;
  allowedExtensions: string[];
}

export interface DisplaySettings {
  defaultTimezone: string;
}

export interface RetentionSettings {
  enabled: boolean;
  closedTicketRetentionDays: number | null;
  notificationRetentionDays: number;
}

export interface SettingsMap {
  priority_matrix: PriorityMatrix;
  workflow: WorkflowSettings;
  attachments: AttachmentSettings;
  display: DisplaySettings;
  retention: RetentionSettings;
}

export const SETTING_DEFAULTS: SettingsMap = {
  priority_matrix: DEFAULT_PRIORITY_MATRIX,
  workflow: { autoCloseDays: 5, reopenWindowDays: 7, approvalDueHours: 24, approvalReminderHours: 24, slaWarningPercent: 80, feedbackEditDays: 7 },
  attachments: { maxFileBytes: 10 * 1024 * 1024, maxFilesPerSubmission: 5, allowedExtensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'txt', 'log', 'csv', 'docx', 'xlsx', 'pptx'] },
  display: { defaultTimezone: 'Asia/Kolkata' },
  retention: { enabled: false, closedTicketRetentionDays: null, notificationRetentionDays: 180 },
};

export async function getSetting<K extends keyof SettingsMap>(db: Queryable, key: K): Promise<SettingsMap[K]> {
  const { rows } = await db.query<{ value: SettingsMap[K] }>('SELECT value FROM system_settings WHERE key = $1', [key]);
  const v = rows[0]?.value;
  if (!v) return SETTING_DEFAULTS[key];
  if (typeof v === 'object' && !Array.isArray(v) && key !== 'priority_matrix') return { ...SETTING_DEFAULTS[key], ...v } as SettingsMap[K];
  return v;
}

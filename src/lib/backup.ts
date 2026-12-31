import {
  DEFAULT_MAX_PERIODS,
  DEFAULT_SEMESTER_WEEKS,
  sanitizeCourses,
} from '@/types/timetable';
import type { TimetableProfile } from '@/state/timetable/profiles';
import { parseLocalDate, parseTimeToMinutes } from '@/lib/period-format';

export const BACKUP_SCHEMA_VERSION = 1 as const;
export const MAX_BACKUP_BYTES = 5 * 1024 * 1024; // 5 MB

export interface TimetableBackupNotifications {
  enabled: boolean;
  leadMinutes: number;
}

export interface TimetableBackupV1 {
  schemaVersion: typeof BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  profiles: TimetableProfile[];
  activeProfileId: string;
  periodTimes: Record<number, string>;
  periodDurations: Record<number, number>;
  notifications: TimetableBackupNotifications;
}

export interface BackupSerializeInput {
  profiles: TimetableProfile[];
  activeProfileId: string;
  periodTimes: Record<number, string>;
  periodDurations: Record<number, number>;
  notifications: TimetableBackupNotifications;
  exportedAt?: string;
}

export type BackupParseResult =
  | { ok: true; data: TimetableBackupV1 }
  | { ok: false; error: string };

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitizePeriodTimes(raw: unknown): Record<number, string> {
  const out: Record<number, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d+$/.test(key)) continue;
    const period = Number(key);
    if (period < 1 || period > 20) continue;
    if (typeof value !== 'string') continue;
    const mins = parseTimeToMinutes(value);
    if (mins === null) continue;
    const h = String(Math.floor(mins / 60)).padStart(2, '0');
    const m = String(mins % 60).padStart(2, '0');
    out[period] = `${h}:${m}`;
  }
  return out;
}

function sanitizePeriodDurations(raw: unknown): Record<number, number> {
  const out: Record<number, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d+$/.test(key)) continue;
    const period = Number(key);
    if (period < 1 || period > 20) continue;
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(num) || num < 1 || num > 240) continue;
    out[period] = num;
  }
  return out;
}

function sanitizeProfile(raw: unknown): TimetableProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== 'string' || !item.id.trim()) return null;
  if (typeof item.name !== 'string' || !item.name.trim()) return null;
  if (!Array.isArray(item.courses)) return null;

  const semesterStartDate =
    typeof item.semesterStartDate === 'string' && parseLocalDate(item.semesterStartDate) !== null
      ? item.semesterStartDate
      : undefined;

  const importedFileName =
    typeof item.importedFileName === 'string' && item.importedFileName.trim().length > 0
      ? item.importedFileName.slice(0, 255)
      : undefined;

  return {
    id: item.id.trim().slice(0, 100),
    name: item.name.trim().slice(0, 100),
    courses: sanitizeCourses(item.courses),
    importedFileName,
    semesterStartDate,
    semesterWeeks: clampInt(item.semesterWeeks, 1, 30, DEFAULT_SEMESTER_WEEKS),
    maxPeriods: clampInt(item.maxPeriods, 1, 20, DEFAULT_MAX_PERIODS),
  };
}

/**
 * Serialize local timetable data and preferences into a strictly whitelisted
 * v1 JSON backup. Credentials, tokens, and session cookies are NEVER included.
 */
export function serializeBackup(input: BackupSerializeInput): string {
  const cleanProfiles = input.profiles
    .map(profile => sanitizeProfile(profile))
    .filter((p): p is TimetableProfile => p !== null);

  const activeProfileId = cleanProfiles.some(p => p.id === input.activeProfileId)
    ? input.activeProfileId
    : (cleanProfiles[0]?.id ?? 'default');

  const payload: TimetableBackupV1 = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    profiles: cleanProfiles,
    activeProfileId,
    periodTimes: sanitizePeriodTimes(input.periodTimes),
    periodDurations: sanitizePeriodDurations(input.periodDurations),
    notifications: {
      enabled: Boolean(input.notifications.enabled),
      leadMinutes: clampInt(input.notifications.leadMinutes, 1, 180, 15),
    },
  };

  return JSON.stringify(payload, null, 2);
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 2;
}

/**
 * Parse and strictly validate a JSON backup file before restoring it.
 */
export function parseAndValidateBackup(rawText: string, reportedBytes?: number): BackupParseResult {
  if (reportedBytes !== undefined && reportedBytes > MAX_BACKUP_BYTES) {
    return { ok: false, error: `备份文件过大，最大支持 ${MAX_BACKUP_BYTES / 1024 / 1024} MB` };
  }
  if (!rawText || !rawText.trim()) {
    return { ok: false, error: '备份文件为空' };
  }
  if (utf8ByteLength(rawText) > MAX_BACKUP_BYTES) {
    return { ok: false, error: `备份文件超过 ${MAX_BACKUP_BYTES / 1024 / 1024} MB 限制` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: '备份文件不是有效的 JSON 格式' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '备份数据结构无效' };
  }

  const root = parsed as Record<string, unknown>;
  if (root.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的备份版本（仅支持 schemaVersion: ${BACKUP_SCHEMA_VERSION}）` };
  }

  if (!Array.isArray(root.profiles) || root.profiles.length === 0) {
    return { ok: false, error: '备份中不包含有效的课表数据' };
  }

  const profiles: TimetableProfile[] = [];
  const seenIds = new Set<string>();
  for (const item of root.profiles) {
    const clean = sanitizeProfile(item);
    if (!clean) continue;
    if (seenIds.has(clean.id)) continue;
    seenIds.add(clean.id);
    profiles.push(clean);
  }

  if (profiles.length === 0) {
    return { ok: false, error: '备份中的所有课表条目均无效' };
  }

  const rawActiveId = typeof root.activeProfileId === 'string' ? root.activeProfileId : '';
  const activeProfileId = profiles.some(p => p.id === rawActiveId) ? rawActiveId : profiles[0].id;

  const rawNotif =
    root.notifications && typeof root.notifications === 'object' && !Array.isArray(root.notifications)
      ? (root.notifications as Record<string, unknown>)
      : {};

  return {
    ok: true,
    data: {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: typeof root.exportedAt === 'string' ? root.exportedAt : new Date().toISOString(),
      profiles,
      activeProfileId,
      periodTimes: sanitizePeriodTimes(root.periodTimes),
      periodDurations: sanitizePeriodDurations(root.periodDurations),
      notifications: {
        enabled: typeof rawNotif.enabled === 'boolean' ? rawNotif.enabled : false,
        leadMinutes: clampInt(rawNotif.leadMinutes, 1, 180, 15),
      },
    },
  };
}

import {
  BACKUP_SCHEMA_VERSION,
  MAX_BACKUP_BYTES,
  parseAndValidateBackup,
  serializeBackup,
} from '@/lib/backup';
import { TimeSlot, WeekDay, type ScheduledCourse } from '@/types/timetable';
import type { TimetableProfile } from '@/state/timetable/profiles';

const SAMPLE_COURSE: ScheduledCourse = {
  id: 'c-1',
  name: '高等数学',
  day: WeekDay.MONDAY,
  timeSlot: TimeSlot.ONE_TWO,
  startPeriod: 1,
  endPeriod: 2,
  duration: 2,
  location: { address: '博学北楼A101' },
  teacher: { name: '张教授' },
  weekList: [1, 2, 3, 4],
  isOddEven: null,
  note: '带计算器',
  colorOverride: '#5BAE6E',
};

const SAMPLE_PROFILES: TimetableProfile[] = [
  {
    id: 'default',
    name: '主课表',
    courses: [SAMPLE_COURSE],
    importedFileName: 'fall.xlsx',
    semesterStartDate: '2026-09-07',
    semesterWeeks: 18,
    maxPeriods: 13,
  },
  {
    id: 'profile-2',
    name: '辅修课表',
    courses: [],
    semesterWeeks: 16,
    maxPeriods: 12,
  },
];

describe('backup serialization and validation', () => {
  it('round-trips profiles, course colors, notes, period schedule, and notification preferences', () => {
    const json = serializeBackup({
      profiles: SAMPLE_PROFILES,
      activeProfileId: 'default',
      periodTimes: { 1: '08:20', 2: '09:15' },
      periodDurations: { 1: 45, 2: 45 },
      notifications: { enabled: true, leadMinutes: 20 },
      exportedAt: '2026-09-01T00:00:00.000Z',
    });

    const result = parseAndValidateBackup(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(result.data.activeProfileId).toBe('default');
    expect(result.data.profiles).toHaveLength(2);
    expect(result.data.profiles[0].courses[0]).toMatchObject({
      name: '高等数学',
      note: '带计算器',
      colorOverride: '#5BAE6E',
    });
    expect(result.data.periodTimes).toEqual({ 1: '08:20', 2: '09:15' });
    expect(result.data.periodDurations).toEqual({ 1: 45, 2: 45 });
    expect(result.data.notifications).toEqual({ enabled: true, leadMinutes: 20 });
  });

  it('never exports credential or unknown extra fields', () => {
    const pollutedProfile = {
      ...SAMPLE_PROFILES[0],
      password: 'secret-password',
      cookie: 'JSESSIONID=123',
      token: 'bearer-xyz',
    } as unknown as TimetableProfile;

    const json = serializeBackup({
      profiles: [pollutedProfile],
      activeProfileId: 'default',
      periodTimes: { 1: '08:00' },
      periodDurations: { 1: 45 },
      notifications: { enabled: false, leadMinutes: 15 },
    });

    expect(json).not.toContain('secret-password');
    expect(json).not.toContain('JSESSIONID');
    expect(json).not.toContain('bearer-xyz');
  });

  it('rejects corrupt JSON, wrong schemaVersion, empty profiles, and oversized payloads', () => {
    expect(parseAndValidateBackup('{not json').ok).toBe(false);
    expect(parseAndValidateBackup('').ok).toBe(false);
    expect(parseAndValidateBackup(JSON.stringify({ schemaVersion: 99, profiles: SAMPLE_PROFILES })).ok).toBe(false);
    expect(parseAndValidateBackup(JSON.stringify({ schemaVersion: 1, profiles: [] })).ok).toBe(false);
    expect(parseAndValidateBackup('{}', MAX_BACKUP_BYTES + 1).ok).toBe(false);
  });

  it('filters invalid period times, invalid dates, and extra fields on restore', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      activeProfileId: 'missing-id',
      credentials: { username: 'u', password: 'p' },
      profiles: [
        {
          id: 'p1',
          name: '测试课表',
          courses: [SAMPLE_COURSE, { invalid: true }],
          semesterStartDate: '2026-02-30', // invalid calendar date -> dropped
          semesterWeeks: 999, // clamped to 30
          maxPeriods: 50, // clamped to 20
        },
      ],
      periodTimes: { 1: '08:00', 2: '99:99', 99: '10:00' },
      periodDurations: { 1: 45, 2: -5, 3: 500 },
      notifications: { enabled: true, leadMinutes: 999 },
    });

    const result = parseAndValidateBackup(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.activeProfileId).toBe('p1');
    expect(result.data.profiles[0].courses).toHaveLength(1);
    expect(result.data.profiles[0].semesterStartDate).toBeUndefined();
    expect(result.data.profiles[0].semesterWeeks).toBe(30);
    expect(result.data.profiles[0].maxPeriods).toBe(20);
    expect(result.data.periodTimes).toEqual({ 1: '08:00' });
    expect(result.data.periodDurations).toEqual({ 1: 45 });
    expect(result.data.notifications).toEqual({ enabled: true, leadMinutes: 180 });
    expect((result.data as unknown as Record<string, unknown>).credentials).toBeUndefined();
  });
});

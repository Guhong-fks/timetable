/**
 * Period-schedule defaults and date/formatting helpers for the timetable UI.
 *
 * Pure functions shared by the grid, schedule screens and tests. The default
 * period rule here (08:00 + (N-1)*50, 45 min each) is the SAME rule used by
 * src/lib/notifications.ts and the native widget.
 */
import { DEFAULT_MAX_PERIODS, periodsArray, WEEK_DAYS } from '@/types/timetable';

/** Default start time of the Nth period, in minutes from 00:00. */
function defaultPeriodStartMinutes(period: number): number {
  return 8 * 60 + (period - 1) * (45 + 5);
}

export function createDefaultPeriodTimes(maxPeriods: number = DEFAULT_MAX_PERIODS): Record<number, string> {
  return periodsArray(maxPeriods).reduce<Record<number, string>>((times, period) => {
    times[period] = formatMinutes(defaultPeriodStartMinutes(period));
    return times;
  }, {});
}

export function createDefaultPeriodDurations(maxPeriods: number = DEFAULT_MAX_PERIODS): Record<number, number> {
  return periodsArray(maxPeriods).reduce<Record<number, number>>((durations, period) => {
    durations[period] = 45;
    return durations;
  }, {});
}

export function formatMinutes(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60) % 24;
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export function formatPeriodRange(startTime: string | undefined, duration: number): string {
  // Defensive: periodTimes is keyed 1..DEFAULT_MAX_PERIODS. A course with a
  // larger endPeriod (should be clamped upstream) must not crash the grid.
  if (!startTime) return '';
  const [hours, minutes] = startTime.split(':').map(Number);
  const endTime = formatMinutes(hours * 60 + minutes + duration);
  return `${startTime}\n${endTime}`;
}

export function formatPeriodTimeRange(start: number, end: number, periodTimes: Record<number, string>, periodDurations: Record<number, number>): string {
  const startTime = periodTimes[start];
  const lessonCount = end - start + 1;
  const duration = Array.from({ length: lessonCount }, (_, index) => periodDurations[start + index] ?? 45).reduce((total, minutes) => total + minutes, 0) + (lessonCount - 1) * 5;
  return `(第${start}-${end}节 ${formatPeriodRange(startTime, duration)})`;
}

/**
 * Render a course's week info for the detail modal. Replaces the old
 * "周次模式" full/specific toggle — the v4 shape carries the concrete
 * weekList plus an optional odd/even marker, so we can show:
 *   - "全周" when the list covers [1..N] contiguously with N≥18
 *   - "单周 [1, 3, 5, ...]" / "双周 [2, 4, ...]" when marker present
 *   - "指定周: 1-8, 10-16" (range form) when no marker and not full
 */
export function formatWeekDisplay(
  weekList: number[],
  isOddEven: 'odd' | 'even' | null | undefined,
): string {
  if (!weekList || weekList.length === 0) return '未指定';

  // "Full" heuristic: contiguous from 1 and length ≥ 18.
  const isFullSemester =
    weekList[0] === 1 &&
    weekList.every((w, i) => i === 0 || w === weekList[i - 1] + 1) &&
    weekList.length >= 18;

  if (isFullSemester) return '全周';
  if (isOddEven === 'odd') return `单周 ${weekList.join(', ')}`;
  if (isOddEven === 'even') return `双周 ${weekList.join(', ')}`;

  // Compress runs to range form for readability: 1,2,3,5,7,8 → "1-3, 5, 7-8".
  const parts: string[] = [];
  let i = 0;
  while (i < weekList.length) {
    const start = weekList[i];
    let end = start;
    let j = i + 1;
    while (j < weekList.length && weekList[j] === end + 1) {
      end = weekList[j];
      j++;
    }
    parts.push(start === end ? `${start}` : `${start}-${end}`);
    i = j;
  }
  return `指定周: ${parts.join(', ')}`;
}

export function parseLocalDate(value: string): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) || date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[3]) ? null : startOfLocalDay(date);
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Local calendar date key `YYYY-MM-DD` for day-boundary comparison. */
export function formatLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Compute the 1-based current week clamped to [1, semesterWeeks].
 * Returns `null` when `semesterStartDate` is missing or invalid.
 */
export function computeCurrentWeek(
  semesterStartDate: string | undefined,
  semesterWeeks: number,
  now: Date = new Date(),
): number | null {
  if (!semesterStartDate) return null;
  const start = parseLocalDate(semesterStartDate);
  if (!start) return null;
  const today = startOfLocalDay(now);
  const elapsedDays = Math.floor((today.getTime() - start.getTime()) / 86400000);
  return Math.min(Math.max(Math.floor(elapsedDays / 7) + 1, 1), semesterWeeks);
}

export function formatDayDate(startDate: string, week: number, day: typeof WEEK_DAYS[number]): string {
  const start = parseLocalDate(startDate);
  if (!start) return '';
  const dayIndex = WEEK_DAYS.indexOf(day);
  const date = new Date(start);
  date.setDate(start.getDate() + (week - 1) * 7 + dayIndex);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function formatMonth(startDate: string, week: number): string {
  const start = parseLocalDate(startDate);
  if (!start) return '';
  const date = new Date(start);
  date.setDate(start.getDate() + (week - 1) * 7);
  return `${date.getMonth() + 1}月`;
}

const CN_WEEKDAYS_MONDAY_FIRST = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

/** Return local Monday of the week containing `date` (Mon..Sun week). */
export function getMondayOfDate(date: Date = new Date()): Date {
  const dayStart = startOfLocalDay(date);
  const mondayOffset = (dayStart.getDay() + 6) % 7;
  return new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() - mondayOffset);
}

/** ISO `YYYY-MM-DD` of the current week's Monday. */
export function getCurrentWeekMondayIso(now: Date = new Date()): string {
  return formatLocalDateKey(getMondayOfDate(now));
}

/** Inspect an ISO date string to check whether it falls on Monday and suggest the aligned Monday. */
export function inspectSemesterStartDate(isoDate: string): {
  isMonday: boolean;
  weekdayLabel: string;
  mondayIso: string;
} | null {
  const date = parseLocalDate(isoDate);
  if (!date) return null;
  const mondayOffset = (date.getDay() + 6) % 7;
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - mondayOffset);
  return {
    isMonday: mondayOffset === 0,
    weekdayLabel: CN_WEEKDAYS_MONDAY_FIRST[mondayOffset],
    mondayIso: formatLocalDateKey(monday),
  };
}

/** Parse `"HH:MM"` (00:00..23:59) to minutes since midnight; returns null if invalid. */
export function parseTimeToMinutes(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

/**
 * Cascade period start times & durations from `basePeriod` through `maxPeriods`
 * using a fixed lesson duration and break interval. Earlier periods (< basePeriod)
 * are preserved from `currentTimes` / `currentDurations`.
 */
export function cascadePeriodTimes(
  basePeriod: number,
  startTime: string,
  duration: number,
  breakMinutes: number,
  maxPeriods: number,
  currentTimes: Record<number, string> = {},
  currentDurations: Record<number, number> = {},
): { periodTimes: Record<number, string>; periodDurations: Record<number, number> } {
  const startMin = parseTimeToMinutes(startTime);
  const clampedMax = Math.max(1, Math.min(20, Math.round(maxPeriods)));
  const periodTimes: Record<number, string> = {
    ...createDefaultPeriodTimes(Math.max(clampedMax, 20)),
    ...currentTimes,
  };
  const periodDurations: Record<number, number> = {
    ...createDefaultPeriodDurations(Math.max(clampedMax, 20)),
    ...currentDurations,
  };
  if (
    startMin === null ||
    !Number.isInteger(basePeriod) ||
    basePeriod < 1 ||
    basePeriod > clampedMax ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    duration > 240 ||
    !Number.isInteger(breakMinutes) ||
    breakMinutes < 0 ||
    breakMinutes > 180
  ) {
    return { periodTimes, periodDurations };
  }

  let cursor = startMin;
  for (let p = basePeriod; p <= clampedMax; p++) {
    periodTimes[p] = formatMinutes(cursor);
    periodDurations[p] = duration;
    cursor += duration + breakMinutes;
  }
  return { periodTimes, periodDurations };
}

export interface PeriodSchedulePreset {
  id: string;
  name: string;
  description: string;
  duration: number;
  times: Record<number, string>;
}

/** Built-in reference schedules (users can apply then fine-tune any period). */
export const PERIOD_SCHEDULE_PRESETS: readonly PeriodSchedulePreset[] = [
  {
    id: 'standard-45',
    name: '标准 45 分钟',
    description: '08:00 起，每节 45 分钟，课间 5 分钟（参考模板）',
    duration: 45,
    times: createDefaultPeriodTimes(20),
  },
  {
    id: 'standard-50',
    name: '标准 50 分钟',
    description: '08:00 起，每节 50 分钟，含午休与晚课间隔（参考模板）',
    duration: 50,
    times: {
      1: '08:00', 2: '08:55', 3: '10:00', 4: '10:55',
      5: '14:00', 6: '14:55', 7: '16:00', 8: '16:55',
      9: '19:00', 10: '19:55', 11: '20:50', 12: '21:45', 13: '22:40',
    },
  },
  {
    id: 'ahu-ref',
    name: '安徽大学参考作息',
    description: '08:20 起，每节 45 分钟，上午/下午/晚间分段（参考模板）',
    duration: 45,
    times: {
      1: '08:20', 2: '09:15', 3: '10:20', 4: '11:15',
      5: '14:00', 6: '14:55', 7: '15:50', 8: '16:45',
      9: '19:00', 10: '19:55', 11: '20:50', 12: '21:45', 13: '22:40',
    },
  },
];

export function buildPresetSchedule(
  presetId: string,
  maxPeriods: number = 20,
): { periodTimes: Record<number, string>; periodDurations: Record<number, number> } | null {
  const preset = PERIOD_SCHEDULE_PRESETS.find(item => item.id === presetId);
  if (!preset) return null;
  const total = Math.max(20, Math.round(maxPeriods));
  const periodTimes: Record<number, string> = {};
  const periodDurations: Record<number, number> = {};
  let lastMin = parseTimeToMinutes(preset.times[1]) ?? 8 * 60;
  for (let p = 1; p <= total; p++) {
    const explicit = preset.times[p];
    if (explicit) {
      periodTimes[p] = explicit;
      lastMin = parseTimeToMinutes(explicit) ?? lastMin;
    } else {
      lastMin += preset.duration + 10;
      periodTimes[p] = formatMinutes(lastMin);
    }
    periodDurations[p] = preset.duration;
  }
  return { periodTimes, periodDurations };
}

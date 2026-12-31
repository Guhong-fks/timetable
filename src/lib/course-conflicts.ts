import { periodsArray, type ScheduledCourse, type WeekDay } from '@/types/timetable';

export interface CourseConflict {
  courseId: string;
  courseName: string;
  overlapWeeks: number[];
  startPeriod: number;
  endPeriod: number;
}

export function buildQuickWeeks(preset: 'all' | 'odd' | 'even' | 'clear', semesterWeeks: number): number[] {
  if (preset === 'clear') return [];
  const all = periodsArray(semesterWeeks);
  if (preset === 'all') return all;
  if (preset === 'odd') return all.filter(w => w % 2 === 1);
  return all.filter(w => w % 2 === 0);
}

export function formatCompactWeeks(weeks: number[]): string {
  if (weeks.length === 0) return '';
  const sorted = [...weeks].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i];
    let end = start;
    let j = i + 1;
    while (j < sorted.length && sorted[j] === end + 1) {
      end = sorted[j];
      j++;
    }
    parts.push(start === end ? `${start}` : `${start}-${end}`);
    i = j;
  }
  return parts.join(', ');
}

export function findCourseConflicts(
  candidate: { day: WeekDay; startPeriod: number; endPeriod: number; weekList: number[] },
  existingCourses: ScheduledCourse[],
  excludeId?: string,
): CourseConflict[] {
  if (
    !Number.isInteger(candidate.startPeriod) ||
    !Number.isInteger(candidate.endPeriod) ||
    candidate.startPeriod < 1 ||
    candidate.endPeriod < candidate.startPeriod ||
    candidate.weekList.length === 0
  ) {
    return [];
  }
  const weekSet = new Set(candidate.weekList);
  const conflicts: CourseConflict[] = [];
  for (const existing of existingCourses) {
    if (excludeId && existing.id === excludeId) continue;
    if (existing.day !== candidate.day) continue;
    const periodsOverlap =
      candidate.startPeriod <= existing.endPeriod &&
      candidate.endPeriod >= existing.startPeriod;
    if (!periodsOverlap) continue;
    const overlapWeeks = existing.weekList
      .filter(w => weekSet.has(w))
      .sort((a, b) => a - b);
    if (overlapWeeks.length === 0) continue;
    conflicts.push({
      courseId: existing.id,
      courseName: existing.name,
      overlapWeeks,
      startPeriod: existing.startPeriod,
      endPeriod: existing.endPeriod,
    });
  }
  return conflicts;
}

import { buildWidgetTimeText, toWidgetCourses, writeWidgetData, type WidgetCourseData } from '@/lib/widget-data';
import { TimeSlot, WeekDay, type ScheduledCourse } from '@/types/timetable';

const mockSetWidgetData = jest.fn();

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-constants', () => ({ expoConfig: { android: { package: 'com.fksguh.coursetableapp' } } }));
jest.mock('@/lib/storage', () => ({ getStoredValue: jest.fn().mockResolvedValue(null) }));
jest.mock('@bittingz/expo-widgets', () => ({ setWidgetData: mockSetWidgetData }));

const makeCourse = (id: string, weekList: number[], colorOverride?: string): WidgetCourseData => ({
  id,
  name: id,
  day: 'Monday',
  timeSlot: '1-2',
  startPeriod: 1,
  endPeriod: 2,
  location: { address: '' },
  teacher: { name: '' },
  weekList,
  ...(colorOverride ? { colorOverride } : {}),
});

describe('writeWidgetData', () => {
  beforeEach(() => mockSetWidgetData.mockClear());

  it('formats course clock time from the configured period schedule', () => {
    expect(buildWidgetTimeText(
      makeCourse('test', [1]),
      { '1': '08:30', '2': '09:20' },
      { '2': 45 },
    )).toBe('08:30-10:05');
  });

  it('persists all semester courses including colorOverride so the native widget can sync custom colors', async () => {
    const courses = [
      makeCourse('week-one', [1], '#5BAE6E'),
      makeCourse('week-two', [2]),
    ];

    await writeWidgetData(courses, 1, '2026-09-07');

    expect(mockSetWidgetData).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(mockSetWidgetData.mock.calls[0][0] as string);
    expect(payload.currentWeek).toBe(1);
    expect(payload.courses.map((course: WidgetCourseData) => course.id)).toEqual([
      'week-one',
      'week-two',
    ]);
    expect(payload.courses[0].timeText).toBe('08:00-09:35');
    expect(payload.courses[0].colorOverride).toBe('#5BAE6E');
    expect(payload.courses[1].colorOverride).toBeUndefined();
  });

  it('toWidgetCourses maps ScheduledCourse and preserves colorOverride only when present', () => {
    const source: ScheduledCourse[] = [
      {
        id: 'c1',
        name: '高等数学',
        day: WeekDay.MONDAY,
        timeSlot: TimeSlot.ONE_TWO,
        startPeriod: 1,
        endPeriod: 2,
        duration: 2,
        location: { address: '教101' },
        teacher: { name: '张老师' },
        weekList: [1, 2],
        colorOverride: '#D96A9C',
      },
      {
        id: 'c2',
        name: '大学物理',
        day: WeekDay.TUESDAY,
        timeSlot: TimeSlot.THREE_FOUR,
        startPeriod: 3,
        endPeriod: 4,
        duration: 2,
        location: { address: '教202' },
        teacher: { name: '李老师' },
        weekList: [1, 2],
      },
    ];

    const mapped = toWidgetCourses(source);
    expect(mapped[0].colorOverride).toBe('#D96A9C');
    expect('colorOverride' in mapped[1]).toBe(false);
  });
});

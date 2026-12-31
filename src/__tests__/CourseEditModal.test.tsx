import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Text, TextInput } from 'react-native';
import {
  buildQuickWeeks,
  CourseEditModal,
  findCourseConflicts,
} from '@/components/CourseEditModal';
import { sanitizeCourses, TimeSlot, WeekDay, type ScheduledCourse } from '@/types/timetable';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn().mockResolvedValue(null),
  setItem: jest.fn().mockResolvedValue(undefined),
  removeItem: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/hooks/use-theme', () => ({
  useTheme: () => ({
    background: '#F7F8F6',
    backgroundElement: '#E8EFEC',
    backgroundSelected: '#D7E7E0',
    text: '#14202B',
    textSecondary: '#61706A',
  }),
}));

const BASE_COURSE: ScheduledCourse = {
  id: 'course-1',
  name: '高等数学',
  day: WeekDay.MONDAY,
  timeSlot: TimeSlot.ONE_TWO,
  startPeriod: 1,
  endPeriod: 2,
  duration: 2,
  location: { address: '逸夫楼101' },
  teacher: { name: '张老师' },
  weekList: [1, 2, 3, 4],
};

const OTHER_COURSE: ScheduledCourse = {
  id: 'course-2',
  name: '大学物理',
  day: WeekDay.WEDNESDAY,
  timeSlot: TimeSlot.ONE_TWO,
  startPeriod: 1,
  endPeriod: 2,
  duration: 2,
  location: { address: '理化楼202' },
  teacher: { name: '李老师' },
  weekList: [1, 2, 5],
};

function findByAccessibilityLabel(renderer: TestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll((node) => node.props.accessibilityLabel === label)[0];
}

function allText(renderer: TestRenderer.ReactTestRenderer): string {
  return renderer.root.findAllByType(Text)
    .map((node) => {
      const c = node.props.children;
      return Array.isArray(c) ? c.join('') : String(c ?? '');
    })
    .join(' ');
}

describe('CourseEditModal helpers', () => {
  it('buildQuickWeeks generates all / odd / even / clear correctly', () => {
    expect(buildQuickWeeks('all', 6)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(buildQuickWeeks('odd', 6)).toEqual([1, 3, 5]);
    expect(buildQuickWeeks('even', 6)).toEqual([2, 4, 6]);
    expect(buildQuickWeeks('clear', 6)).toEqual([]);
  });

  it('findCourseConflicts detects overlapping day, periods, and weeks while excluding self', () => {
    const conflicts = findCourseConflicts(
      { day: WeekDay.WEDNESDAY, startPeriod: 2, endPeriod: 3, weekList: [2, 3, 5] },
      [BASE_COURSE, OTHER_COURSE],
      BASE_COURSE.id,
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      courseId: 'course-2',
      courseName: '大学物理',
      overlapWeeks: [2, 5],
    });

    // No overlap when weeks are disjoint
    const noWeekConflict = findCourseConflicts(
      { day: WeekDay.WEDNESDAY, startPeriod: 1, endPeriod: 2, weekList: [3, 4] },
      [OTHER_COURSE],
    );
    expect(noWeekConflict).toHaveLength(0);

    // Excludes self when editing
    const selfOnly = findCourseConflicts(
      { day: WeekDay.MONDAY, startPeriod: 1, endPeriod: 2, weekList: [1, 2] },
      [BASE_COURSE],
      BASE_COURSE.id,
    );
    expect(selfOnly).toHaveLength(0);
  });

  it('sanitizeCourses preserves period 14 when maxPeriods is raised above 13', () => {
    const clean = sanitizeCourses([{
      ...BASE_COURSE,
      startPeriod: 14,
      endPeriod: 14,
      duration: 1,
    }]);
    expect(clean[0].startPeriod).toBe(14);
    expect(clean[0].endPeriod).toBe(14);
  });
});

describe('CourseEditModal UI behavior', () => {
  it('supports changing day, quick week selection, and dynamic maxPeriods up to 14', () => {
    const onUpdate = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;

    act(() => {
      renderer = TestRenderer.create(
        <CourseEditModal
          course={BASE_COURSE}
          semesterWeeks={6}
          maxPeriods={14}
          existingCourses={[BASE_COURSE, OTHER_COURSE]}
          onUpdate={onUpdate}
          onClose={jest.fn()}
        />,
      );
    });

    // Change weekday to Wednesday (triggers conflict warning with OTHER_COURSE)
    act(() => { findByAccessibilityLabel(renderer, '周三').props.onPress(); });
    expect(allText(renderer)).toContain('检测到 1 处时间冲突');
    expect(allText(renderer)).toContain('大学物理');

    // Quick select odd weeks
    act(() => { findByAccessibilityLabel(renderer, '快捷选周-单周').props.onPress(); });

    // Set start and end periods to 14 (allowed since maxPeriods=14)
    const inputs = renderer.root.findAllByType(TextInput);
    const startInput = inputs.find((i) => i.props.accessibilityLabel === '开始节次')!;
    const endInput = inputs.find((i) => i.props.accessibilityLabel === '结束节次')!;
    act(() => {
      startInput.props.onChangeText('14');
      endInput.props.onChangeText('14');
    });

    act(() => { findByAccessibilityLabel(renderer, '保存课程信息').props.onPress(); });

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][0]).toMatchObject({
      day: WeekDay.WEDNESDAY,
      startPeriod: 14,
      endPeriod: 14,
      weekList: [1, 3, 5],
    });
  });

  it('validates against dynamic maxPeriods and displays dynamic error message', () => {
    const onUpdate = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;

    act(() => {
      renderer = TestRenderer.create(
        <CourseEditModal
          course={BASE_COURSE}
          semesterWeeks={6}
          maxPeriods={14}
          onUpdate={onUpdate}
          onClose={jest.fn()}
        />,
      );
    });

    const endInput = renderer.root.findAllByType(TextInput).find((i) => i.props.accessibilityLabel === '结束节次')!;
    act(() => { endInput.props.onChangeText('15'); });
    act(() => { findByAccessibilityLabel(renderer, '保存课程信息').props.onPress(); });

    expect(onUpdate).not.toHaveBeenCalled();
    expect(allText(renderer)).toContain('节次需为 1-14 的整数');
  });

  it('shows batch recolor option when color changes on multi-session course', () => {
    const onUpdate = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;

    act(() => {
      renderer = TestRenderer.create(
        <CourseEditModal
          course={BASE_COURSE}
          semesterWeeks={6}
          sameNameCount={3}
          onUpdate={onUpdate}
          onClose={jest.fn()}
        />,
      );
    });

    act(() => { findByAccessibilityLabel(renderer, '选择颜色 #5BAE6E').props.onPress(); });
    const batchCheckbox = findByAccessibilityLabel(renderer, '同时应用到全部 3 节同名课程');
    expect(batchCheckbox).toBeDefined();
    act(() => { batchCheckbox.props.onPress(); });

    act(() => { findByAccessibilityLabel(renderer, '保存课程信息').props.onPress(); });
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ colorOverride: '#5BAE6E' }),
      { applyColorToSameName: true },
    );
  });
});

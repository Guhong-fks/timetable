import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Text, TextInput } from 'react-native';
import { ImportPreview } from '@/components/ImportPreview';
import { WeekDay, TimeSlot, type ScheduledCourse } from '@/types/timetable';
import type { ReportWarning } from '@/lib/reporting/types';

jest.mock('@/hooks/use-theme', () => ({
  useTheme: () => ({
    background: '#ffffff',
    backgroundElement: '#f2f3f5',
    backgroundSelected: '#4A90D9',
    text: '#1a2333',
    textSecondary: '#666666',
  }),
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

const COURSE: ScheduledCourse = {
  id: 'course-1',
  name: '高等数学',
  day: WeekDay.MONDAY,
  timeSlot: TimeSlot.ONE_TWO,
  startPeriod: 1,
  endPeriod: 2,
  duration: 2,
  location: { address: '逸夫楼101' },
  teacher: { name: '张老师' },
  weekList: [1, 2, 3],
};

function textContent(renderer: TestRenderer.ReactTestRenderer): string {
  return renderer.root.findAllByType(Text)
    .map((node) => {
      const children = node.props.children;
      return Array.isArray(children) ? children.join('') : String(children ?? '');
    })
    .join(' ');
}

function findClickableByText(renderer: TestRenderer.ReactTestRenderer, needle: string) {
  const clickables = renderer.root.findAll((n) => typeof n.props.onPress === 'function');
  return clickables.find((node) =>
    node.findAllByType(Text).some((t) => {
      const c = t.props.children;
      const str = Array.isArray(c) ? c.join('') : String(c ?? '');
      return str.includes(needle);
    }),
  );
}

describe('ImportPreview diagnostics & import targets', () => {
  it('shows row-level parser warnings before the user commits the import', () => {
    const reportWarning: ReportWarning = {
      category: 'cell',
      severity: 'warning',
      message: 'CSV 第 3 行：星期必须是 1-7',
      at: 0,
    };
    let renderer!: TestRenderer.ReactTestRenderer;

    act(() => {
      renderer = TestRenderer.create(
        <ImportPreview
          courses={[COURSE]}
          report={{ warnings: [reportWarning], suggestions: [] }}
          fileName="WakeUp.csv"
          activeProfileName="主课表"
          onCommit={jest.fn()}
          onCancel={jest.fn()}
        />,
      );
    });

    expect(textContent(renderer)).toContain('CSV 第 3 行：星期必须是 1-7');
    expect(textContent(renderer)).toContain('解析报告含 1 条提示');
    expect(textContent(renderer)).toContain('覆盖当前课表（主课表）');
  });

  it('commits with replace mode by default', () => {
    const onCommit = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;

    act(() => {
      renderer = TestRenderer.create(
        <ImportPreview
          courses={[COURSE]}
          report={{ warnings: [], suggestions: [] }}
          fileName="2026秋季课表.xlsx"
          activeProfileName="主课表"
          onCommit={onCommit}
          onCancel={jest.fn()}
        />,
      );
    });

    const commitBtn = findClickableByText(renderer, '导入 1 门课程');
    expect(commitBtn).toBeDefined();
    act(() => { commitBtn!.props.onPress(); });

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][0]).toHaveLength(1);
    expect(onCommit.mock.calls[0][1]).toEqual({ mode: 'replace' });
  });

  it('commits with create mode and custom profile name when selected', () => {
    const onCommit = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;

    act(() => {
      renderer = TestRenderer.create(
        <ImportPreview
          courses={[COURSE]}
          report={{ warnings: [], suggestions: [] }}
          fileName="2026秋季课表.xlsx"
          activeProfileName="主课表"
          onCommit={onCommit}
          onCancel={jest.fn()}
        />,
      );
    });

    const createOption = findClickableByText(renderer, '新建课表并导入');
    expect(createOption).toBeDefined();
    act(() => { createOption!.props.onPress(); });

    const nameInput = renderer.root.findAllByType(TextInput).find((i) => i.props.accessibilityLabel === '新课表名称');
    expect(nameInput).toBeDefined();
    expect(nameInput!.props.value).toBe('2026秋季课表');

    act(() => { nameInput!.props.onChangeText('大三上学期'); });

    const commitBtn = findClickableByText(renderer, '新建并导入 1 门课程');
    expect(commitBtn).toBeDefined();
    act(() => { commitBtn!.props.onPress(); });

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][1]).toEqual({ mode: 'create', profileName: '大三上学期' });
  });

  it('allows adjusting weekday and period range inline and highlights overlapping courses', () => {
    const onCommit = jest.fn();
    const course2: ScheduledCourse = {
      ...COURSE,
      id: 'course-2',
      name: '线性代数',
      day: WeekDay.TUESDAY,
      startPeriod: 2,
      endPeriod: 3,
      duration: 2,
    };
    let renderer!: TestRenderer.ReactTestRenderer;

    act(() => {
      renderer = TestRenderer.create(
        <ImportPreview
          courses={[COURSE, course2]}
          report={{ warnings: [], suggestions: [] }}
          fileName="图片课表识别"
          activeProfileName="主课表"
          onCommit={onCommit}
          onCancel={jest.fn()}
        />,
      );
    });

    // Cycle course-1 weekday from Monday -> Tuesday (now overlaps course-2 at period 2!)
    const dayBtn = renderer.root.findAll((n) => n.props.accessibilityLabel === '切换星期-高等数学')[0];
    expect(dayBtn).toBeDefined();
    act(() => { dayBtn.props.onPress(); });
    expect(textContent(renderer)).toContain('与「线性代数」时间重叠');

    // Adjust course-1 start/end periods: start 1->2, end 2->4
    const incStart = renderer.root.findAll((n) => n.props.accessibilityLabel === '增加开始节次-1')[0];
    const incEnd = renderer.root.findAll((n) => n.props.accessibilityLabel === '增加结束节次-1')[0];
    act(() => {
      incStart.props.onPress();
      incEnd.props.onPress();
      incEnd.props.onPress();
    });

    const commitBtn = findClickableByText(renderer, '导入 2 门课程');
    act(() => { commitBtn!.props.onPress(); });

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][0][0]).toMatchObject({
      day: WeekDay.TUESDAY,
      startPeriod: 2,
      endPeriod: 4,
      duration: 3,
    });
  });
});

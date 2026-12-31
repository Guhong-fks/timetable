// =============================================================================
// ImportPreview — post-parse confirmation screen (module component)
// -----------------------------------------------------------------------------
// Shown between "解析完成" and "落库": lists every recognized course with the
// fields the recognizer derived, lets the user tick off entries, edit obvious
// field mistakes inline (name / location / teacher), and only then commit the
// checked subset to the store. Unchecked rows are dropped.
//
// This is the "整表失败变局部修正" screen: a wrong column mapping or a
// misread cell no longer costs a full re-import.
// =============================================================================
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { findCourseConflicts } from '@/lib/course-conflicts';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { fallbackSlot } from '@/lib/engine/recognizer';
import { MAX_GRID_PERIOD } from '@/lib/engine/tableGrid';
import { slot } from '@/lib/importers/parsers';
import { WEEK_DAY_LABELS, WEEK_DAYS, type ScheduledCourse, type WeekDay } from '@/types/timetable';
import type { ReportWarning } from '@/lib/reporting/types';

export type ImportTargetOption =
  | { mode: 'replace' }
  | { mode: 'create'; profileName: string };

export interface ImportPreviewProps {
  /** Parsed courses straight from the recognizer (pre-store). */
  courses: ScheduledCourse[];
  /** Parser warnings for the context banner. */
  report: { warnings: ReportWarning[]; suggestions: string[] };
  fileName: string;
  /** Name of the currently active timetable profile (for replace warning copy). */
  activeProfileName?: string;
  onCommit: (kept: ScheduledCourse[], target: ImportTargetOption) => void;
  onCancel: () => void;
}

function defaultProfileNameFromFile(fileName: string): string {
  const stripped = fileName.replace(/\.(docx|doc|xlsx|ics|csv)$/i, '').trim();
  return stripped || '新课表';
}

interface RowState {
  course: ScheduledCourse;
  day: WeekDay;
  startPeriod: number;
  endPeriod: number;
  name: string;
  location: string;
  teacher: string;
  included: boolean;
}

function cycleDay(day: WeekDay): WeekDay {
  const idx = WEEK_DAYS.indexOf(day);
  return WEEK_DAYS[(idx + 1) % WEEK_DAYS.length];
}

function clampPeriod(value: number): number {
  return Math.min(MAX_GRID_PERIOD, Math.max(1, Math.round(value)));
}

export function ImportPreview({
  courses,
  report,
  fileName,
  activeProfileName = '我的课表',
  onCommit,
  onCancel,
}: ImportPreviewProps) {
  const theme = useTheme();
  const [targetMode, setTargetMode] = useState<'replace' | 'create'>('replace');
  const [newProfileName, setNewProfileName] = useState(() => defaultProfileNameFromFile(fileName));
  const [rows, setRows] = useState<RowState[]>(() =>
    courses.map((course) => ({
      course,
      day: course.day,
      startPeriod: clampPeriod(course.startPeriod),
      endPeriod: clampPeriod(Math.max(course.startPeriod, course.endPeriod)),
      name: course.name,
      location: course.location.address,
      teacher: course.teacher.name,
      included: true,
    })),
  );

  const includedCount = useMemo(() => rows.filter((r) => r.included).length, [rows]);
  const previewCoursesForConflict = useMemo<ScheduledCourse[]>(
    () =>
      rows
        .filter((r) => r.included)
        .map((r) => ({
          ...r.course,
          day: r.day,
          startPeriod: r.startPeriod,
          endPeriod: r.endPeriod,
          duration: r.endPeriod - r.startPeriod + 1,
          name: r.name.trim() || '未命名课程',
        })),
    [rows],
  );
  const conflictMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const item of previewCoursesForConflict) {
      const conflicts = findCourseConflicts(
        { day: item.day, startPeriod: item.startPeriod, endPeriod: item.endPeriod, weekList: item.weekList },
        previewCoursesForConflict,
        item.id,
      );
      if (conflicts.length > 0) {
        map.set(item.id, conflicts.map(c => c.courseName));
      }
    }
    return map;
  }, [previewCoursesForConflict]);
  const issueWarnings = useMemo(
    () => report.warnings.filter((warning) => warning.severity !== 'info'),
    [report.warnings],
  );
  const errorCount = useMemo(
    () => issueWarnings.filter((warning) => warning.severity === 'error').length,
    [issueWarnings],
  );

  const patchRow = (
    index: number,
    patch: Partial<RowState> | ((row: RowState) => Partial<RowState>),
  ) => {
    setRows((current) =>
      current.map((r, i) => {
        if (i !== index) return r;
        const resolved = typeof patch === 'function' ? patch(r) : patch;
        return { ...r, ...resolved };
      }),
    );
  };

  const commit = () => {
    const kept = rows
      .filter((r) => r.included)
      .map((r): ScheduledCourse => {
        const start = clampPeriod(r.startPeriod);
        const end = clampPeriod(Math.max(start, r.endPeriod));
        return {
          ...r.course,
          day: r.day,
          startPeriod: start,
          endPeriod: end,
          duration: end - start + 1,
          timeSlot: slot(start, end) ?? fallbackSlot(start),
          name: r.name.trim() || '未命名课程',
          location: { address: r.location.trim() },
          teacher: { name: r.teacher.trim() },
        };
      });
    const target: ImportTargetOption =
      targetMode === 'create'
        ? { mode: 'create', profileName: newProfileName.trim() || defaultProfileNameFromFile(fileName) }
        : { mode: 'replace' };
    onCommit(kept, target);
  };

  const border = theme.textSecondary + '55';
  return (
    <ThemedView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <ThemedText type="title">确认导入</ThemedText>
        <ThemedText themeColor="textSecondary">
          {fileName} · 解析出 {courses.length} 门课程。取消勾选即丢弃该课；点击字段可直接修正。
        </ThemedText>
        {issueWarnings.length > 0 && (
          <ThemedView type="backgroundElement" style={[styles.warnBox, { borderColor: '#D6913A' }]}>
            <ThemedText type="small" style={{ color: '#D6913A' }}>
              {errorCount > 0
                ? `解析报告含 ${issueWarnings.length} 条提示（${errorCount} 条错误），请核对后再导入。`
                : `解析报告含 ${issueWarnings.length} 条提示，请核对后再导入。`}
            </ThemedText>
            {issueWarnings.slice(0, 3).map((warning, index) => (
              <ThemedText key={`${warning.at}-${index}`} type="small" themeColor="textSecondary">
                {warning.message}
              </ThemedText>
            ))}
            {issueWarnings.length > 3 && (
              <ThemedText type="small" themeColor="textSecondary">
                另有 {issueWarnings.length - 3} 条提示，导入后可在解析报告中查看。
              </ThemedText>
            )}
          </ThemedView>
        )}
        {rows.map((row, index) => {
          const rowConflicts = row.included ? (conflictMap.get(row.course.id) ?? []) : [];
          return (
          <ThemedView
            key={row.course.id}
            type="backgroundElement"
            style={[
              styles.card,
              { borderColor: rowConflicts.length > 0 ? '#D6913A' : row.included ? theme.textSecondary + '33' : theme.textSecondary + '18' },
            ]}
          >
            <View style={styles.cardHead}>
              <Pressable
                onPress={() => patchRow(index, { included: !row.included })}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: row.included }}
                style={styles.check}
                hitSlop={8}
              >
                <Ionicons
                  name={row.included ? 'checkbox' : 'square-outline'}
                  size={22}
                  color={row.included ? '#208AEF' : theme.text}
                />
              </Pressable>
              <Pressable
                onPress={() => patchRow(index, { day: cycleDay(row.day) })}
                accessibilityRole="button"
                accessibilityLabel={`切换星期-${row.name || index + 1}`}
                style={[styles.dayBadge, { borderColor: border, backgroundColor: theme.background }]}
              >
                <ThemedText type="smallBold">{WEEK_DAY_LABELS[row.day]}</ThemedText>
              </Pressable>
              <View style={styles.periodEditRow}>
                <ThemedText type="small" themeColor="textSecondary">第</ThemedText>
                <Pressable
                  onPress={() =>
                    patchRow(index, (r) => {
                      const nextStart = clampPeriod(r.startPeriod - 1);
                      return { startPeriod: nextStart, endPeriod: Math.max(nextStart, r.endPeriod) };
                    })
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`减少开始节次-${index + 1}`}
                  style={[styles.miniStep, { borderColor: border }]}
                >
                  <ThemedText type="small">−</ThemedText>
                </Pressable>
                <ThemedText type="smallBold" style={styles.periodNumText}>{row.startPeriod}</ThemedText>
                <Pressable
                  onPress={() =>
                    patchRow(index, (r) => {
                      const nextStart = clampPeriod(r.startPeriod + 1);
                      return { startPeriod: nextStart, endPeriod: Math.max(nextStart, r.endPeriod) };
                    })
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`增加开始节次-${index + 1}`}
                  style={[styles.miniStep, { borderColor: border }]}
                >
                  <ThemedText type="small">+</ThemedText>
                </Pressable>
                <ThemedText type="small" themeColor="textSecondary">-</ThemedText>
                <Pressable
                  onPress={() =>
                    patchRow(index, (r) => ({
                      endPeriod: clampPeriod(Math.max(r.startPeriod, r.endPeriod - 1)),
                    }))
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`减少结束节次-${index + 1}`}
                  style={[styles.miniStep, { borderColor: border }]}
                >
                  <ThemedText type="small">−</ThemedText>
                </Pressable>
                <ThemedText type="smallBold" style={styles.periodNumText}>{row.endPeriod}</ThemedText>
                <Pressable
                  onPress={() =>
                    patchRow(index, (r) => ({
                      endPeriod: clampPeriod(r.endPeriod + 1),
                    }))
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`增加结束节次-${index + 1}`}
                  style={[styles.miniStep, { borderColor: border }]}
                >
                  <ThemedText type="small">+</ThemedText>
                </Pressable>
                <ThemedText type="small" themeColor="textSecondary">节</ThemedText>
              </View>
              <ThemedText type="small" themeColor="textSecondary" style={styles.weeksChip}>
                {row.course.weekList.length
                  ? `${row.course.weekList[0]}-${row.course.weekList[row.course.weekList.length - 1]}周`
                  : '全学期'}
              </ThemedText>
            </View>
            {rowConflicts.length > 0 && (
              <ThemedText type="small" style={styles.conflictHint}>
                ⚠ 与「{rowConflicts.slice(0, 2).join('、')}」时间重叠，请核对节次或星期
              </ThemedText>
            )}
            <TextInput
              value={row.name}
              onChangeText={(text) => patchRow(index, { name: text })}
              style={[styles.input, styles.nameInput, { color: theme.text, borderColor: border }]}
              placeholder="课程名"
              placeholderTextColor={theme.textSecondary}
            />
            <View style={styles.fieldRow}>
              <TextInput
                value={row.location}
                onChangeText={(text) => patchRow(index, { location: text })}
                style={[styles.input, styles.flex1, { color: theme.text, borderColor: border }]}
                placeholder="上课地点"
                placeholderTextColor={theme.textSecondary}
              />
              <TextInput
                value={row.teacher}
                onChangeText={(text) => patchRow(index, { teacher: text })}
                style={[styles.input, styles.teacherInput, { color: theme.text, borderColor: border }]}
                placeholder="教师"
                placeholderTextColor={theme.textSecondary}
              />
            </View>
          </ThemedView>
          );
        })}
      </ScrollView>
      <ThemedView type="backgroundElement" style={styles.footerWrap}>
        <View style={styles.targetSection}>
          <View style={styles.targetModeRow}>
            <Pressable
              onPress={() => setTargetMode('replace')}
              accessibilityRole="radio"
              accessibilityState={{ selected: targetMode === 'replace' }}
              style={[
                styles.targetOption,
                { borderColor: targetMode === 'replace' ? '#208AEF' : border, backgroundColor: targetMode === 'replace' ? 'rgba(32,138,239,0.12)' : theme.background },
              ]}
            >
              <Ionicons
                name={targetMode === 'replace' ? 'radio-button-on' : 'radio-button-off'}
                size={16}
                color={targetMode === 'replace' ? '#208AEF' : theme.textSecondary}
              />
              <ThemedText type="small" numberOfLines={1} style={styles.targetOptionText}>
                覆盖当前课表（{activeProfileName}）
              </ThemedText>
            </Pressable>
            <Pressable
              onPress={() => setTargetMode('create')}
              accessibilityRole="radio"
              accessibilityState={{ selected: targetMode === 'create' }}
              style={[
                styles.targetOption,
                { borderColor: targetMode === 'create' ? '#208AEF' : border, backgroundColor: targetMode === 'create' ? 'rgba(32,138,239,0.12)' : theme.background },
              ]}
            >
              <Ionicons
                name={targetMode === 'create' ? 'radio-button-on' : 'radio-button-off'}
                size={16}
                color={targetMode === 'create' ? '#208AEF' : theme.textSecondary}
              />
              <ThemedText type="small" numberOfLines={1} style={styles.targetOptionText}>
                新建课表并导入
              </ThemedText>
            </Pressable>
          </View>
          {targetMode === 'create' && (
            <TextInput
              value={newProfileName}
              onChangeText={setNewProfileName}
              placeholder="输入新课表名称"
              placeholderTextColor={theme.textSecondary}
              accessibilityLabel="新课表名称"
              style={[styles.input, { color: theme.text, borderColor: border, backgroundColor: theme.background }]}
            />
          )}
        </View>
        <View style={styles.footer}>
          <Pressable onPress={onCancel} style={[styles.footerBtn, { borderColor: border }]}>
            <ThemedText themeColor="textSecondary">放弃</ThemedText>
          </Pressable>
          <Pressable
            onPress={commit}
            disabled={includedCount === 0}
            style={[
              styles.footerBtn,
              styles.commitBtn,
              { backgroundColor: '#208AEF', opacity: includedCount === 0 ? 0.4 : 1 },
            ]}
          >
            <ThemedText style={{ color: '#FFFFFF', fontWeight: '700' }}>
              {targetMode === 'create' ? `新建并导入 ${includedCount} 门课程` : `导入 ${includedCount} 门课程`}
            </ThemedText>
          </Pressable>
        </View>
      </ThemedView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: Spacing.four, gap: Spacing.three },
  warnBox: { padding: Spacing.three, borderRadius: Spacing.two, borderWidth: 1, gap: Spacing.one },
  card: {
    padding: Spacing.three,
    borderRadius: Spacing.two,
    gap: Spacing.two,
    borderWidth: 1,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  check: { padding: 2 },
  dayBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  periodEditRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  miniStep: {
    width: 22,
    height: 22,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  periodNumText: { minWidth: 16, textAlign: 'center' },
  weeksChip: { marginLeft: 'auto', fontSize: 12 },
  conflictHint: { color: '#D6913A', fontSize: 12 },
  input: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    padding: Spacing.two,
    fontSize: 14,
  },
  nameInput: { fontWeight: '600' },
  fieldRow: { flexDirection: 'row', gap: Spacing.two },
  flex1: { flex: 1 },
  teacherInput: { width: 96 },
  footerWrap: {
    borderTopWidth: 1,
    borderTopColor: 'rgba(128,128,128,0.25)',
    padding: Spacing.three,
    gap: Spacing.two,
  },
  targetSection: { gap: Spacing.two },
  targetModeRow: { flexDirection: 'row', gap: Spacing.two },
  targetOption: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
  targetOptionText: { flex: 1 },
  footer: {
    flexDirection: 'row',
    gap: Spacing.three,
  },
  footerBtn: {
    flex: 1,
    padding: Spacing.three,
    borderRadius: Spacing.two,
    borderWidth: 1,
    alignItems: 'center',
    borderColor: 'transparent',
  },
  commitBtn: { borderWidth: 0 },
});

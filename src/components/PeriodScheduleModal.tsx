import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  buildPresetSchedule,
  cascadePeriodTimes,
  createDefaultPeriodDurations,
  createDefaultPeriodTimes,
  formatMinutes,
  parseTimeToMinutes,
  PERIOD_SCHEDULE_PRESETS,
} from '@/lib/period-format';
import { periodsArray } from '@/types/timetable';

export interface PeriodScheduleModalProps {
  visible: boolean;
  maxPeriods: number;
  initialPeriodTimes: Record<number, string>;
  initialPeriodDurations: Record<number, number>;
  onSave: (periodTimes: Record<number, string>, periodDurations: Record<number, number>) => void;
  onClose: () => void;
}

function sanitizeDigits(text: string, maxLen: number): string {
  return text.replace(/[^0-9]/g, '').slice(0, maxLen);
}

export function PeriodScheduleModal({
  visible,
  maxPeriods,
  initialPeriodTimes,
  initialPeriodDurations,
  onSave,
  onClose,
}: PeriodScheduleModalProps) {
  const theme = useTheme();
  const [times, setTimes] = useState<Record<number, string>>(() => ({
    ...createDefaultPeriodTimes(Math.max(maxPeriods, 20)),
    ...initialPeriodTimes,
  }));
  const [durations, setDurations] = useState<Record<number, number>>(() => ({
    ...createDefaultPeriodDurations(Math.max(maxPeriods, 20)),
    ...initialPeriodDurations,
  }));

  const [editingPeriod, setEditingPeriod] = useState<number | null>(null);
  const [hourInput, setHourInput] = useState('');
  const [minuteInput, setMinuteInput] = useState('');
  const [durationInput, setDurationInput] = useState('45');
  const [cascadeEnabled, setCascadeEnabled] = useState(false);
  const [breakInput, setBreakInput] = useState('10');
  const [editError, setEditError] = useState('');

  const openEditor = (period: number) => {
    const [h = '08', m = '00'] = (times[period] ?? '08:00').split(':');
    setEditingPeriod(period);
    setHourInput(h);
    setMinuteInput(m);
    setDurationInput(String(durations[period] ?? 45));
    setCascadeEnabled(false);
    setBreakInput('10');
    setEditError('');
  };

  const applyPreset = (presetId: string) => {
    const built = buildPresetSchedule(presetId, Math.max(maxPeriods, 20));
    if (!built) return;
    setTimes(built.periodTimes);
    setDurations(built.periodDurations);
    setEditingPeriod(null);
  };

  const applySingleEdit = () => {
    if (editingPeriod === null) return;
    const hText = hourInput.trim();
    const mText = minuteInput.trim();
    const h = Number(hText);
    const m = Number(mText);
    const dur = Number.parseInt(durationInput, 10);
    if (!/^\d{1,2}$/.test(hText) || h < 0 || h > 23 || !/^\d{1,2}$/.test(mText) || m < 0 || m > 59) {
      setEditError('请输入合法的 24 小时制时间（00:00 - 23:59）');
      return;
    }
    if (!Number.isInteger(dur) || dur < 1 || dur > 240) {
      setEditError('课程时长需为 1-240 的整数分钟');
      return;
    }
    const formatted = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    if (cascadeEnabled && editingPeriod < maxPeriods) {
      const brk = Number.parseInt(breakInput, 10);
      if (!Number.isInteger(brk) || brk < 0 || brk > 180) {
        setEditError('课间休息需为 0-180 的整数分钟');
        return;
      }
      const next = cascadePeriodTimes(editingPeriod, formatted, dur, brk, maxPeriods, times, durations);
      setTimes(next.periodTimes);
      setDurations(next.periodDurations);
    } else {
      setTimes(current => ({ ...current, [editingPeriod]: formatted }));
      setDurations(current => ({ ...current, [editingPeriod]: dur }));
    }
    setEditingPeriod(null);
    setEditError('');
  };

  const border = theme.textSecondary + '44';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardAvoiding}
      >
        <View style={styles.overlay}>
          <View style={[styles.sheet, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.header}>
              <ThemedText type="title" style={styles.title}>作息时间表</ThemedText>
              <Pressable onPress={onClose} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel="关闭作息时间表">
                <Ionicons name="close" size={22} color={theme.textSecondary} />
              </Pressable>
            </View>

            <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
              <ThemedText type="smallBold">快捷预设（参考模板）</ThemedText>
              <ThemedText type="small" themeColor="textSecondary" style={styles.hint}>
                套用参考模板后，可点击下方任意节次微调或顺延推算。
              </ThemedText>
              <View style={styles.presetRow}>
                {PERIOD_SCHEDULE_PRESETS.map(preset => (
                  <Pressable
                    key={preset.id}
                    onPress={() => applyPreset(preset.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`套用预设-${preset.name}`}
                    style={[styles.presetBtn, { borderColor: '#4A90D9', backgroundColor: theme.background }]}
                  >
                    <ThemedText type="smallBold" style={styles.presetBtnText}>{preset.name}</ThemedText>
                  </Pressable>
                ))}
              </View>

              {editingPeriod !== null && (
                <View style={[styles.editorCard, { backgroundColor: theme.background, borderColor: '#4A90D9' }]}>
                  <View style={styles.editorHeader}>
                    <ThemedText type="smallBold">编辑第 {editingPeriod} 节</ThemedText>
                    <Pressable onPress={() => setEditingPeriod(null)}>
                      <ThemedText type="small" themeColor="textSecondary">收起</ThemedText>
                    </Pressable>
                  </View>
                  <View style={styles.editorRow}>
                    <ThemedText type="small" themeColor="textSecondary">开始时间</ThemedText>
                    <View style={styles.timeInputs}>
                      <TextInput
                        value={hourInput}
                        onChangeText={t => setHourInput(sanitizeDigits(t, 2))}
                        keyboardType="number-pad"
                        maxLength={2}
                        accessibilityLabel="开始时间-时"
                        style={[styles.smallInput, { color: theme.text, borderColor: border, backgroundColor: theme.backgroundElement }]}
                      />
                      <ThemedText>:</ThemedText>
                      <TextInput
                        value={minuteInput}
                        onChangeText={t => setMinuteInput(sanitizeDigits(t, 2))}
                        keyboardType="number-pad"
                        maxLength={2}
                        accessibilityLabel="开始时间-分"
                        style={[styles.smallInput, { color: theme.text, borderColor: border, backgroundColor: theme.backgroundElement }]}
                      />
                    </View>
                  </View>
                  <View style={styles.editorRow}>
                    <ThemedText type="small" themeColor="textSecondary">单节时长（分钟）</ThemedText>
                    <TextInput
                      value={durationInput}
                      onChangeText={t => setDurationInput(sanitizeDigits(t, 3))}
                      keyboardType="number-pad"
                      maxLength={3}
                      accessibilityLabel="单节时长"
                      style={[styles.smallInput, { color: theme.text, borderColor: border, backgroundColor: theme.backgroundElement }]}
                    />
                  </View>

                  {editingPeriod < maxPeriods && (
                    <>
                      <Pressable
                        onPress={() => setCascadeEnabled(v => !v)}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: cascadeEnabled }}
                        style={styles.checkboxRow}
                      >
                        <View
                          style={[
                            styles.checkbox,
                            { borderColor: theme.textSecondary },
                            cascadeEnabled && { backgroundColor: '#4A90D9', borderColor: '#4A90D9' },
                          ]}
                        >
                          {cascadeEnabled ? <ThemedText style={styles.checkmark}>✓</ThemedText> : null}
                        </View>
                        <ThemedText type="small">顺延推算后续节次（第 {editingPeriod + 1}-{maxPeriods} 节）</ThemedText>
                      </Pressable>
                      {cascadeEnabled && (
                        <View style={styles.editorRow}>
                          <ThemedText type="small" themeColor="textSecondary">课间休息（分钟）</ThemedText>
                          <TextInput
                            value={breakInput}
                            onChangeText={t => setBreakInput(sanitizeDigits(t, 3))}
                            keyboardType="number-pad"
                            maxLength={3}
                            accessibilityLabel="课间休息时长"
                            style={[styles.smallInput, { color: theme.text, borderColor: border, backgroundColor: theme.backgroundElement }]}
                          />
                        </View>
                      )}
                    </>
                  )}

                  {editError ? <ThemedText type="small" style={styles.errorText}>{editError}</ThemedText> : null}

                  <View style={styles.editorActions}>
                    <Pressable onPress={() => setEditingPeriod(null)} style={styles.editorBtn}>
                      <ThemedText type="small" themeColor="textSecondary">取消</ThemedText>
                    </Pressable>
                    <Pressable onPress={applySingleEdit} style={[styles.editorBtn, styles.editorApplyBtn]}>
                      <ThemedText type="smallBold" style={styles.editorApplyText}>应用</ThemedText>
                    </Pressable>
                  </View>
                </View>
              )}

              <ThemedText type="smallBold" style={styles.listHeading}>
                全部节次（共 {maxPeriods} 节）
              </ThemedText>
              {periodsArray(maxPeriods).map(period => {
                const start = times[period] ?? '08:00';
                const dur = durations[period] ?? 45;
                const startMin = parseTimeToMinutes(start);
                const end = startMin !== null ? formatMinutes(startMin + dur) : '';
                const isEditing = editingPeriod === period;
                return (
                  <Pressable
                    key={period}
                    onPress={() => openEditor(period)}
                    accessibilityRole="button"
                    accessibilityLabel={`编辑第${period}节时间`}
                    style={[
                      styles.periodRow,
                      {
                        backgroundColor: isEditing ? theme.backgroundSelected : theme.background,
                        borderColor: isEditing ? '#4A90D9' : border,
                      },
                    ]}
                  >
                    <ThemedText type="smallBold" style={styles.periodNum}>第 {period} 节</ThemedText>
                    <ThemedText style={styles.periodRange}>{start} - {end}</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">{dur} 分钟</ThemedText>
                    <Ionicons name="create-outline" size={16} color={theme.textSecondary} />
                  </Pressable>
                );
              })}
            </ScrollView>

            <View style={[styles.footer, { borderTopColor: border }]}>
              <Pressable onPress={onClose} style={[styles.footerBtn, { backgroundColor: theme.background }]}>
                <ThemedText themeColor="textSecondary">取消</ThemedText>
              </Pressable>
              <Pressable
                onPress={() => onSave(times, durations)}
                style={[styles.footerBtn, styles.saveBtn]}
                accessibilityRole="button"
                accessibilityLabel="保存作息时间表"
              >
                <ThemedText style={styles.saveBtnText}>保存作息表</ThemedText>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  keyboardAvoiding: { flex: 1 },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.three,
  },
  sheet: {
    width: '100%',
    maxWidth: 380,
    maxHeight: '88%',
    borderRadius: 16,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.four,
    paddingBottom: Spacing.two,
  },
  title: { fontSize: 18 },
  closeBtn: { padding: 4 },
  body: { paddingHorizontal: Spacing.four },
  bodyContent: { gap: Spacing.two, paddingBottom: Spacing.three },
  hint: { fontSize: 12 },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  presetBtn: {
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  presetBtnText: { color: '#4A90D9', fontSize: 12 },
  editorCard: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  editorHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  editorRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
  timeInputs: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  smallInput: {
    width: 56,
    height: 36,
    borderWidth: 1,
    borderRadius: 6,
    textAlign: 'center',
    fontSize: 14,
  },
  checkboxRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: 2 },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkmark: { color: '#FFFFFF', fontSize: 12, fontWeight: '700', lineHeight: 14 },
  errorText: { color: '#C0392B' },
  editorActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  editorBtn: { paddingHorizontal: Spacing.three, paddingVertical: 6, borderRadius: 6 },
  editorApplyBtn: { backgroundColor: '#4A90D9' },
  editorApplyText: { color: '#FFFFFF' },
  listHeading: { marginTop: Spacing.one },
  periodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
    borderWidth: 1,
    gap: Spacing.two,
  },
  periodNum: { minWidth: 56 },
  periodRange: { flex: 1, fontSize: 14, fontWeight: '600' },
  footer: {
    flexDirection: 'row',
    gap: Spacing.two,
    padding: Spacing.three,
    borderTopWidth: 1,
  },
  footerBtn: {
    flex: 1,
    paddingVertical: Spacing.two + 2,
    borderRadius: Spacing.two,
    alignItems: 'center',
  },
  saveBtn: { backgroundColor: '#4A90D9' },
  saveBtnText: { color: '#FFFFFF', fontWeight: '700' },
});

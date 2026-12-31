import { LeadMinutesModal } from '@/components/LeadMinutesModal';
import { PeriodScheduleModal } from '@/components/PeriodScheduleModal';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { NOTIFICATION_ENABLED_KEY, NOTIFICATION_LEAD_MINUTES_KEY, PERIOD_DURATIONS_KEY, PERIOD_TIMES_KEY, SHOW_NON_CURRENT_WEEK_KEY } from '@/constants/storage-keys';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import {
  applyHotUpdate,
  checkHotUpdate,
  getRuntimeVersion,
  getUpdateChannel,
  isHotUpdateSupported,
} from '@/lib/hot-update';
import {
  beginScheduleEpoch,
  cancelAllNotifications,
  DEFAULT_LEAD_MINUTES,
  isCurrentScheduleEpoch,
  loadPeriodSchedule,
  requestNotificationPermissions,
  scheduleAllNotifications,
} from '@/lib/notifications';
import {
  MAX_BACKUP_BYTES,
  parseAndValidateBackup,
  serializeBackup,
  type TimetableBackupV1,
} from '@/lib/backup';
import {
  createDefaultPeriodDurations,
  createDefaultPeriodTimes,
  formatLocalDateKey,
} from '@/lib/period-format';
import { getStoredValue, setStoredValue } from '@/lib/storage';
import { sendTestNotification } from '@/lib/test-notification';
import { checkForUpdates, getCurrentVersion, UpdateCheckError } from '@/lib/update-check';
import { getCurrentWeek, writeWidgetData, type WidgetCourseData } from '@/lib/widget-data';
import { useBackground } from '@/state/background-context';
import { useAppTheme } from '@/state/theme-context';
import { useTimetable } from '@/state/timetable';
import { Ionicons } from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AlertButton } from 'react-native';
import { Alert, AppState, Linking, Platform, Pressable, ScrollView, Share, StyleSheet, Switch, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function SettingsScreen() {
  const { theme, mode, setMode } = useAppTheme();
  const { clearCourses, courses, importedFileName, semesterStartDate, semesterWeeks, maxPeriods, setSemesterWeeks, setMaxPeriods, profiles, activeProfileId, restoreSnapshot } = useTimetable();
  const activeProfileName = profiles.find(p => p.id === activeProfileId)?.name ?? '我的课表';
  const webBackupInputRef = useRef<HTMLInputElement | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const {
    bgImageUri, bgOpacity, cardOpacity, splashImageUri,
    pickBgImage, resetBgImage, setBgOpacity, setCardOpacity,
    pickSplashImage, resetSplashImage,
  } = useBackground();
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [leadMinutes, setLeadMinutes] = useState(DEFAULT_LEAD_MINUTES);
  const exactAlarmSettingsOpened = useRef(false);
  const [leadModalVisible, setLeadModalVisible] = useState(false);
  const [scheduleModalVisible, setScheduleModalVisible] = useState(false);
  const [periodTimes, setPeriodTimes] = useState<Record<number, string>>(() => createDefaultPeriodTimes(20));
  const [periodDurations, setPeriodDurations] = useState<Record<number, number>>(() => createDefaultPeriodDurations(20));
  const [showNonCurrentWeek, setShowNonCurrentWeek] = useState(false);
  const [currentVersion] = useState(() => getCurrentVersion());
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  // expo-updates 配置在构建时固定，组件内只读一次。
  const [hotUpdateSupported] = useState(() => isHotUpdateSupported());
  const [updateChannel] = useState(() => getUpdateChannel());
  const [runtimeVersion] = useState(() => getRuntimeVersion());

  // 加载通知、作息时间与课表显示设置
  useEffect(() => {
    void (async () => {
      const [prefs, savedShowNonCurrent] = await Promise.all([
        loadPeriodSchedule(),
        getStoredValue(SHOW_NON_CURRENT_WEEK_KEY),
      ]);
      setNotificationsEnabled(prefs.enabled);
      setLeadMinutes(prefs.leadMinutes);
      setPeriodTimes({ ...createDefaultPeriodTimes(20), ...prefs.periodTimes });
      setPeriodDurations({ ...createDefaultPeriodDurations(20), ...prefs.periodDurations });
      if (savedShowNonCurrent !== null) {
        try {
          setShowNonCurrentWeek(Boolean(JSON.parse(savedShowNonCurrent)));
        } catch {
          setShowNonCurrentWeek(false);
        }
      }
    })();
  }, []);

  const toggleShowNonCurrentWeek = async (next: boolean) => {
    setShowNonCurrentWeek(next);
    await setStoredValue(SHOW_NON_CURRENT_WEEK_KEY, JSON.stringify(next));
  };

  /** 用指定提前分钟数重排所有课程通知（仅在通知开启且有课表时生效）。
   * 作为一个调度批次运行：与 TimetableContext 的增量 effect 共享同一 epoch
   * 防抖，两个入口并发时以最新批次为准，不会交错覆盖。 */
  const rescheduleNotifications = useCallback(async (lead: number) => {
    if (courses.length === 0 || !semesterStartDate) return;
    const epoch = beginScheduleEpoch();
    const prefs = await loadPeriodSchedule();
    if (!isCurrentScheduleEpoch(epoch)) return;
    if (!prefs.enabled) return;
    const granted = await requestNotificationPermissions();
    if (!isCurrentScheduleEpoch(epoch)) return;
    if (!granted) return;
    await scheduleAllNotifications(courses, semesterStartDate, prefs.periodTimes, prefs.periodDurations, lead);
  }, [courses, semesterStartDate]);

  // 授权后旧的非精确闹钟不会自动变成精确闹钟；返回应用时重排。
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active' || !exactAlarmSettingsOpened.current) return;
      exactAlarmSettingsOpened.current = false;
      if (notificationsEnabled) void rescheduleNotifications(leadMinutes);
    });
    return () => subscription.remove();
  }, [leadMinutes, notificationsEnabled, rescheduleNotifications]);

  const openExactAlarmSettings = async () => {
    exactAlarmSettingsOpened.current = true;
    try {
      await Linking.sendIntent('android.settings.REQUEST_SCHEDULE_EXACT_ALARM');
    } catch {
      exactAlarmSettingsOpened.current = false;
      Alert.alert('无法打开系统设置', '请在系统设置的「特殊应用权限 → 闹钟与提醒」中允许课程表。');
    }
  };

  const toggleNotifications = async (enabled: boolean) => {
    if (enabled) {
      const granted = await requestNotificationPermissions();
      if (!granted) {
        // 权限被拒绝，不更新状态
        return;
      }
    }
    setNotificationsEnabled(enabled);
    await setStoredValue(NOTIFICATION_ENABLED_KEY, JSON.stringify(enabled));
    // 开启后立即按当前提前时间调度；关闭后取消所有已调度通知。
    if (enabled) {
      await rescheduleNotifications(leadMinutes);
    } else {
      await cancelAllNotifications();
    }
  };

  const handleLeadChange = async (minutes: number) => {
    setLeadModalVisible(false);
    setLeadMinutes(minutes);
    await setStoredValue(NOTIFICATION_LEAD_MINUTES_KEY, JSON.stringify(minutes));
    // 通知已开启时，按新提前时间重排所有通知
    if (notificationsEnabled) {
      await rescheduleNotifications(minutes);
    }
  };

  const openScheduleModal = async () => {
    const prefs = await loadPeriodSchedule();
    setPeriodTimes({ ...createDefaultPeriodTimes(20), ...prefs.periodTimes });
    setPeriodDurations({ ...createDefaultPeriodDurations(20), ...prefs.periodDurations });
    setScheduleModalVisible(true);
  };

  const handleSavePeriodSchedule = async (
    nextTimes: Record<number, string>,
    nextDurations: Record<number, number>,
  ) => {
    setScheduleModalVisible(false);
    setPeriodTimes(nextTimes);
    setPeriodDurations(nextDurations);
    await Promise.all([
      setStoredValue(PERIOD_TIMES_KEY, JSON.stringify(nextTimes)),
      setStoredValue(PERIOD_DURATIONS_KEY, JSON.stringify(nextDurations)),
    ]);
    if (notificationsEnabled) {
      await rescheduleNotifications(leadMinutes);
    }
    const widgetCourses: WidgetCourseData[] = courses.map(c => ({
      id: c.id,
      name: c.name,
      day: c.day,
      timeSlot: c.timeSlot,
      startPeriod: c.startPeriod,
      endPeriod: c.endPeriod,
      location: c.location,
      teacher: c.teacher,
      weekList: c.weekList,
      isOddEven: c.isOddEven,
    }));
    await writeWidgetData(widgetCourses, getCurrentWeek(semesterStartDate), semesterStartDate);
  };

  const handleTestNotification = async () => {
    try {
      // 共享读取：与 Context/重排同一份节次配置，避免各自解析造成口径漂移。
      const prefs = await loadPeriodSchedule();
      const result = await sendTestNotification(courses, semesterStartDate, prefs.periodTimes, prefs.periodDurations);
      Alert.alert(result.success ? '成功' : '失败', result.message);
    } catch (error) {
      Alert.alert('错误', '发送测试通知失败：' + (error as Error).message);
    }
  };

  const handleClearCourses = () => {
    const message = `确定清空“${activeProfileName}”中的全部 ${courses.length} 门课程及开学日期设置吗？此操作不可撤销。`;
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(message)) {
        clearCourses();
      }
      return;
    }
    Alert.alert('清空当前课表', message, [
      { text: '取消', style: 'cancel' },
      { text: '确认清空', style: 'destructive', onPress: clearCourses },
    ]);
  };

  const applyBackupData = async (data: TimetableBackupV1) => {
    const nextTimes = { ...createDefaultPeriodTimes(20), ...data.periodTimes };
    const nextDurations = { ...createDefaultPeriodDurations(20), ...data.periodDurations };
    const nextNotifEnabled = data.notifications.enabled;
    const nextLead = data.notifications.leadMinutes;

    await Promise.all([
      setStoredValue(PERIOD_TIMES_KEY, JSON.stringify(nextTimes)),
      setStoredValue(PERIOD_DURATIONS_KEY, JSON.stringify(nextDurations)),
      setStoredValue(NOTIFICATION_ENABLED_KEY, JSON.stringify(nextNotifEnabled)),
      setStoredValue(NOTIFICATION_LEAD_MINUTES_KEY, JSON.stringify(nextLead)),
    ]);

    setPeriodTimes(nextTimes);
    setPeriodDurations(nextDurations);
    setNotificationsEnabled(nextNotifEnabled);
    setLeadMinutes(nextLead);

    const activeProfile =
      data.profiles.find(p => p.id === data.activeProfileId) ?? data.profiles[0];

    restoreSnapshot({
      courses: activeProfile.courses,
      importedFileName: activeProfile.importedFileName,
      semesterStartDate: activeProfile.semesterStartDate,
      semesterWeeks: activeProfile.semesterWeeks,
      maxPeriods: activeProfile.maxPeriods,
      profiles: data.profiles,
      activeProfileId: activeProfile.id,
    });

    if (nextNotifEnabled && activeProfile.courses.length > 0 && activeProfile.semesterStartDate) {
      const epoch = beginScheduleEpoch();
      const granted = await requestNotificationPermissions();
      if (granted && isCurrentScheduleEpoch(epoch)) {
        await scheduleAllNotifications(
          activeProfile.courses,
          activeProfile.semesterStartDate,
          nextTimes,
          nextDurations,
          nextLead,
        );
      }
    } else if (!nextNotifEnabled) {
      await cancelAllNotifications();
    }

    const widgetCourses: WidgetCourseData[] = activeProfile.courses.map(c => ({
      id: c.id,
      name: c.name,
      day: c.day,
      timeSlot: c.timeSlot,
      startPeriod: c.startPeriod,
      endPeriod: c.endPeriod,
      location: c.location,
      teacher: c.teacher,
      weekList: c.weekList,
      isOddEven: c.isOddEven,
    }));
    await writeWidgetData(
      widgetCourses,
      getCurrentWeek(activeProfile.semesterStartDate),
      activeProfile.semesterStartDate,
    );

    const totalCourses = data.profiles.reduce((sum, p) => sum + p.courses.length, 0);
    const doneMsg = `已恢复 ${data.profiles.length} 份课表（共 ${totalCourses} 门课程）与作息设置。`;
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') window.alert(doneMsg);
    } else {
      Alert.alert('恢复完成', doneMsg);
    }
  };

  const confirmAndRestoreRaw = (rawText: string, reportedSize?: number) => {
    const parsed = parseAndValidateBackup(rawText, reportedSize);
    if (!parsed.ok) {
      if (Platform.OS === 'web') {
        if (typeof window !== 'undefined') window.alert(`恢复失败：${parsed.error}`);
      } else {
        Alert.alert('恢复失败', parsed.error);
      }
      return;
    }

    const { data } = parsed;
    const totalCourses = data.profiles.reduce((sum, p) => sum + p.courses.length, 0);
    const message = `将恢复 ${data.profiles.length} 份课表（共 ${totalCourses} 门课程）以及作息与提醒设置，并覆盖当前设备中的课表数据。确定继续吗？`;

    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(message)) {
        void applyBackupData(data);
      }
      return;
    }

    Alert.alert('确认恢复备份', message, [
      { text: '取消', style: 'cancel' },
      { text: '确认恢复', style: 'destructive', onPress: () => void applyBackupData(data) },
    ]);
  };

  const handleExportBackup = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    try {
      const prefs = await loadPeriodSchedule();
      const json = serializeBackup({
        profiles,
        activeProfileId,
        periodTimes: { ...createDefaultPeriodTimes(20), ...prefs.periodTimes },
        periodDurations: { ...createDefaultPeriodDurations(20), ...prefs.periodDurations },
        notifications: {
          enabled: prefs.enabled,
          leadMinutes: prefs.leadMinutes,
        },
      });
      const fileName = `timetable-backup-${formatLocalDateKey()}.json`;

      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        anchor.click();
        URL.revokeObjectURL(url);
        return;
      }

      const dir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
      let fileUri: string | undefined;
      if (dir) {
        fileUri = `${dir}${fileName}`;
        await FileSystem.writeAsStringAsync(fileUri, json);
      }

      await Share.share({
        title: fileName,
        message: json,
        ...(Platform.OS === 'ios' && fileUri ? { url: fileUri } : {}),
      });
    } catch (error) {
      Alert.alert('导出失败', error instanceof Error ? error.message : '无法导出备份文件');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreBackup = async () => {
    if (backupBusy) return;
    if (Platform.OS === 'web') {
      webBackupInputRef.current?.click();
      return;
    }
    setBackupBusy(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', 'application/octet-stream'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      if (asset.size !== undefined && asset.size > MAX_BACKUP_BYTES) {
        Alert.alert('恢复失败', `备份文件过大，最大支持 ${MAX_BACKUP_BYTES / 1024 / 1024} MB`);
        return;
      }
      const raw = await FileSystem.readAsStringAsync(asset.uri);
      confirmAndRestoreRaw(raw, asset.size);
    } catch (error) {
      Alert.alert('恢复失败', error instanceof Error ? error.message : '无法读取备份文件');
    } finally {
      setBackupBusy(false);
    }
  };

  /** 下载热更新并重启应用（下载期间按钮显示"更新中…"，重启后新版本即刻生效）。 */
  const handleApplyHotUpdate = async () => {
    setApplyingUpdate(true);
    try {
      const applied = await applyHotUpdate();
      if (!applied) {
        // 检查时可用、下载时已失效（如服务端撤回），提示后静默结束。
        Alert.alert('未发现新更新', '刚检测到的更新已不可用，可能已被发布方撤回。');
      }
      // applied === true 时 reloadAsync 已触发应用重启，无需再提示。
    } catch (error) {
      Alert.alert('更新失败', error instanceof Error ? error.message : String(error));
    } finally {
      setApplyingUpdate(false);
    }
  };

  /**
   * 检查更新：优先 EAS Update 热更新（JS 增量，下载后立即生效、无需重装 APK），
   * 无热更新时回退到 GitHub Release 对比（原生改动 → 新 APK 下载）。
   */
  const handleCheckUpdate = async () => {
    if (checkingUpdate || applyingUpdate) return;
    setCheckingUpdate(true);
    try {
      const [ota, gh] = await Promise.allSettled([
        checkHotUpdate(),
        checkForUpdates(),
      ]);

      // 1) 热更新优先
      if (ota.status === 'fulfilled' && ota.value.available) {
        Alert.alert(
          '发现热更新',
          '检测到新的更新内容，下载后立即生效，无需重新安装 APK。',
          [
            { text: '以后再说', style: 'cancel' },
            { text: '立即更新', onPress: () => void handleApplyHotUpdate() },
          ]
        );
        return;
      }

      // 2) 无热更新时回退到 GitHub Release 的原生更新（新 APK）
      if (gh.status === 'fulfilled') {
        const info = gh.value;
        if (info.isUpdateAvailable) {
          const message = [
            `当前版本：v${info.currentVersion || '?'}`,
            `最新版本：v${info.latestVersion}`,
            info.releaseNotes ? `\n${info.releaseNotes}` : '',
          ].join('\n');
          const buttons: AlertButton[] = [{ text: '以后再说', style: 'cancel' }];
          if (info.downloadUrl) {
            buttons.push({
              text: '下载更新',
              onPress: () => {
                void Linking.openURL(info.downloadUrl!).catch(() =>
                  Alert.alert('打开失败', '无法打开下载链接，请到 GitHub Release 页面手动下载。')
                );
              },
            });
          } else {
            buttons.push({
              text: '前往发布页',
              onPress: () => {
                void Linking.openURL(info.releaseUrl).catch(() =>
                  Alert.alert('打开失败', '无法打开 GitHub Release 页面。')
                );
              },
            });
          }
          Alert.alert('发现新版本', message, buttons);
          return;
        }

        // 3) 两路均无更新
        Alert.alert(
          '已是最新版本',
          info.currentVersion ? `当前已是最新版本 v${info.currentVersion}` : '当前已是最新版本'
        );
        return;
      }

      // GitHub 检查失败（热更新检查已内部降级，不抛出）
      const error = gh.reason;
      const isNotFound = error instanceof UpdateCheckError && error.code === 'NOT_FOUND';
      Alert.alert(
        '检查更新失败',
        isNotFound
          ? '仓库中暂无发布版本，请确认已配置 GitHub 仓库并发布 Release。'
          : '无法连接 GitHub，请检查网络后重试。'
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.content}>
          <ThemedText type="title">设置</ThemedText>

          <ThemedView type="backgroundElement" style={styles.section}>
            <ThemedText type="subtitle">外观</ThemedText>

            <View
              accessibilityRole="radiogroup"
              style={[styles.segmentedGroup, { backgroundColor: theme.background, borderColor: theme.textSecondary + '44' }]}
            >
              {([
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' },
                { value: 'auto', label: '跟随系统' },
              ] as const).map((option) => {
                const selected = mode === option.value;
                return (
                  <Pressable
                    key={option.value}
                    onPress={() => setMode(option.value)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`外观-${option.label}`}
                    style={[
                      styles.segmentedItem,
                      selected && styles.segmentedItemActive,
                    ]}
                  >
                    <ThemedText
                      style={[
                        styles.segmentedText,
                        selected && styles.segmentedTextActive,
                      ]}
                    >
                      {option.label}
                    </ThemedText>
                  </Pressable>
                );
              })}
            </View>
          </ThemedView>

          <ThemedView type="backgroundElement" style={styles.section}>
            <ThemedText type="subtitle">课表背景</ThemedText>

            <View style={styles.rowBetween}>
              <ThemedText>背景图片</ThemedText>
              <View style={styles.row}>
                <Pressable onPress={() => void pickBgImage()} style={styles.linkBtn}>
                  <ThemedText style={styles.linkText}>选择并裁剪</ThemedText>
                </Pressable>
                {bgImageUri && (
                  <Pressable onPress={() => void resetBgImage()} style={styles.linkBtn}>
                    <ThemedText style={styles.linkText}>恢复默认</ThemedText>
                  </Pressable>
                )}
              </View>
            </View>
            <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
              {bgImageUri ? '使用自定义图片' : '使用内置立绘'}
            </ThemedText>
            <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
              裁剪框匹配课表实际显示区域，可拖动图片或双指缩放。
            </ThemedText>

            <View style={styles.rowBetween}>
              <ThemedText>背景不透明度</ThemedText>
              <ThemedText themeColor="textSecondary">{Math.round(bgOpacity * 100)}%</ThemedText>
            </View>
            <Slider
              minimumValue={0.05}
              maximumValue={1}
              step={0.05}
              value={bgOpacity}
              onValueChange={(v) => void setBgOpacity(v)}
              minimumTrackTintColor="#4A90D9"
              maximumTrackTintColor="#ccc"
            />

            <View style={styles.rowBetween}>
              <ThemedText>课卡不透明度</ThemedText>
              <ThemedText themeColor="textSecondary">{Math.round(cardOpacity * 100)}%</ThemedText>
            </View>
            <Slider
              minimumValue={0.1}
              maximumValue={1}
              step={0.05}
              value={cardOpacity}
              onValueChange={(v) => void setCardOpacity(v)}
              minimumTrackTintColor="#4A90D9"
              maximumTrackTintColor="#ccc"
            />

            <View style={styles.rowBetween}>
              <ThemedText>启动页图片</ThemedText>
              <View style={styles.row}>
                <Pressable onPress={() => void pickSplashImage()} style={styles.linkBtn}>
                  <ThemedText style={styles.linkText}>选择并裁剪</ThemedText>
                </Pressable>
                {splashImageUri && (
                  <Pressable onPress={() => void resetSplashImage()} style={styles.linkBtn}>
                    <ThemedText style={styles.linkText}>恢复默认</ThemedText>
                  </Pressable>
                )}
              </View>
            </View>
            <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
              {splashImageUri ? '使用自定义图片' : '使用内置立绘'}
            </ThemedText>
            <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
              裁剪框匹配当前手机屏幕，可拖动图片或双指缩放。
            </ThemedText>
          </ThemedView>

          <ThemedView type="backgroundElement" style={styles.section}>
            <ThemedText type="subtitle">学期设置</ThemedText>

            <View style={styles.counterRow}>
              <ThemedText>本学期总周数</ThemedText>
              <View style={styles.counter}>
                <Pressable onPress={() => setSemesterWeeks(semesterWeeks - 1)} style={styles.counterBtn} accessibilityLabel="减少周数">
                  <ThemedText style={styles.counterBtnText}>−</ThemedText>
                </Pressable>
                <ThemedText style={styles.counterValue}>{semesterWeeks}</ThemedText>
                <Pressable onPress={() => setSemesterWeeks(semesterWeeks + 1)} style={styles.counterBtn} accessibilityLabel="增加周数">
                  <ThemedText style={styles.counterBtnText}>＋</ThemedText>
                </Pressable>
              </View>
            </View>

            <View style={styles.counterRow}>
              <ThemedText>一天最大节数</ThemedText>
              <View style={styles.counter}>
                <Pressable onPress={() => setMaxPeriods(maxPeriods - 1)} style={styles.counterBtn} accessibilityLabel="减少节数">
                  <ThemedText style={styles.counterBtnText}>−</ThemedText>
                </Pressable>
                <ThemedText style={styles.counterValue}>{maxPeriods}</ThemedText>
                <Pressable onPress={() => setMaxPeriods(maxPeriods + 1)} style={styles.counterBtn} accessibilityLabel="增加节数">
                  <ThemedText style={styles.counterBtnText}>＋</ThemedText>
                </Pressable>
              </View>
            </View>

            <Pressable
              onPress={() => void openScheduleModal()}
              accessibilityRole="button"
              accessibilityLabel="管理作息时间表"
              style={styles.scheduleEntryRow}
            >
              <View style={styles.scheduleEntryInfo}>
                <ThemedText>作息时间表</ThemedText>
                <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
                  第 1 节 {periodTimes[1] ?? '08:00'} 起 · 共 {maxPeriods} 节
                </ThemedText>
              </View>
              <View style={styles.scheduleEntryRight}>
                <ThemedText style={styles.linkText}>编辑</ThemedText>
                <Ionicons name="chevron-forward" size={16} color={theme.textSecondary} />
              </View>
            </Pressable>

            <View style={[styles.optionRow, styles.nonCurrentRow]}>
              <View style={styles.scheduleEntryInfo}>
                <ThemedText>显示非本周课程（灰显）</ThemedText>
                <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
                  开启后在空白时段以虚线灰底预览其他周次课程
                </ThemedText>
              </View>
              <Switch
                value={showNonCurrentWeek}
                onValueChange={(v) => void toggleShowNonCurrentWeek(v)}
                accessibilityLabel="显示非本周课程"
              />
            </View>
          </ThemedView>

          <ThemedView type="backgroundElement" style={styles.section}>
            <ThemedText type="subtitle">提醒</ThemedText>

            <View style={styles.optionRow}>
              <ThemedText>上课前提醒</ThemedText>
              <Switch
                value={notificationsEnabled}
                onValueChange={toggleNotifications}
              />
            </View>

            {notificationsEnabled && (
              <>
                <View style={styles.leadRow}>
                  <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
                    提前提醒时间：{leadMinutes} 分钟
                  </ThemedText>
                  <Pressable
                    onPress={() => setLeadModalVisible(true)}
                    accessibilityRole="button"
                    accessibilityLabel="自定义提前提醒时间"
                    style={styles.customButton}
                  >
                    <ThemedText style={styles.customButtonText}>自定义</ThemedText>
                  </Pressable>
                </View>

                {Platform.OS === 'android' && Number(Platform.Version) >= 31 && (
                  <View>
                    <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
                      如需准点提醒，请在系统设置的「闹钟与提醒」中允许课程表。
                    </ThemedText>
                    <Pressable onPress={openExactAlarmSettings} style={styles.testButton} accessibilityRole="button">
                      <ThemedText style={styles.testText}>打开闹钟与提醒设置</ThemedText>
                    </Pressable>
                  </View>
                )}

              </>
            )}

            {courses.length > 0 && notificationsEnabled && (
              <Pressable onPress={handleTestNotification} style={styles.testButton}>
                <Ionicons name="flask-outline" size={16} color="#4A90D9" style={styles.testIcon} />
                <ThemedText style={styles.testText}>发送测试通知</ThemedText>
              </Pressable>
            )}
          </ThemedView>

          {Platform.OS === 'android' && (
            <ThemedView type="backgroundElement" style={styles.section}>
              <ThemedText type="subtitle">桌面小组件</ThemedText>
              <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
                添加方式：长按桌面空白处 → 「插件」→ 找到「课程表」→ 拖到桌面。
              </ThemedText>
              <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
                小组件随课表变更即时更新，下课时自动刷新。
              </ThemedText>
            </ThemedView>
          )}

          <ThemedView type="backgroundElement" style={styles.section}>
            <ThemedText type="subtitle">数据</ThemedText>
            {importedFileName && (
              <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
                当前文件：{importedFileName}
              </ThemedText>
            )}
            <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
              共 {profiles.length} 份课表 · 当前课表 {courses.length} 门课程
            </ThemedText>
            <ThemedText themeColor="textSecondary" style={styles.fileInfo}>
              本地备份仅包含课表与作息/提醒设置，不包含任何教务账号密码。
            </ThemedText>
            <View style={styles.backupActionRow}>
              <Pressable
                onPress={() => void handleExportBackup()}
                disabled={backupBusy}
                accessibilityRole="button"
                accessibilityLabel="导出本地备份"
                style={[styles.backupBtn, { borderColor: '#4A90D9', backgroundColor: theme.background }, backupBusy && styles.checkUpdateBtnDisabled]}
              >
                <Ionicons name="share-outline" size={16} color="#4A90D9" />
                <ThemedText style={styles.testText}>导出备份</ThemedText>
              </Pressable>
              <Pressable
                onPress={() => void handleRestoreBackup()}
                disabled={backupBusy}
                accessibilityRole="button"
                accessibilityLabel="从备份恢复"
                style={[styles.backupBtn, { borderColor: '#4A90D9', backgroundColor: theme.background }, backupBusy && styles.checkUpdateBtnDisabled]}
              >
                <Ionicons name="download-outline" size={16} color="#4A90D9" />
                <ThemedText style={styles.testText}>恢复备份</ThemedText>
              </Pressable>
            </View>
            {Platform.OS === 'web' && (
              <input
                ref={webBackupInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  void file.text().then(text => confirmAndRestoreRaw(text, file.size));
                }}
              />
            )}
            {courses.length > 0 && (
              <Pressable onPress={handleClearCourses} style={styles.destructiveButton}>
                <Ionicons name="trash-outline" size={16} color="#E57373" style={styles.destructiveIcon} />
                <ThemedText style={styles.destructiveText}>清空所有课程数据</ThemedText>
              </Pressable>
            )}
          </ThemedView>

          <ThemedView type="backgroundElement" style={styles.section}>
            <ThemedText type="subtitle">关于</ThemedText>
            <View style={styles.rowBetween}>
              <ThemedText themeColor="textSecondary">课程表 {currentVersion ? `v${currentVersion}` : ''}</ThemedText>
              <Pressable
                onPress={() => void handleCheckUpdate()}
                disabled={checkingUpdate || applyingUpdate}
                accessibilityRole="button"
                accessibilityLabel="检查更新"
                style={[styles.checkUpdateBtn, (checkingUpdate || applyingUpdate) && styles.checkUpdateBtnDisabled]}
              >
                <ThemedText style={styles.checkUpdateText}>
                  {checkingUpdate ? '检查中…' : applyingUpdate ? '更新中…' : '检查更新'}
                </ThemedText>
              </Pressable>
            </View>
            <ThemedText themeColor="textSecondary" style={styles.hint}>
              基于 Expo + React Native 构建
            </ThemedText>
            {hotUpdateSupported && (
              <ThemedText themeColor="textSecondary" style={styles.hint}>
                更新通道：{updateChannel ?? 'default'} · runtime {runtimeVersion || currentVersion}
              </ThemedText>
            )}
          </ThemedView>
        </ScrollView>

        {leadModalVisible && (
          <LeadMinutesModal
            currentMinutes={leadMinutes}
            onSave={(minutes) => void handleLeadChange(minutes)}
            onClose={() => setLeadModalVisible(false)}
          />
        )}
        {scheduleModalVisible && (
          <PeriodScheduleModal
            visible={scheduleModalVisible}
            maxPeriods={maxPeriods}
            initialPeriodTimes={periodTimes}
            initialPeriodDurations={periodDurations}
            onSave={(nextTimes, nextDurations) => void handleSavePeriodSchedule(nextTimes, nextDurations)}
            onClose={() => setScheduleModalVisible(false)}
          />
        )}
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safe: { flex: 1, maxWidth: MaxContentWidth, width: '100%', alignSelf: 'center' },
  content: { padding: Spacing.four, gap: Spacing.four },
  section: { padding: Spacing.three, borderRadius: Spacing.two, gap: Spacing.two },
  optionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4 },
  segmentedGroup: {
    flexDirection: 'row',
    borderRadius: Spacing.two,
    borderWidth: 1,
    padding: 3,
    gap: 4,
  },
  segmentedItem: {
    flex: 1,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two - 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedItemActive: {
    backgroundColor: '#4A90D9',
  },
  segmentedText: {
    fontSize: 14,
    fontWeight: '500',
  },
  segmentedTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  fileInfo: { fontSize: 14 },
  hint: { marginTop: Spacing.one },
  destructiveButton: { padding: Spacing.two, borderWidth: 1, borderColor: '#E57373', alignItems: 'center', borderRadius: Spacing.two, marginTop: Spacing.two, flexDirection: 'row', gap: Spacing.one },
  destructiveIcon: {},
  destructiveText: { color: '#E57373', fontWeight: '600' },
  backupActionRow: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.one },
  backupBtn: {
    flex: 1,
    padding: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.two,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.one,
  },
  testButton: { padding: Spacing.two, borderWidth: 1, borderColor: '#4A90D9', alignItems: 'center', borderRadius: Spacing.two, marginTop: Spacing.two, flexDirection: 'row', gap: Spacing.one, backgroundColor: '#E6F4FE' },
  testIcon: {},
  testText: { color: '#4A90D9', fontWeight: '600' },
  leadRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: Spacing.two, gap: Spacing.two },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  counterRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 2 },
  counter: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  counterBtn: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: '#4A90D9', alignItems: 'center', justifyContent: 'center' },
  counterBtnText: { color: '#4A90D9', fontSize: 18, fontWeight: '700', lineHeight: 20 },
  counterValue: { minWidth: 28, textAlign: 'center', fontWeight: '600' },
  linkBtn: { paddingVertical: 2, paddingHorizontal: Spacing.two },
  linkText: { color: '#4A90D9', fontWeight: '600' },
  scheduleEntryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: Spacing.two,
    marginTop: Spacing.one,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(128,128,128,0.25)',
  },
  scheduleEntryInfo: { flex: 1, gap: 2 },
  scheduleEntryRight: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  nonCurrentRow: {
    paddingTop: Spacing.two,
    marginTop: Spacing.one,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(128,128,128,0.25)',
    gap: Spacing.two,
  },
  customButton: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.one + 2, borderRadius: 999, borderWidth: 1, borderColor: '#4A90D9' },
  customButtonText: { color: '#4A90D9', fontWeight: '600' },
  checkUpdateBtn: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.one + 2, borderRadius: 999, borderWidth: 1, borderColor: '#4A90D9' },
  checkUpdateBtnDisabled: { opacity: 0.5 },
  checkUpdateText: { color: '#4A90D9', fontWeight: '600' },
});

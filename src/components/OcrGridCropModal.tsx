import { useMemo, useState } from 'react';
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, View } from 'react-native';
import type { LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { Ionicons } from '@expo/vector-icons';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import type { OcrGridOptions } from '@/lib/importers/ocr-grid-builder';

export interface OcrGridCropModalProps {
  visible: boolean;
  imageUri: string;
  imageWidth: number;
  imageHeight: number;
  defaultPeriodsCount: number;
  recognizing?: boolean;
  onConfirm: (result: { croppedUri: string; options: OcrGridOptions }) => void;
  onCancel: () => void;
}

const MIN_SPAN = 0.12;
const SAFETY_MARGIN = 0.005;

function clamp(v: number, min: number, max: number): number {
  'worklet';
  return Math.min(max, Math.max(min, v));
}

export function OcrGridCropModal({
  visible,
  imageUri,
  imageWidth,
  imageHeight,
  defaultPeriodsCount,
  recognizing = false,
  onConfirm,
  onCancel,
}: OcrGridCropModalProps) {
  const [daysCount, setDaysCount] = useState<5 | 7>(7);
  const [periodsCount, setPeriodsCount] = useState(() =>
    Math.min(16, Math.max(6, Math.round(defaultPeriodsCount || 12))),
  );
  const [showGuides, setShowGuides] = useState(false);
  const [cropping, setCropping] = useState(false);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  // Normalized crop rectangle [0..1] relative to the displayed image rect.
  // Default trims ~5% top/bottom (status bar / toolbar) while keeping header & period col.
  const leftFrac = useSharedValue(0.02);
  const topFrac = useSharedValue(0.06);
  const rightFrac = useSharedValue(0.98);
  const bottomFrac = useSharedValue(0.90);

  const startLeft = useSharedValue(0.02);
  const startTop = useSharedValue(0.06);
  const startRight = useSharedValue(0.98);
  const startBottom = useSharedValue(0.90);

  const displayRect = useMemo(() => {
    if (stageSize.width <= 0 || stageSize.height <= 0 || imageWidth <= 0 || imageHeight <= 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    const imgAspect = imageWidth / imageHeight;
    const stageAspect = stageSize.width / stageSize.height;
    if (imgAspect > stageAspect) {
      const width = stageSize.width;
      const height = width / imgAspect;
      return { x: 0, y: (stageSize.height - height) / 2, width, height };
    }
    const height = stageSize.height;
    const width = height * imgAspect;
    return { x: (stageSize.width - width) / 2, y: 0, width, height };
  }, [stageSize.width, stageSize.height, imageWidth, imageHeight]);

  const rectW = Math.max(displayRect.width, 1);
  const rectH = Math.max(displayRect.height, 1);

  const makeEdgeGesture = (edges: { l?: boolean; r?: boolean; t?: boolean; b?: boolean; move?: boolean }) =>
    Gesture.Pan()
      .onBegin(() => {
        'worklet';
        startLeft.value = leftFrac.value;
        startTop.value = topFrac.value;
        startRight.value = rightFrac.value;
        startBottom.value = bottomFrac.value;
      })
      .onUpdate((e) => {
        'worklet';
        const dx = e.translationX / rectW;
        const dy = e.translationY / rectH;
        if (edges.move) {
          const w = startRight.value - startLeft.value;
          const h = startBottom.value - startTop.value;
          const nextL = clamp(startLeft.value + dx, 0, 1 - w);
          const nextT = clamp(startTop.value + dy, 0, 1 - h);
          leftFrac.value = nextL;
          rightFrac.value = nextL + w;
          topFrac.value = nextT;
          bottomFrac.value = nextT + h;
          return;
        }
        if (edges.l) leftFrac.value = clamp(startLeft.value + dx, 0, rightFrac.value - MIN_SPAN);
        if (edges.r) rightFrac.value = clamp(startRight.value + dx, leftFrac.value + MIN_SPAN, 1);
        if (edges.t) topFrac.value = clamp(startTop.value + dy, 0, bottomFrac.value - MIN_SPAN);
        if (edges.b) bottomFrac.value = clamp(startBottom.value + dy, topFrac.value + MIN_SPAN, 1);
      });

  const moveGesture = makeEdgeGesture({ move: true });
  const tlGesture = makeEdgeGesture({ l: true, t: true });
  const trGesture = makeEdgeGesture({ r: true, t: true });
  const blGesture = makeEdgeGesture({ l: true, b: true });
  const brGesture = makeEdgeGesture({ r: true, b: true });
  const topEdgeGesture = makeEdgeGesture({ t: true });
  const bottomEdgeGesture = makeEdgeGesture({ b: true });
  const leftEdgeGesture = makeEdgeGesture({ l: true });
  const rightEdgeGesture = makeEdgeGesture({ r: true });

  const cropBoxStyle = useAnimatedStyle(() => ({
    left: displayRect.x + leftFrac.value * displayRect.width,
    top: displayRect.y + topFrac.value * displayRect.height,
    width: Math.max(24, (rightFrac.value - leftFrac.value) * displayRect.width),
    height: Math.max(24, (bottomFrac.value - topFrac.value) * displayRect.height),
  }), [displayRect]);

  const onStageLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setStageSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }));
  };

  const handleConfirm = async () => {
    if (cropping || recognizing || imageWidth <= 0 || imageHeight <= 0) return;
    setCropping(true);
    try {
      const nx1 = Math.max(0, leftFrac.value - SAFETY_MARGIN);
      const ny1 = Math.max(0, topFrac.value - SAFETY_MARGIN);
      const nx2 = Math.min(1, rightFrac.value + SAFETY_MARGIN);
      const ny2 = Math.min(1, bottomFrac.value + SAFETY_MARGIN);

      const originX = Math.max(0, Math.floor(nx1 * imageWidth));
      const originY = Math.max(0, Math.floor(ny1 * imageHeight));
      const width = Math.max(32, Math.min(imageWidth - originX, Math.ceil((nx2 - nx1) * imageWidth)));
      const height = Math.max(32, Math.min(imageHeight - originY, Math.ceil((ny2 - ny1) * imageHeight)));

      // Lossless crop without forcing downscale — native engine handles tall tiling & crisp small text
      const manipulated = await manipulateAsync(
        imageUri,
        [{ crop: { originX, originY, width, height } }],
        { compress: 1, format: SaveFormat.PNG },
      );
      onConfirm({
        croppedUri: manipulated.uri,
        options: { daysCount, periodsCount },
      });
    } finally {
      setCropping(false);
    }
  };

  const busy = cropping || recognizing;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={busy ? undefined : onCancel}>
      <GestureHandlerRootView style={styles.root}>
        <SafeAreaView style={styles.safe}>
          <View style={styles.topBar}>
            <ThemedText style={styles.topHint}>
              拖动边框框选课表主体（建议包含顶部星期和左侧节次，避开状态栏与底部备注）
            </ThemedText>
          </View>

          <View style={styles.stage} onLayout={onStageLayout}>
            {displayRect.width > 0 && (
              <>
                <Image
                  source={{ uri: imageUri }}
                  style={{
                    position: 'absolute',
                    left: displayRect.x,
                    top: displayRect.y,
                    width: displayRect.width,
                    height: displayRect.height,
                  }}
                  resizeMode="contain"
                />

                <Animated.View style={[styles.cropBox, cropBoxStyle]}>
                  {/* Drag inside crop box to reposition */}
                  <GestureDetector gesture={moveGesture}>
                    <View style={StyleSheet.absoluteFill} />
                  </GestureDetector>

                  {/* Optional uniform guide lines (helpful for headless equal-row App screenshots) */}
                  {showGuides && (
                    <View style={StyleSheet.absoluteFill} pointerEvents="none">
                      {Array.from({ length: daysCount - 1 }, (_, idx) => (
                        <View
                          key={`v-${idx}`}
                          style={[
                            styles.guideV,
                            { left: `${((idx + 1) / daysCount) * 100}%` },
                          ]}
                        />
                      ))}
                      {Array.from({ length: periodsCount - 1 }, (_, idx) => (
                        <View
                          key={`h-${idx}`}
                          style={[
                            styles.guideH,
                            { top: `${((idx + 1) / periodsCount) * 100}%` },
                          ]}
                        />
                      ))}
                    </View>
                  )}

                  {/* Edge drag bars */}
                  <GestureDetector gesture={topEdgeGesture}>
                    <View style={[styles.edgeHit, styles.edgeTop]} />
                  </GestureDetector>
                  <GestureDetector gesture={bottomEdgeGesture}>
                    <View style={[styles.edgeHit, styles.edgeBottom]} />
                  </GestureDetector>
                  <GestureDetector gesture={leftEdgeGesture}>
                    <View style={[styles.edgeHit, styles.edgeLeft]} />
                  </GestureDetector>
                  <GestureDetector gesture={rightEdgeGesture}>
                    <View style={[styles.edgeHit, styles.edgeRight]} />
                  </GestureDetector>

                  {/* 4 corner handles */}
                  <GestureDetector gesture={tlGesture}>
                    <View style={[styles.cornerHit, styles.cornerTL]}>
                      <View style={styles.cornerDot} />
                    </View>
                  </GestureDetector>
                  <GestureDetector gesture={trGesture}>
                    <View style={[styles.cornerHit, styles.cornerTR]}>
                      <View style={styles.cornerDot} />
                    </View>
                  </GestureDetector>
                  <GestureDetector gesture={blGesture}>
                    <View style={[styles.cornerHit, styles.cornerBL]}>
                      <View style={styles.cornerDot} />
                    </View>
                  </GestureDetector>
                  <GestureDetector gesture={brGesture}>
                    <View style={[styles.cornerHit, styles.cornerBR]}>
                      <View style={styles.cornerDot} />
                    </View>
                  </GestureDetector>
                </Animated.View>
              </>
            )}
          </View>

          <View style={styles.controls}>
            <View style={styles.controlRow}>
              <View style={styles.segment}>
                {([7, 5] as const).map(n => (
                  <Pressable
                    key={n}
                    onPress={() => setDaysCount(n)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: daysCount === n }}
                    style={[styles.segBtn, daysCount === n && styles.segBtnActive]}
                  >
                    <ThemedText style={styles.segText}>{n === 7 ? '7列(周一~日)' : '5列(周一~五)'}</ThemedText>
                  </Pressable>
                ))}
              </View>

              <View style={styles.stepper}>
                <Pressable
                  onPress={() => setPeriodsCount(p => Math.max(6, p - 1))}
                  style={styles.stepBtn}
                  accessibilityLabel="减少节数"
                >
                  <ThemedText style={styles.stepBtnText}>−</ThemedText>
                </Pressable>
                <ThemedText style={styles.stepVal}>{periodsCount} 节</ThemedText>
                <Pressable
                  onPress={() => setPeriodsCount(p => Math.min(16, p + 1))}
                  style={styles.stepBtn}
                  accessibilityLabel="增加节数"
                >
                  <ThemedText style={styles.stepBtnText}>＋</ThemedText>
                </Pressable>
              </View>
            </View>

            <View style={styles.guideToggleRow}>
              <Pressable
                onPress={() => setShowGuides(v => !v)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: showGuides }}
                style={styles.guideToggleBtn}
              >
                <Ionicons
                  name={showGuides ? 'checkbox' : 'square-outline'}
                  size={18}
                  color={showGuides ? '#4A90D9' : '#A0AEC0'}
                />
                <ThemedText style={styles.guideToggleText}>
                  显示均分辅助线（仅无表头等高截图需要）
                </ThemedText>
              </Pressable>
            </View>

            <View style={styles.actionRow}>
              <Pressable
                onPress={onCancel}
                disabled={busy}
                style={[styles.actionBtn, styles.cancelBtn, busy && styles.disabled]}
              >
                <ThemedText style={styles.cancelText}>取消</ThemedText>
              </Pressable>
              <Pressable
                onPress={() => void handleConfirm()}
                disabled={busy}
                style={[styles.actionBtn, styles.confirmBtn, busy && styles.disabled]}
              >
                {busy ? (
                  <View style={styles.busyRow}>
                    <ActivityIndicator size="small" color="#FFFFFF" />
                    <ThemedText style={styles.confirmText}>离线识别中…</ThemedText>
                  </View>
                ) : (
                  <ThemedText style={styles.confirmText}>开始识别</ThemedText>
                )}
              </Pressable>
            </View>
          </View>
        </SafeAreaView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0E1217' },
  safe: { flex: 1 },
  topBar: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    backgroundColor: '#151B23',
  },
  topHint: { color: '#DCE4EE', fontSize: 12, lineHeight: 17, textAlign: 'center' },
  stage: { flex: 1, position: 'relative', overflow: 'hidden' },
  cropBox: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: '#4A90D9',
    backgroundColor: 'rgba(74, 144, 217, 0.08)',
  },
  guideV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 1,
    borderLeftWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(255,255,255,0.55)',
  },
  guideH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 1,
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(255,255,255,0.55)',
  },
  edgeHit: { position: 'absolute' },
  edgeTop: { top: -14, left: 20, right: 20, height: 28 },
  edgeBottom: { bottom: -14, left: 20, right: 20, height: 28 },
  edgeLeft: { left: -14, top: 20, bottom: 20, width: 28 },
  edgeRight: { right: -14, top: 20, bottom: 20, width: 28 },
  cornerHit: {
    position: 'absolute',
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cornerTL: { top: -17, left: -17 },
  cornerTR: { top: -17, right: -17 },
  cornerBL: { bottom: -17, left: -17 },
  cornerBR: { bottom: -17, right: -17 },
  cornerDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#4A90D9',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  controls: {
    backgroundColor: '#151B23',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    gap: Spacing.two,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.1)',
  },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  segment: {
    flexDirection: 'row',
    backgroundColor: '#0E1217',
    borderRadius: 8,
    padding: 2,
    gap: 2,
  },
  segBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  segBtnActive: { backgroundColor: '#4A90D9' },
  segText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#4A90D9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: { color: '#4A90D9', fontSize: 16, fontWeight: '700', lineHeight: 18 },
  stepVal: { color: '#FFFFFF', fontSize: 13, fontWeight: '600', minWidth: 38, textAlign: 'center' },
  guideToggleRow: { flexDirection: 'row', alignItems: 'center' },
  guideToggleBtn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  guideToggleText: { color: '#A0AEC0', fontSize: 12 },
  actionRow: { flexDirection: 'row', gap: Spacing.two },
  actionBtn: {
    flex: 1,
    paddingVertical: Spacing.two + 2,
    borderRadius: Spacing.two,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtn: { backgroundColor: '#252E3A' },
  confirmBtn: { backgroundColor: '#208AEF' },
  cancelText: { color: '#DCE4EE', fontWeight: '600' },
  confirmText: { color: '#FFFFFF', fontWeight: '700' },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  disabled: { opacity: 0.55 },
});

import { requireOptionalNativeModule } from 'expo-modules-core';
import type { OcrResult } from './src/types';

export type { OcrBoxPoint, OcrLine, OcrQuadBox, OcrResult } from './src/types';

interface ExpoPaddleOcrNativeModule {
  recognize(imageUri: string): Promise<OcrResult>;
  release(): Promise<void>;
}

let cachedModule: ExpoPaddleOcrNativeModule | null | undefined;

function getNativeModule(): ExpoPaddleOcrNativeModule | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    cachedModule = requireOptionalNativeModule<ExpoPaddleOcrNativeModule>('ExpoPaddleOcr');
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

/** Returns true when the native Android PaddleOCR module is compiled into this binary. */
export function isOcrNativeAvailable(): boolean {
  const mod = getNativeModule();
  return Boolean(mod && typeof mod.recognize === 'function');
}

/** Run offline PP-OCRv4 text detection and recognition on a cropped timetable image URI. */
export async function recognizeTimetableImage(uri: string): Promise<OcrResult> {
  const mod = getNativeModule();
  if (!mod || typeof mod.recognize !== 'function') {
    throw new Error('当前环境未包含离线 OCR 原生模块，请使用正式安装包（EAS Build）后再试。');
  }
  return await mod.recognize(uri);
}

/** Release native ONNX Runtime sessions held in memory. */
export async function releaseOcrEngine(): Promise<void> {
  const mod = getNativeModule();
  if (!mod || typeof mod.release !== 'function') return;
  await mod.release();
}

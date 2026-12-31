import type { OcrResult } from '../../modules/expo-paddle-ocr/src/types';

export type { OcrBoxPoint, OcrLine, OcrQuadBox, OcrResult } from '../../modules/expo-paddle-ocr/src/types';

export const isOcrNativeAvailable = jest.fn<boolean, []>(() => true);
export const recognizeTimetableImage = jest.fn<Promise<OcrResult>, [string]>(async () => ({
  imageWidth: 0,
  imageHeight: 0,
  elapsedMs: 0,
  lines: [],
}));
export const releaseOcrEngine = jest.fn<Promise<void>, []>(async () => undefined);

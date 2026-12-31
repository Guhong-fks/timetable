export type OcrBoxPoint = [number, number];

export type OcrQuadBox = [OcrBoxPoint, OcrBoxPoint, OcrBoxPoint, OcrBoxPoint];

export interface OcrLine {
  text: string;
  /** Mean token confidence in [0, 1]. */
  confidence: number;
  /** Clockwise 4-point polygon in cropped-image pixel coordinates: [lt, rt, rb, lb]. */
  box: OcrQuadBox;
  /** Optional median background RGB [0..255] sampled around the box perimeter. */
  bgRgb?: [number, number, number];
}

export interface OcrResult {
  imageWidth: number;
  imageHeight: number;
  elapsedMs: number;
  lines: OcrLine[];
}

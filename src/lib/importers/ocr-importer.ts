import {
  isOcrNativeAvailable,
  recognizeTimetableImage,
} from 'expo-paddle-ocr';
import { recognizeGridCells } from '@/lib/engine/recognizer';
import {
  buildGridCellsFromOcr,
  type OcrGridOptions,
} from '@/lib/importers/ocr-grid-builder';
import { ImportDiagnosticsError } from '@/lib/importers/timetable-importer';
import { ParseReport } from '@/lib/reporting/ParseReport';
import type { ReportWarning } from '@/lib/reporting/types';
import {
  coursesToTimetable,
  type ScheduledCourse,
  type TimetableData,
} from '@/types/timetable';

export interface OcrImportResult {
  courses: ScheduledCourse[];
  timetable: TimetableData;
  report: { warnings: ReportWarning[]; suggestions: string[] };
}

/**
 * Run offline PaddleOCR on a cropped timetable image, reconstruct exact logical
 * `GridCell[]`, and feed directly into `recognizeGridCells`.
 */
export async function parseTimetableImage(
  croppedUri: string,
  options: OcrGridOptions,
): Promise<OcrImportResult> {
  if (!isOcrNativeAvailable()) {
    throw new Error('当前环境不支持离线图片 OCR，请使用正式 Android 安装包（EAS Build）后再试。');
  }

  const report = ParseReport.getInstance();
  report.clear();

  const ocrResult = await recognizeTimetableImage(croppedUri);
  const { cells, meta } = buildGridCellsFromOcr(ocrResult, options, report);
  const courses = recognizeGridCells(cells, report);

  if (courses.length === 0) {
    throw new ImportDiagnosticsError(
      '未能从图片中识别出课程，请确认框选范围包含完整课表主体且文字清晰。',
      report.snapshot(),
      JSON.stringify({
        format: 'Offline Image OCR',
        imageSize: { width: ocrResult.imageWidth, height: ocrResult.imageHeight },
        elapsedMs: ocrResult.elapsedMs,
        options,
        meta,
        ocrLines: ocrResult.lines.slice(0, 120),
        cells: cells.slice(0, 80),
      }),
    );
  }

  // Screenshot-specific UX hint when no course carried explicit week info
  const hasExplicitWeekWarning = report
    .snapshot()
    .warnings.some(w => w.message.includes('未识别到周次'));
  const allFull18 = courses.every(
    c => c.weekList.length === 18 && c.weekList[0] === 1 && c.weekList[17] === 18,
  );
  if (hasExplicitWeekWarning && allFull18) {
    report.addWarningFromParts(
      'week',
      'info',
      '图片中未检测到周次信息，已默认按第 1-18 周导入，请在预览页核对。',
    );
  }

  return {
    courses,
    timetable: coursesToTimetable(courses),
    report: report.snapshot(),
  };
}

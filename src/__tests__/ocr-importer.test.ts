import * as paddleOcr from 'expo-paddle-ocr';
import { parseTimetableImage } from '@/lib/importers/ocr-importer';
import { ImportDiagnosticsError } from '@/lib/importers/timetable-importer';
import { WeekDay } from '@/types/timetable';

const mockIsAvailable = paddleOcr.isOcrNativeAvailable as jest.MockedFunction<
  typeof paddleOcr.isOcrNativeAvailable
>;
const mockRecognize = paddleOcr.recognizeTimetableImage as jest.MockedFunction<
  typeof paddleOcr.recognizeTimetableImage
>;

describe('parseTimetableImage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAvailable.mockReturnValue(true);
  });

  it('throws a friendly Chinese error when the native OCR module is unavailable', async () => {
    mockIsAvailable.mockReturnValue(false);
    await expect(
      parseTimetableImage('file:///tmp/crop.jpg', { daysCount: 7, periodsCount: 12 }),
    ).rejects.toThrow('离线图片 OCR');
  });

  it('throws ImportDiagnosticsError with diagnostic payload when no courses are recognized', async () => {
    mockRecognize.mockResolvedValueOnce({
      imageWidth: 700,
      imageHeight: 1200,
      elapsedMs: 120,
      lines: [],
    });

    await expect(
      parseTimetableImage('file:///tmp/empty.jpg', { daysCount: 7, periodsCount: 12 }),
    ).rejects.toBeInstanceOf(ImportDiagnosticsError);

    try {
      mockRecognize.mockResolvedValueOnce({
        imageWidth: 700,
        imageHeight: 1200,
        elapsedMs: 120,
        lines: [],
      });
      await parseTimetableImage('file:///tmp/empty.jpg', { daysCount: 7, periodsCount: 12 });
    } catch (err) {
      expect(err).toBeInstanceOf(ImportDiagnosticsError);
      const diag = JSON.parse((err as ImportDiagnosticsError).diagnostics ?? '{}');
      expect(diag.format).toBe('Offline Image OCR');
      expect(diag.imageSize).toEqual({ width: 700, height: 1200 });
    }
  });

  it('parses OCR output into ScheduledCourse[] and emits a default-week hint when weeks are absent', async () => {
    mockRecognize.mockResolvedValueOnce({
      imageWidth: 700,
      imageHeight: 1200,
      elapsedMs: 410,
      lines: [
        {
          text: '操作系统',
          confidence: 0.95,
          box: [[10, 20], [90, 20], [90, 42], [10, 42]],
        },
        {
          text: '软件楼302',
          confidence: 0.93,
          box: [[10, 46], [90, 46], [90, 68], [10, 68]],
        },
      ],
    });

    const result = await parseTimetableImage('file:///tmp/app.jpg', {
      daysCount: 7,
      periodsCount: 12,
    });

    expect(result.courses).toHaveLength(1);
    expect(result.courses[0].name).toBe('操作系统');
    expect(result.courses[0].day).toBe(WeekDay.MONDAY);
    expect(result.courses[0].startPeriod).toBe(1);
    expect(result.report.warnings.some(w => w.message.includes('默认按第 1-18 周'))).toBe(true);
  });
});

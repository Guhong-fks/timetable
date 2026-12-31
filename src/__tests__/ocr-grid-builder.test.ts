import type { OcrLine, OcrResult } from 'expo-paddle-ocr';
import { recognizeGridCells } from '@/lib/engine/recognizer';
import {
  buildGridCellsFromOcr,
  dewrapClusterRows,
  fixStructuredOcrTypos,
} from '@/lib/importers/ocr-grid-builder';
import { ParseReport } from '@/lib/reporting/ParseReport';
import { WeekDay } from '@/types/timetable';

function boxLine(
  text: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  opts: { confidence?: number; bgRgb?: [number, number, number] } = {},
): OcrLine {
  return {
    text,
    confidence: opts.confidence ?? 0.96,
    box: [
      [x1, y1],
      [x2, y1],
      [x2, y2],
      [x1, y2],
    ],
    ...(opts.bgRgb ? { bgRgb: opts.bgRgb } : {}),
  };
}

describe('ocr-grid-builder — multi-style & edge-case coverage', () => {
  it('Scenario 1: handles uneven web-table rows with missed left digits, soft wraps, Tue/Sat same-name courses, and footer note', () => {
    const PINK: [number, number, number] = [250, 224, 226];
    const BLUE: [number, number, number] = [214, 234, 248];
    const GREEN: [number, number, number] = [212, 239, 223];

    // 7 days (x: 60..840, colWidth=111.4), left period col x: 0..60
    const colX = (dayIdx: number) => [64 + dayIdx * 110, 166 + dayIdx * 110] as const;

    const lines: OcrLine[] = [
      // Header row (y: 10..40)
      ...['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'].map((label, idx) => {
        const [x1, x2] = colX(idx);
        return boxLine(label, x1 + 20, 12, x2 - 20, 38);
      }),
      // Left period column: deliberately MISS digits 3, 4, 5, and 8 (low-contrast dark background)
      boxLine('1', 15, 70, 38, 92),
      boxLine('2', 15, 160, 38, 182),
      // (3, 4, 5 omitted on purpose — row 3 is stretched super tall: y=210..760!)
      boxLine('6', 15, 795, 38, 817),
      boxLine('7', 15, 865, 38, 887),
      // (8 omitted on purpose — row 8 is tall: y=920..1200!)
      boxLine('9', 15, 1220, 38, 1242),
      boxLine('10', 15, 1265, 38, 1287),
      boxLine('11', 15, 1320, 38, 1342),
      boxLine('12', 15, 1410, 38, 1432),
      boxLine('13', 15, 1495, 38, 1517),

      // Monday 1-2 (pink) with wrapped course code & wrapped room number B31 + 6
      boxLine('大学物理A（下）', colX(0)[0], 50, colX(0)[1], 68, { bgRgb: PINK }),
      boxLine('202620271-GG3200', colX(0)[0], 72, colX(0)[1], 90, { bgRgb: PINK }),
      boxLine('8.097', colX(0)[0], 94, colX(0)[0] + 45, 112, { bgRgb: PINK }),
      boxLine('(1~18周)(1-2节) 磬', colX(0)[0], 116, colX(0)[1], 134, { bgRgb: PINK }),
      boxLine('苑校区 博学北楼B31', colX(0)[0], 138, colX(0)[1], 156, { bgRgb: PINK }),
      boxLine('6 何天博', colX(0)[0], 160, colX(0)[0] + 70, 178, { bgRgb: PINK }),

      // Monday 3-5 (blue, stretched tall) with split `(3-5` + `节)` across lines
      boxLine('数字电路与逻辑设计', colX(0)[0], 220, colX(0)[1], 238, { bgRgb: BLUE }),
      boxLine('202620271-ZH35091.001', colX(0)[0], 242, colX(0)[1], 260, { bgRgb: BLUE }),
      boxLine('(2~9,11~15周) (3-5', colX(0)[0], 264, colX(0)[1], 282, { bgRgb: BLUE }),
      boxLine('节) 磬苑校区 博学南楼D405', colX(0)[0], 286, colX(0)[1], 304, { bgRgb: BLUE }),
      boxLine('程鸿', colX(0)[0], 308, colX(0)[0] + 45, 326, { bgRgb: BLUE }),

      // Tuesday 3-5 (green) — SAME course name as Saturday 3-5 to test zero colIndex drift!
      boxLine('复变函数与数理方程', colX(1)[0], 220, colX(1)[1], 238, { bgRgb: GREEN }),
      boxLine('(1~18周)(3-5节)', colX(1)[0], 242, colX(1)[1], 260, { bgRgb: GREEN }),
      boxLine('博学北楼C101 黄志祥', colX(1)[0], 264, colX(1)[1], 282, { bgRgb: GREEN }),

      // Saturday 3-5 (green) — SAME course name as Tuesday 3-5
      boxLine('复变函数与数理方程', colX(5)[0], 220, colX(5)[1], 238, { bgRgb: GREEN }),
      boxLine('(5周)(3-5节)', colX(5)[0], 242, colX(5)[1], 260, { bgRgb: GREEN }),
      boxLine('博学北楼C101 黄志祥', colX(5)[0], 264, colX(5)[1], 282, { bgRgb: GREEN }),

      // Thursday 6-7 (pink)
      boxLine('大学物理A（下）', colX(3)[0], 780, colX(3)[1], 798, { bgRgb: PINK }),
      boxLine('(1~18周)(6-7节)', colX(3)[0], 802, colX(3)[1], 820, { bgRgb: PINK }),
      boxLine('博学北楼B316 何天博', colX(3)[0], 824, colX(3)[1], 842, { bgRgb: PINK }),

      // Table-external footer note at bottom (must be stripped, not turned into a course)
      boxLine('备注: 1.国家安全教育 202620271-GG18002.123 董梦雯', 15, 1560, 480, 1582),
    ];

    const ocr: OcrResult = { imageWidth: 850, imageHeight: 1600, elapsedMs: 620, lines };
    const report = ParseReport.getInstance();
    report.clear();

    const { cells, meta } = buildGridCellsFromOcr(ocr, { daysCount: 7, periodsCount: 13 }, report);
    expect(meta.headerDetected).toBe(true);
    expect(meta.textCalibratedBoundaries).toBeGreaterThanOrEqual(1);

    const courses = recognizeGridCells(cells, report);
    expect(courses.some(c => c.name.includes('国家安全教育'))).toBe(false);

    const monPhys = courses.find(c => c.day === WeekDay.MONDAY && c.name.includes('大学物理A'));
    expect(monPhys).toBeDefined();
    expect(monPhys!.startPeriod).toBe(1);
    expect(monPhys!.endPeriod).toBe(2);
    expect(monPhys!.location.address).toContain('B316');
    expect(monPhys!.teacher.name).toBe('何天博');

    const monDig = courses.find(c => c.day === WeekDay.MONDAY && c.name.includes('数字电路'));
    expect(monDig).toBeDefined();
    expect(monDig!.startPeriod).toBe(3);
    expect(monDig!.endPeriod).toBe(5);
    expect(monDig!.weekList).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15]);

    // Verify Tuesday and Saturday same-name courses stay strictly separate
    const tueMath = courses.find(c => c.day === WeekDay.TUESDAY && c.name.includes('复变函数'));
    const satMath = courses.find(c => c.day === WeekDay.SATURDAY && c.name.includes('复变函数'));
    expect(tueMath).toBeDefined();
    expect(satMath).toBeDefined();
    expect(tueMath!.weekList).toHaveLength(18);
    expect(satMath!.weekList).toEqual([5]);
  });

  it('Scenario 2: handles uniform headless App screenshots (no header, no period digits, no weeks)', () => {
    // 7 cols across 700px (100px each), 12 equal rows across 1200px (100px each)
    const lines: OcrLine[] = [
      // Monday periods 1-2 (y: 15..180)
      boxLine('高等数学', 10, 20, 90, 42),
      boxLine('逸夫楼201', 10, 50, 90, 72),
      // Wednesday periods 5-6 (y: 415..580)
      boxLine('数据结构', 210, 420, 290, 442),
      boxLine('计算机楼305', 210, 450, 290, 472),
    ];

    const ocr: OcrResult = { imageWidth: 700, imageHeight: 1200, elapsedMs: 310, lines };
    const report = ParseReport.getInstance();
    report.clear();

    const { cells, meta } = buildGridCellsFromOcr(ocr, { daysCount: 7, periodsCount: 12 }, report);
    expect(meta.headerDetected).toBe(false);
    expect(meta.periodAnchorCount).toBe(0);

    const courses = recognizeGridCells(cells, report);
    expect(courses).toHaveLength(2);

    const math = courses.find(c => c.name === '高等数学')!;
    expect(math.day).toBe(WeekDay.MONDAY);
    expect(math.startPeriod).toBe(1);
    expect(math.weekList).toHaveLength(18); // default full semester

    const ds = courses.find(c => c.name === '数据结构')!;
    expect(ds.day).toBe(WeekDay.WEDNESDAY);
    expect(ds.startPeriod).toBe(5);
  });

  it('Scenario 3: splits vertically adjacent different-colored cards in the same column without empty gap', () => {
    const PINK: [number, number, number] = [250, 224, 226];
    const BLUE: [number, number, number] = [214, 234, 248];
    const lines: OcrLine[] = [
      // Card 1: periods 1-2 (pink)
      boxLine('高等数学', 10, 20, 95, 42, { bgRgb: PINK }),
      boxLine('(1-16周)(1-2节)', 10, 46, 95, 68, { bgRgb: PINK }),
      boxLine('教101 张老师', 10, 72, 95, 94, { bgRgb: PINK }),
      // Card 2: periods 3-4 (blue) immediately below (gap = 6px < medianLineH * 1.1)
      boxLine('线性代数', 10, 100, 95, 122, { bgRgb: BLUE }),
      boxLine('(1-16周)(3-4节)', 10, 126, 95, 148, { bgRgb: BLUE }),
      boxLine('教202 李老师', 10, 152, 95, 174, { bgRgb: BLUE }),
    ];

    const ocr: OcrResult = { imageWidth: 700, imageHeight: 800, elapsedMs: 200, lines };
    const report = ParseReport.getInstance();
    report.clear();

    const { cells, meta } = buildGridCellsFromOcr(ocr, { daysCount: 7, periodsCount: 8 }, report);
    expect(meta.clusterCount).toBe(2);

    const courses = recognizeGridCells(cells, report);
    expect(courses).toHaveLength(2);
    expect(courses.map(c => c.name).sort()).toEqual(['线性代数', '高等数学']);
    expect(courses.find(c => c.name === '高等数学')!.endPeriod).toBe(2);
    expect(courses.find(c => c.name === '线性代数')!.startPeriod).toBe(3);
  });

  it('Scenario 4: multi-course cell with same background + wide trailing class line + inline gray subtitle wrap', () => {
    const PURPLE: [number, number, number] = [235, 224, 250];
    // Same-background cluster containing two stacked courses on Wednesday 8-10:
    // Course 1 ends with a full-width class line (`25级电子信息工程4班`, width 92px of 100px col!)
    // Course 2 starts with plain Chinese title `形势与政策` + inline gray badge `形势与` / `政策（三）`,
    // followed by its course code on the next line.
    const lines: OcrLine[] = [
      boxLine('电子线路实验', 205, 800, 295, 820, { bgRgb: PURPLE }),
      boxLine('202620271-ZH35204.001', 205, 824, 295, 844, { bgRgb: PURPLE }),
      boxLine('(9~14,16周)(8-10节) 笃行北楼A409 方欣', 205, 848, 295, 868, { bgRgb: PURPLE }),
      boxLine('25级电子信息工程4班', 205, 872, 297, 892, { bgRgb: PURPLE }),
      // Second course in the SAME color card — guardrails must NOT glue this onto `...4班`!
      boxLine('形势与政策', 205, 896, 260, 916, { bgRgb: PURPLE }),
      boxLine('形势与', 262, 897, 296, 915, { bgRgb: PURPLE }),
      boxLine('政策（三）', 205, 920, 262, 938, { bgRgb: PURPLE }),
      boxLine('202620271-GG61017.296', 205, 942, 295, 962, { bgRgb: PURPLE }),
      boxLine('(18周)(8-10节) 博学北楼B101 杨增菊', 205, 966, 295, 986, { bgRgb: PURPLE }),
    ];

    const ocr: OcrResult = { imageWidth: 700, imageHeight: 1300, elapsedMs: 250, lines };
    const report = ParseReport.getInstance();
    report.clear();

    const { cells } = buildGridCellsFromOcr(ocr, { daysCount: 7, periodsCount: 13 }, report);
    const wedCell = cells.find(c => c.colIndex === 3 && c.rowIndex === 8);
    expect(wedCell).toBeDefined();
    // Guardrail verified: `25级电子信息工程4班` stayed separated from `形势与政策`
    expect(wedCell!.text).toContain('25级电子信息工程4班\n形势与政策');

    const courses = recognizeGridCells(cells, report);
    expect(courses.some(c => c.name.includes('电子线路实验'))).toBe(true);
    expect(courses.some(c => c.name.includes('形势与政策'))).toBe(true);
  });

  it('Scenario 5: supports 5-day mode, period 14 courses, low-confidence filtering, and safe typo correction', () => {
    // Typo correction keeps Roman numerals in course names untouched while fixing week specs
    expect(fixStructuredOcrTypos('大学英语（A）III (l-1O周)(1-2节)')).toBe(
      '大学英语（A）III (1-10周)(1-2节)',
    );
    expect(fixStructuredOcrTypos('大学物理I (| - 8周)')).toBe('大学物理I (1 - 8周)');

    // Dewrapper joins unclosed parens cleanly
    const joined = dewrapClusterRows(
      [
        { text: '晚间选修课', x1: 0, y1: 0, x2: 80, y2: 18, cy: 9, w: 80, h: 18 },
        { text: '(l-1O周)(14', x1: 0, y1: 22, x2: 90, y2: 40, cy: 31, w: 90, h: 18 },
        { text: '节) 东区101 王老师', x1: 0, y1: 44, x2: 95, y2: 62, cy: 53, w: 95, h: 18 },
      ],
      100,
    );
    expect(joined[1]).toBe('(1-10周)(14节) 东区101 王老师');

    // 5-day grid with period 14 course and low-confidence noise
    const lines: OcrLine[] = [
      boxLine('噪点文字', 10, 10, 50, 25, { confidence: 0.2 }),
      boxLine('晚间选修课', 410, 1310, 490, 1330, { confidence: 0.92 }),
      boxLine('(l-1O周)(14节)', 410, 1334, 490, 1354, { confidence: 0.92 }),
      boxLine('东区101 王老师', 410, 1358, 490, 1378, { confidence: 0.92 }),
    ];

    const ocr: OcrResult = { imageWidth: 500, imageHeight: 1400, elapsedMs: 180, lines };
    const report = ParseReport.getInstance();
    report.clear();

    const { cells, meta } = buildGridCellsFromOcr(ocr, { daysCount: 5, periodsCount: 14 }, report);
    expect(meta.effectiveDays).toBe(5);
    expect(meta.droppedLowConfidence).toBe(1);

    const courses = recognizeGridCells(cells, report);
    expect(courses).toHaveLength(1);
    expect(courses[0].day).toBe(WeekDay.FRIDAY);
    expect(courses[0].startPeriod).toBe(14);
    expect(courses[0].endPeriod).toBe(14);
    expect(courses[0].weekList).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('Scenario 6: handles OCR-typical wrapped titles, space-less room+teacher, multi-segment weeks, and orphan class tails', () => {
    expect(fixStructuredOcrTypos('(1-3.5-18周)(1-2节)')).toBe('(1-3,5-18周)(1-2节)');

    const CARD: [number, number, number] = [232, 236, 244];
    const lines: OcrLine[] = [
      boxLine('星期一', 95, 16, 145, 34),
      boxLine('星期二', 210, 16, 260, 34),
      boxLine('星期三', 325, 16, 375, 34),
      boxLine('星期四', 440, 16, 490, 34),
      boxLine('星期五', 555, 16, 605, 34),

      // Wrapped 2-line title + dot-wrapped code + multi-segment weeks + space-less room+teacher
      boxLine('数字电路与逻辑', 64, 60, 156, 76, { bgRgb: CARD }),
      boxLine('设计', 64, 78, 94, 94, { bgRgb: CARD }),
      boxLine('202620271-ZH35091.', 64, 96, 166, 112, { bgRgb: CARD }),
      boxLine('001', 64, 114, 88, 130, { bgRgb: CARD }),
      boxLine('（1周）（3-5节）基苑校区博学南楼D304（灵活多变）程鸿', 64, 132, 166, 148, { bgRgb: CARD }),
      boxLine('（2-9.11~15周）（3-5节）基苑校区博学南楼D405程鸿', 64, 150, 166, 166, { bgRgb: CARD }),
      boxLine('（17~18周）（3-5节）基苑校区博学北楼B112程鸿', 64, 168, 166, 184, { bgRgb: CARD }),
      // Dropped low-confidence char creating a gap before class tail -> must not spawn ghost course
      boxLine('噪', 64, 186, 76, 200, { confidence: 0.35, bgRgb: CARD }),
      boxLine('25级电子信息工程拔尖班', 64, 204, 166, 220, { bgRgb: CARD }),

      // Unclosed bracket must NOT swallow following class line
      boxLine('大学物理实验A', 180, 300, 270, 316, { bgRgb: CARD }),
      boxLine('（下）', 180, 318, 210, 334, { bgRgb: CARD }),
      boxLine('202620271-GG32010.061', 180, 336, 282, 352, { bgRgb: CARD }),
      boxLine('（2周）（6-9节）馨苑校区笃行北楼A楼[实验中心王章银/王蓉蓉', 180, 354, 282, 370, { bgRgb: CARD }),
      boxLine('25级电子信息工程3班', 180, 372, 282, 388, { bgRgb: CARD }),
    ];

    const ocr: OcrResult = { imageWidth: 640, imageHeight: 700, elapsedMs: 320, lines };
    const report = ParseReport.getInstance();
    report.clear();

    const { cells } = buildGridCellsFromOcr(ocr, { daysCount: 5, periodsCount: 13 }, report);
    const courses = recognizeGridCells(cells, report);

    expect(courses).toHaveLength(2);

    const digital = courses.find(c => c.day === WeekDay.MONDAY)!;
    expect(digital.name).toBe('数字电路与逻辑设计');
    expect(digital.startPeriod).toBe(3);
    expect(digital.endPeriod).toBe(5);
    expect(digital.teacher?.name).toBe('程鸿');
    expect(digital.location.address).toContain('博学南楼D304');
    expect(digital.weekList).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 17, 18]);

    const exp = courses.find(c => c.day === WeekDay.TUESDAY)!;
    expect(exp.name).toBe('大学物理实验A');
    expect(exp.location.address).not.toContain('25级');
  });
});

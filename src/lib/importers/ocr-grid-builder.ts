import type { OcrLine, OcrResult } from 'expo-paddle-ocr';
import { MAX_GRID_PERIOD, type GridCell } from '@/lib/engine/tableGrid';
import { sanitizeInput } from '@/lib/importers/parsers';
import type { ParseReport } from '@/lib/reporting/ParseReport';
import { WeekDay } from '@/types/timetable';

export interface OcrGridOptions {
  /** Fallback day column count when the cropped image has no weekday header row. */
  daysCount: 5 | 7;
  /** Fallback period count when neither left period digits nor text period markers exist. */
  periodsCount: number;
  /** Minimum OCR confidence in [0, 1]; boxes below this are dropped. Defaults to 0.45. */
  minConfidence?: number;
}

export interface OcrGridBuildMeta {
  effectiveDays: 5 | 7;
  totalPeriods: number;
  headerDetected: boolean;
  periodAnchorCount: number;
  textCalibratedBoundaries: number;
  clusterCount: number;
  droppedLowConfidence: number;
}

export interface OcrGridBuildResult {
  cells: GridCell[];
  meta: OcrGridBuildMeta;
}

interface NormalizedBox {
  text: string;
  confidence: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  bgRgb?: [number, number, number];
}

interface VisualRow {
  text: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cy: number;
  w: number;
  h: number;
  bgRgb?: [number, number, number];
}

interface CardCluster {
  dayIdx: number;
  rows: VisualRow[];
  lines: string[];
  text: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  explicitPeriods: { start: number; end: number } | null;
}

const DAY_ORDER: readonly WeekDay[] = [
  WeekDay.MONDAY,
  WeekDay.TUESDAY,
  WeekDay.WEDNESDAY,
  WeekDay.THURSDAY,
  WeekDay.FRIDAY,
  WeekDay.SATURDAY,
  WeekDay.SUNDAY,
];

const DAY_HEADER_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

const DAY_KEYWORD_ENTRIES: readonly (readonly [string, number])[] = [
  ['星期一', 0], ['周一', 0], ['Monday', 0], ['Mon', 0],
  ['星期二', 1], ['周二', 1], ['Tuesday', 1], ['Tue', 1],
  ['星期三', 2], ['周三', 2], ['Wednesday', 2], ['Wed', 2],
  ['星期四', 3], ['周四', 3], ['Thursday', 3], ['Thu', 3],
  ['星期五', 4], ['周五', 4], ['Friday', 4], ['Fri', 4],
  ['星期六', 5], ['周六', 5], ['Saturday', 5], ['Sat', 5],
  ['星期日', 6], ['星期天', 6], ['周日', 6], ['周天', 6], ['Sunday', 6], ['Sun', 6],
];

const CODE_ANY = /\d{7,10}-[A-Za-z0-9]{2,8}(\.\d{1,3})?/;
const PERIOD_RANGE_RE = /[(（]\s*(\d{1,2})\s*[-~～—–]\s*(\d{1,2})\s*节\s*[)）]/;
const PERIOD_SINGLE_RE = /[(（]\s*(\d{1,2})\s*节\s*[)）]/;
const PERIOD_ANCHOR_RE = /^第?\s*(\d{1,2})\s*节?$/;
const FOOTER_NOTE_RE = /^备注\s*[:：]/;
const CLASS_END_SUFFIX_RE = /(?:班|级|全校|专业)\s*$/;
const CLASS_START_RE = /^(?:\d{2,4}级|全校$|班级|教学班)/;
const PREV_METADATA_HINT_RE = /(?:校区|楼|室|场|馆|周|节|教师|地点|教学班|学分|\d{4,})/;
const LOCATION_LINE_START_RE = /^(?:@|[\u4e00-\u9fa5]{1,6}(?:校区|楼|室|场|馆|球场|中心)[A-Za-z0-9\-一二三四五六七八九十]|(?:东|西|南|北|主|新|老)区\d)/;
const WEEK_OR_PERIOD_START_RE = /^[(（]\s*[\dlI|]/;
const CONTINUATION_START_RE = /^(?:节|周)?[)）\]】]/;
const TITLE_PAREN_SUFFIX_RE = /^[(（][^0-9周节]{1,5}[)）]$/;
const TRAILING_CONNECTOR_RE = /[-~～—–/、,:：]$/;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function median(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function rgbDistance(a?: [number, number, number], b?: [number, number, number]): number {
  if (!a || !b) return 0;
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function matchDayIndex(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 12) return null;
  for (const [kw, idx] of DAY_KEYWORD_ENTRIES) {
    if (trimmed.includes(kw)) return idx;
  }
  return null;
}

function normalizeBox(line: OcrLine): NormalizedBox | null {
  const cleaned = sanitizeInput(line.text ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!cleaned) return null;
  const xs = line.box.map(pt => pt[0]);
  const ys = line.box.map(pt => pt[1]);
  const x1 = Math.min(...xs);
  const x2 = Math.max(...xs);
  const y1 = Math.min(...ys);
  const y2 = Math.max(...ys);
  const w = Math.max(1, x2 - x1);
  const h = Math.max(1, y2 - y1);
  return {
    text: cleaned,
    confidence: line.confidence,
    x1,
    y1,
    x2,
    y2,
    cx: (x1 + x2) / 2,
    cy: (y1 + y2) / 2,
    w,
    h,
    bgRgb: line.bgRgb,
  };
}

function hasUnclosedBracket(text: string): boolean {
  const pairs: readonly [RegExp, RegExp][] = [
    [/[(（]/g, /[)）]/g],
    [/[\[【]/g, /[\]】]/g],
  ];
  for (const [openRe, closeRe] of pairs) {
    const opens = (text.match(openRe) ?? []).length;
    const closes = (text.match(closeRe) ?? []).length;
    if (opens > closes) return true;
  }
  return false;
}

/**
 * Fix common OCR confusions ONLY inside structured week/period parentheticals
 * (e.g. `(l-16周)` → `(1-16周)`, `(1-1O周)` → `(1-10周)`), never touching
 * Roman numerals or English letters inside course names.
 */
export function fixStructuredOcrTypos(text: string): string {
  return text.replace(/([(（][^()（）]{1,40}[周节][^()（）]{0,12}[)）])/g, (segment) => {
    let fixed = segment;
    // Normalize [lI|] when adjacent to range dashes or digits inside week/period spans
    fixed = fixed.replace(/(?<=[(（,，、\s-~～—–])[lI|](?=\s*[-~～—–\d周节])/g, '1');
    fixed = fixed.replace(/(?<=\d)[lI|](?=\s*[-~～—–\d,，、周节])/g, '1');
    // Normalize letter O/o to digit 0 when attached to digits inside week/period spans
    fixed = fixed.replace(/(?<=\d)[Oo](?=\d|[-~～—–,，、周节)）])/g, '0');
    fixed = fixed.replace(/(?<=[-–—~～,，、(（\s])[Oo](?=\d)/g, '0');
    // Normalize OCR-misread decimal dots between digits inside week lists (e.g. `1-3.5-18周` → `1-3,5-18周`)
    if (fixed.includes('周')) {
      fixed = fixed.replace(/(?<=\d)\.(?=\d)/g, ',');
    }
    return fixed;
  });
}

function isTruncatedAlnumContinuation(prevText: string, currText: string): boolean {
  // Course code wrapped mid-number or right after dot: `202620271-GG3200` + `8.097`, `202620271-ZJ35074.` + `001`
  if (/\d{6,}-[A-Za-z0-9]+\.?$/.test(prevText) && /^[A-Za-z0-9.]/.test(currText)) return true;
  // Room/building number wrapped mid-digits: `博学北楼B31` + `6 何天博`
  if (/[A-Za-z]\d{1,3}$/.test(prevText) && /^\d/.test(currText)) return true;
  return false;
}

/**
 * Re-join soft-wrapped visual lines inside a course card cluster using two
 * tiers: high-confidence structural joins + guarded wide-line joins that never
 * glue a second stacked course onto the end of the previous course.
 */
export function dewrapClusterRows(rows: VisualRow[], colWidth: number): string[] {
  if (rows.length === 0) return [];
  // Only tighten colWidth slightly when a dense multi-line card (4+ rows) lives
  // inside a narrower edge column; never shrink colWidth for compact 2-3 line cards.
  const maxRowW = Math.max(...rows.map(r => r.w));
  const effectiveColW = colWidth > 0
    ? (rows.length >= 4 && maxRowW >= colWidth * 0.65 && maxRowW < colWidth * 0.92
        ? Math.min(colWidth, maxRowW * 1.06)
        : colWidth)
    : maxRowW;
  const joined: { text: string; lastRow: VisualRow }[] = [{ text: rows[0].text, lastRow: rows[0] }];

  for (let i = 1; i < rows.length; i++) {
    const curr = rows[i];
    const next = rows[i + 1];
    const prevEntry = joined[joined.length - 1];
    const prevText = prevEntry.text;
    const prevRow = prevEntry.lastRow;

    const prevLooksLikeMetaOrTail =
      CLASS_END_SUFFIX_RE.test(prevText) ||
      PREV_METADATA_HINT_RE.test(prevText) ||
      CODE_ANY.test(prevText);
    const currStartsMeta =
      CODE_ANY.test(curr.text) ||
      WEEK_OR_PERIOD_START_RE.test(curr.text);
    const currStartsClassOrScope = CLASS_START_RE.test(curr.text);
    const currStartsStandaloneLocation =
      !prevLooksLikeMetaOrTail && LOCATION_LINE_START_RE.test(curr.text);
    const nextIsCourseMeta =
      next !== undefined &&
      (CODE_ANY.test(next.text) || WEEK_OR_PERIOD_START_RE.test(next.text));

    // Tier 1: high-confidence structural continuation (never let an unclosed
    // bracket swallow a subsequent course code or class-roster line)
    const tier1 =
      !currStartsMeta &&
      !currStartsClassOrScope &&
      (hasUnclosedBracket(prevText) ||
        TRAILING_CONNECTOR_RE.test(prevText) ||
        CONTINUATION_START_RE.test(curr.text) ||
        isTruncatedAlnumContinuation(prevText, curr.text) ||
        (!prevLooksLikeMetaOrTail && TITLE_PAREN_SUFFIX_RE.test(curr.text)));

    // Tier 2: cautious wide-line continuation with multi-course & App-card guardrails.
    let tier2 = false;
    if (!tier1 && effectiveColW > 0 && prevRow.w >= effectiveColW * 0.78) {
      const guardrailBlocked =
        currStartsMeta ||
        currStartsClassOrScope ||
        currStartsStandaloneLocation ||
        CLASS_END_SUFFIX_RE.test(prevText) ||
        (nextIsCourseMeta && prevLooksLikeMetaOrTail);
      if (!guardrailBlocked) {
        tier2 = true;
      }
    }

    if (tier1 || tier2) {
      prevEntry.text = `${prevText}${curr.text}`;
      prevEntry.lastRow = curr;
    } else {
      joined.push({ text: curr.text, lastRow: curr });
    }
  }

  return joined.map(entry => fixStructuredOcrTypos(entry.text));
}

function extractExplicitPeriods(text: string): { start: number; end: number } | null {
  const rangeMatch = PERIOD_RANGE_RE.exec(text);
  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    if (start >= 1 && end >= start && end <= MAX_GRID_PERIOD) {
      return { start, end };
    }
  }
  const singleMatch = PERIOD_SINGLE_RE.exec(text);
  if (singleMatch) {
    const p = Number(singleMatch[1]);
    if (p >= 1 && p <= MAX_GRID_PERIOD) {
      return { start: p, end: p };
    }
  }
  return null;
}

interface ColumnLayout {
  effectiveDays: 5 | 7;
  headerDetected: boolean;
  headerBottomY: number;
  leftPeriodMaxX: number;
  colBounds: { left: number; right: number }[];
  headerBoxSet: Set<NormalizedBox>;
}

function detectColumns(
  boxes: NormalizedBox[],
  imageWidth: number,
  imageHeight: number,
  fallbackDays: 5 | 7,
): ColumnLayout {
  const topLimitY = imageHeight * 0.18;
  const candidates = boxes
    .filter(b => b.cy <= topLimitY)
    .map(b => ({ box: b, dayIdx: matchDayIndex(b.text) }))
    .filter((entry): entry is { box: NormalizedBox; dayIdx: number } => entry.dayIdx !== null);

  // Deduplicate by dayIdx (keep topmost box for each weekday)
  const byDay = new Map<number, NormalizedBox>();
  for (const { box, dayIdx } of candidates) {
    const existing = byDay.get(dayIdx);
    if (!existing || box.cy < existing.cy) byDay.set(dayIdx, box);
  }

  const hits = [...byDay.entries()].sort((a, b) => a[0] - b[0]);
  const monotonicX = hits.every((item, idx) => idx === 0 || item[1].cx > hits[idx - 1][1].cx);

  if (hits.length >= 3 && monotonicX) {
    const maxDayHit = hits[hits.length - 1][0];
    const effectiveDays: 5 | 7 = maxDayHit >= 5 ? 7 : fallbackDays === 5 ? 5 : (hits.length >= 5 && maxDayHit === 4 ? 5 : 7);

    // Estimate average column step from detected header pairs
    const stepSamples: number[] = [];
    for (let i = 1; i < hits.length; i++) {
      const dDay = hits[i][0] - hits[i - 1][0];
      if (dDay > 0) stepSamples.push((hits[i][1].cx - hits[i - 1][1].cx) / dDay);
    }
    const stepX = median(stepSamples, imageWidth / (effectiveDays + 0.5));

    // Interpolate/extrapolate center for every day 0..effectiveDays-1
    const centers: number[] = [];
    for (let d = 0; d < effectiveDays; d++) {
      const exact = byDay.get(d);
      if (exact) {
        centers.push(exact.cx);
      } else {
        // Interpolate from nearest detected weekday
        const nearest = hits.reduce((best, cur) =>
          Math.abs(cur[0] - d) < Math.abs(best[0] - d) ? cur : best,
        );
        centers.push(nearest[1].cx + (d - nearest[0]) * stepX);
      }
    }

    const colBounds: { left: number; right: number }[] = [];
    for (let d = 0; d < effectiveDays; d++) {
      const left = d === 0
        ? clamp(centers[0] - stepX / 2, 0, imageWidth)
        : (centers[d - 1] + centers[d]) / 2;
      const right = d === effectiveDays - 1
        ? clamp(centers[d] + stepX / 2, centers[d], imageWidth)
        : (centers[d] + centers[d + 1]) / 2;
      colBounds.push({ left, right });
    }

    const headerBottomY = Math.max(...hits.map(([, b]) => b.y2));
    const leftPeriodMaxX = colBounds[0].left > imageWidth * 0.02 ? colBounds[0].left : 0;
    const headerBoxSet = new Set(hits.map(([, b]) => b));
    // Also mark non-weekday header labels sitting on the same header row (e.g. "节次")
    for (const b of boxes) {
      if (b.cy <= headerBottomY + b.h * 0.3 && b.y2 <= headerBottomY + b.h * 0.6) {
        headerBoxSet.add(b);
      }
    }

    return {
      effectiveDays,
      headerDetected: true,
      headerBottomY,
      leftPeriodMaxX,
      colBounds,
      headerBoxSet,
    };
  }

  // Fallback: uniform column division across full width
  const colW = imageWidth / fallbackDays;
  const colBounds = Array.from({ length: fallbackDays }, (_, d) => ({
    left: d * colW,
    right: (d + 1) * colW,
  }));

  return {
    effectiveDays: fallbackDays,
    headerDetected: false,
    headerBottomY: 0,
    leftPeriodMaxX: 0,
    colBounds,
    headerBoxSet: new Set(),
  };
}

interface RowBand {
  period: number;
  topY: number;
  bottomY: number;
}

/**
 * 3-layer row-band inference:
 *   A. Left period column digit anchors (handles uneven HTML-table rows)
 *   B. Text `(X-Y节)` card top/bottom boundaries recalibrating missing/sparse anchors
 *   C. Linear interpolation for remaining gaps, or uniform division when no anchors exist
 */
function buildRowBands(
  periodAnchors: Map<number, NormalizedBox>,
  clusters: CardCluster[],
  bodyTopY: number,
  bodyBottomY: number,
  fallbackPeriods: number,
  medianLineH: number,
): { bands: RowBand[]; totalPeriods: number; calibratedCount: number } {
  const maxAnchorPeriod = periodAnchors.size > 0 ? Math.max(...periodAnchors.keys()) : 0;
  const maxTextPeriod = clusters.reduce((m, c) => Math.max(m, c.explicitPeriods?.end ?? 0), 0);
  const totalPeriods = clamp(
    Math.max(fallbackPeriods, maxAnchorPeriod, maxTextPeriod),
    1,
    MAX_GRID_PERIOD,
  );

  // Boundary index b in [0..totalPeriods]:
  //   boundary[0] = bodyTopY (top of period 1)
  //   boundary[p] = split between period p and period p+1
  //   boundary[totalPeriods] = bodyBottomY (bottom of last period)
  const boundaries: (number | null)[] = Array(totalPeriods + 1).fill(null);
  boundaries[0] = bodyTopY;
  boundaries[totalPeriods] = bodyBottomY;

  // Signal A: consecutive period digit anchors give direct midpoints
  const sortedAnchors = [...periodAnchors.entries()].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < sortedAnchors.length; i++) {
    const [pPrev, bPrev] = sortedAnchors[i - 1];
    const [pCurr, bCurr] = sortedAnchors[i];
    if (pCurr === pPrev + 1) {
      boundaries[pPrev] = (bPrev.cy + bCurr.cy) / 2;
    }
  }

  // Signal B: text `(start-end节)` boundaries override/fill missing splits on uneven tables
  const maxEndY = new Map<number, number>();
  const minStartY = new Map<number, number>();
  for (const cluster of clusters) {
    if (!cluster.explicitPeriods) continue;
    const { start, end } = cluster.explicitPeriods;
    const curStart = minStartY.get(start);
    if (curStart === undefined || cluster.y1 < curStart) minStartY.set(start, cluster.y1);
    const curEnd = maxEndY.get(end);
    if (curEnd === undefined || cluster.y2 > curEnd) maxEndY.set(end, cluster.y2);
  }

  let calibratedCount = 0;
  for (let b = 1; b < totalPeriods; b++) {
    const upperEnd = maxEndY.get(b);
    const lowerStart = minStartY.get(b + 1);
    if (upperEnd !== undefined && lowerStart !== undefined && lowerStart >= upperEnd - medianLineH) {
      boundaries[b] = (upperEnd + lowerStart) / 2;
      calibratedCount++;
    } else if (upperEnd !== undefined && boundaries[b] === null) {
      // Only upper side known (e.g. gap below); place just below card end if reasonable
      const nextLower = (() => {
        for (let p = b + 1; p <= totalPeriods; p++) {
          const s = minStartY.get(p);
          if (s !== undefined) return { p, y: s };
        }
        return null;
      })();
      if (nextLower && nextLower.y > upperEnd) {
        const gapSpan = nextLower.p - b;
        boundaries[b] = upperEnd + (nextLower.y - upperEnd) / (gapSpan + 1);
        calibratedCount++;
      }
    } else if (lowerStart !== undefined && boundaries[b] === null) {
      const prevUpper = (() => {
        for (let p = b; p >= 1; p--) {
          const e = maxEndY.get(p);
          if (e !== undefined) return { p, y: e };
        }
        return null;
      })();
      if (prevUpper && lowerStart > prevUpper.y) {
        const gapSpan = b + 1 - prevUpper.p;
        boundaries[b] = lowerStart - (lowerStart - prevUpper.y) / (gapSpan + 1);
        calibratedCount++;
      }
    }
  }

  // Also refine boundaries using non-adjacent digit anchors when no text constraint exists:
  // enforce that period p's digit center cy lies inside [boundary[p-1], boundary[p]].
  // First linearly interpolate all remaining null boundaries between known neighbors.
  const hasAnySignal = sortedAnchors.length >= 2 || calibratedCount > 0;
  if (!hasAnySignal) {
    const step = (bodyBottomY - bodyTopY) / totalPeriods;
    for (let b = 1; b < totalPeriods; b++) {
      boundaries[b] = bodyTopY + b * step;
    }
  } else {
    // Interpolate nulls between known boundaries (respecting any isolated digit anchors inside the gap)
    let leftIdx = 0;
    while (leftIdx < totalPeriods) {
      let rightIdx = leftIdx + 1;
      while (rightIdx < totalPeriods && boundaries[rightIdx] === null) rightIdx++;
      const leftY = boundaries[leftIdx]!;
      const rightY = boundaries[rightIdx]!;
      if (rightIdx - leftIdx > 1) {
        // Check if there are period anchors strictly inside (leftIdx, rightIdx]
        const innerAnchors = sortedAnchors.filter(([p]) => p > leftIdx && p <= rightIdx);
        if (innerAnchors.length > 0) {
          // Use anchor centers as relative weights for sub-boundaries
          for (let b = leftIdx + 1; b < rightIdx; b++) {
            const leftA = innerAnchors.find(([p]) => p === b);
            const rightA = innerAnchors.find(([p]) => p === b + 1);
            if (leftA && rightA) {
              boundaries[b] = (leftA[1].cy + rightA[1].cy) / 2;
            } else {
              const t = (b - leftIdx) / (rightIdx - leftIdx);
              boundaries[b] = leftY + t * (rightY - leftY);
            }
          }
        } else {
          for (let b = leftIdx + 1; b < rightIdx; b++) {
            const t = (b - leftIdx) / (rightIdx - leftIdx);
            boundaries[b] = leftY + t * (rightY - leftY);
          }
        }
      }
      leftIdx = rightIdx;
    }
  }

  // Guarantee strict monotonicity
  const minBandH = 4;
  for (let b = 1; b < totalPeriods; b++) {
    const prev = boundaries[b - 1]!;
    if (boundaries[b]! < prev + minBandH) {
      boundaries[b] = prev + minBandH;
    }
  }

  const bands: RowBand[] = [];
  for (let p = 1; p <= totalPeriods; p++) {
    bands.push({
      period: p,
      topY: boundaries[p - 1]!,
      bottomY: Math.max(boundaries[p]!, boundaries[p - 1]! + 1),
    });
  }
  return { bands, totalPeriods, calibratedCount };
}

function mapClusterToPeriodSpan(
  cluster: CardCluster,
  bands: RowBand[],
  medianLineH: number,
): { startPeriod: number; endPeriod: number } {
  let startPeriod = 1;
  let endPeriod = 1;

  let foundStart = false;
  for (const band of bands) {
    const bandH = band.bottomY - band.topY;
    const pad = Math.min(medianLineH * 0.4, bandH * 0.25);
    if (!foundStart && band.bottomY > cluster.y1 + pad) {
      startPeriod = band.period;
      foundStart = true;
    }
    if (band.topY < cluster.y2 - pad) {
      endPeriod = band.period;
    }
  }
  if (!foundStart) {
    startPeriod = bands[bands.length - 1]?.period ?? 1;
  }
  if (endPeriod < startPeriod) endPeriod = startPeriod;
  return { startPeriod, endPeriod };
}

/**
 * Convert raw PaddleOCR output (`OcrResult`) into exact-coordinate `GridCell[]`
 * ready for `recognizeGridCells(cells, report)`.
 */
export function buildGridCellsFromOcr(
  ocrResult: OcrResult,
  options: OcrGridOptions,
  report?: ParseReport,
): OcrGridBuildResult {
  const minConfidence = options.minConfidence ?? 0.45;
  const imageWidth = Math.max(1, ocrResult.imageWidth);
  const imageHeight = Math.max(1, ocrResult.imageHeight);

  let droppedLowConfidence = 0;
  const normalized: NormalizedBox[] = [];
  for (const line of ocrResult.lines) {
    if (line.confidence < minConfidence) {
      droppedLowConfidence++;
      continue;
    }
    const box = normalizeBox(line);
    if (box) normalized.push(box);
  }

  if (normalized.length === 0) {
    return {
      cells: [],
      meta: {
        effectiveDays: options.daysCount,
        totalPeriods: options.periodsCount,
        headerDetected: false,
        periodAnchorCount: 0,
        textCalibratedBoundaries: 0,
        clusterCount: 0,
        droppedLowConfidence,
      },
    };
  }

  const medianLineH = median(normalized.map(b => b.h), 16);

  // Strip table-external footer notes (e.g. `备注: ...`) near the bottom edge
  let bodyBottomY = imageHeight;
  const contentBoxes: NormalizedBox[] = [];
  for (const box of normalized) {
    if (box.y1 >= imageHeight * 0.85 && FOOTER_NOTE_RE.test(box.text)) {
      bodyBottomY = Math.min(bodyBottomY, box.y1 - 2);
      report?.addWarningFromParts('cell', 'info', `已忽略表外备注行：${box.text.slice(0, 40)}`);
      continue;
    }
    contentBoxes.push(box);
  }

  const colLayout = detectColumns(contentBoxes, imageWidth, bodyBottomY, options.daysCount);
  const { effectiveDays, headerDetected, headerBottomY, leftPeriodMaxX, colBounds, headerBoxSet } = colLayout;

  // Separate left period-column digit anchors from day-column boxes
  const leftAnchorCandidates: { period: number; box: NormalizedBox }[] = [];
  const dayBuckets: NormalizedBox[][] = Array.from({ length: effectiveDays }, () => []);

  for (const box of contentBoxes) {
    if (headerBoxSet.has(box)) continue;
    if (box.cy <= headerBottomY) continue;
    if (box.y1 >= bodyBottomY) continue;

    if (leftPeriodMaxX > 0 && box.cx <= leftPeriodMaxX) {
      const m = PERIOD_ANCHOR_RE.exec(box.text);
      if (m) {
        const period = Number(m[1]);
        if (period >= 1 && period <= MAX_GRID_PERIOD) {
          leftAnchorCandidates.push({ period, box });
        }
      }
      continue;
    }

    // Assign box to a day column (by horizontal center, or max overlap if extra wide)
    let assignedCol = 0;
    const avgColW = (imageWidth - leftPeriodMaxX) / effectiveDays;
    if (box.w > avgColW * 1.4) {
      let bestOverlap = -1;
      for (let d = 0; d < effectiveDays; d++) {
        const overlap = Math.min(box.x2, colBounds[d].right) - Math.max(box.x1, colBounds[d].left);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          assignedCol = d;
        }
      }
      assignedCol = clamp(assignedCol, 0, effectiveDays - 1);
      report?.addWarningFromParts(
        'cell',
        'warning',
        `检测到跨列宽文本框“${box.text.slice(0, 20)}”，已归入${DAY_HEADER_LABELS[assignedCol]}`,
      );
    } else {
      let found = false;
      for (let d = 0; d < effectiveDays; d++) {
        if (box.cx >= colBounds[d].left && box.cx < colBounds[d].right) {
          assignedCol = d;
          found = true;
          break;
        }
      }
      if (!found) {
        assignedCol = box.cx < colBounds[0].left ? 0 : effectiveDays - 1;
      }
    }
    dayBuckets[assignedCol].push(box);
  }

  // Keep strictly monotonic ascending period anchors by cy
  leftAnchorCandidates.sort((a, b) => a.box.cy - b.box.cy);
  const periodAnchors = new Map<number, NormalizedBox>();
  let lastAcceptedPeriod = 0;
  for (const item of leftAnchorCandidates) {
    if (item.period > lastAcceptedPeriod && !periodAnchors.has(item.period)) {
      periodAnchors.set(item.period, item.box);
      lastAcceptedPeriod = item.period;
    }
  }

  // Merge same-line fragments (reading order) and cluster cards vertically per day column
  const clusters: CardCluster[] = [];
  for (let d = 0; d < effectiveDays; d++) {
    const colBoxes = dayBuckets[d];
    if (colBoxes.length === 0) continue;
    const colW = colBounds[d].right - colBounds[d].left;

    // Group visual rows by vertical center tolerance, then sort each row left-to-right
    const sortedY = [...colBoxes].sort((a, b) => a.cy - b.cy || a.x1 - b.x1);
    const visualRows: VisualRow[] = [];
    let currentGroup: NormalizedBox[] = [sortedY[0]];

    const flushGroup = (group: NormalizedBox[]) => {
      group.sort((a, b) => a.x1 - b.x1);
      const primary = group.reduce((best, item) => (item.w > best.w ? item : best), group[0]);
      const x1 = Math.min(...group.map(g => g.x1));
      const x2 = Math.max(...group.map(g => g.x2));
      const y1 = Math.min(...group.map(g => g.y1));
      const y2 = Math.max(...group.map(g => g.y2));
      visualRows.push({
        text: group.map(g => g.text).join(' '),
        x1,
        y1,
        x2,
        y2,
        cy: (y1 + y2) / 2,
        w: x2 - x1,
        h: y2 - y1,
        bgRgb: primary.bgRgb,
      });
    };

    for (let i = 1; i < sortedY.length; i++) {
      const prevCy = currentGroup.reduce((s, g) => s + g.cy, 0) / currentGroup.length;
      if (Math.abs(sortedY[i].cy - prevCy) <= medianLineH * 0.55) {
        currentGroup.push(sortedY[i]);
      } else {
        flushGroup(currentGroup);
        currentGroup = [sortedY[i]];
      }
    }
    flushGroup(currentGroup);

    visualRows.sort((a, b) => a.y1 - b.y1);

    // Cluster consecutive visual rows into individual course cards
    let currentRows: VisualRow[] = [visualRows[0]];
    const flushCluster = (rows: VisualRow[]) => {
      const lines = dewrapClusterRows(rows, colW);
      const text = lines.join('\n');
      clusters.push({
        dayIdx: d,
        rows,
        lines,
        text,
        x1: Math.min(...rows.map(r => r.x1)),
        y1: Math.min(...rows.map(r => r.y1)),
        x2: Math.max(...rows.map(r => r.x2)),
        y2: Math.max(...rows.map(r => r.y2)),
        explicitPeriods: extractExplicitPeriods(text),
      });
    };

    for (let i = 1; i < visualRows.length; i++) {
      const prev = currentRows[currentRows.length - 1];
      const curr = visualRows[i];
      const gap = curr.y1 - prev.y2;
      const hasBothBg = Boolean(prev.bgRgb && curr.bgRgb);
      const colorDist = rgbDistance(prev.bgRgb, curr.bgRgb);
      const sameCardColor = hasBothBg && colorDist <= 22;

      // Within the same card background color, allow slightly wider gaps (e.g. a
      // single low-confidence character dropped between lines) unless the previous
      // line clearly ended a class roster tail before a new course card.
      const gapFactor = sameCardColor && !CLASS_END_SUFFIX_RE.test(prev.text) ? 1.65 : 1.1;
      const splitByGap = gap > medianLineH * gapFactor;
      const splitByColor =
        (colorDist > 28 && gap > medianLineH * 0.15) ||
        (colorDist > 45 && gap >= -medianLineH * 0.1);

      if (splitByGap || splitByColor) {
        flushCluster(currentRows);
        currentRows = [curr];
      } else {
        currentRows.push(curr);
      }
    }
    flushCluster(currentRows);
  }

  // Merge orphan class-roster/metadata fragments back into their parent card if
  // they have no period marker or course code and start like a class list right
  // below a same-column card (prevents ghost courses after dropped OCR lines).
  const mergedClusters: CardCluster[] = [];
  for (const cluster of clusters) {
    const prev = mergedClusters[mergedClusters.length - 1];
    const isOrphanClassTail =
      prev !== undefined &&
      prev.dayIdx === cluster.dayIdx &&
      cluster.explicitPeriods === null &&
      !CODE_ANY.test(cluster.text) &&
      CLASS_START_RE.test(cluster.text.trim()) &&
      cluster.y1 - prev.y2 <= medianLineH * 3;
    if (isOrphanClassTail) {
      const combinedRows = [...prev.rows, ...cluster.rows];
      const colW = colBounds[prev.dayIdx].right - colBounds[prev.dayIdx].left;
      const lines = dewrapClusterRows(combinedRows, colW);
      const text = lines.join('\n');
      prev.rows = combinedRows;
      prev.lines = lines;
      prev.text = text;
      prev.x1 = Math.min(prev.x1, cluster.x1);
      prev.y1 = Math.min(prev.y1, cluster.y1);
      prev.x2 = Math.max(prev.x2, cluster.x2);
      prev.y2 = Math.max(prev.y2, cluster.y2);
      prev.explicitPeriods = prev.explicitPeriods ?? extractExplicitPeriods(text);
    } else {
      mergedClusters.push(cluster);
    }
  }

  // Build 3-layer row bands using left digit anchors + text `(X-Y节)` boundary calibration
  const { bands, totalPeriods, calibratedCount } = buildRowBands(
    periodAnchors,
    mergedClusters,
    headerBottomY,
    bodyBottomY,
    options.periodsCount,
    medianLineH,
  );

  // Assemble exact logical-coordinate GridCell[] (no covered-slot placeholders!)
  const cells: GridCell[] = [];

  // Row 0: header row
  cells.push({ text: '节次', rowIndex: 0, colIndex: 0, rowSpan: 1, colSpan: 1, isAnchor: true });
  for (let d = 0; d < effectiveDays; d++) {
    cells.push({
      text: DAY_HEADER_LABELS[d],
      rowIndex: 0,
      colIndex: d + 1,
      rowSpan: 1,
      colSpan: 1,
      isAnchor: true,
    });
  }

  // Col 0: period digits 1..totalPeriods
  for (let p = 1; p <= totalPeriods; p++) {
    cells.push({
      text: String(p),
      rowIndex: p,
      colIndex: 0,
      rowSpan: 1,
      colSpan: 1,
      isAnchor: true,
    });
  }

  // Course anchor cells grouped by (dayIdx, startPeriod) to handle rare duplicate anchors cleanly
  const placed = new Map<string, { dayIdx: number; startPeriod: number; endPeriod: number; texts: string[] }>();
  for (const cluster of mergedClusters) {
    const geom = mapClusterToPeriodSpan(cluster, bands, medianLineH);
    const startPeriod = cluster.explicitPeriods?.start ?? geom.startPeriod;
    const endPeriod = cluster.explicitPeriods?.end ?? geom.endPeriod;
    const key = `${cluster.dayIdx}-${startPeriod}`;
    const existing = placed.get(key);
    if (existing) {
      existing.endPeriod = Math.max(existing.endPeriod, endPeriod);
      existing.texts.push(cluster.text);
    } else {
      placed.set(key, {
        dayIdx: cluster.dayIdx,
        startPeriod,
        endPeriod,
        texts: [cluster.text],
      });
    }
  }

  // Prevent rowSpan collision with a subsequent card in the same day column
  for (let d = 0; d < effectiveDays; d++) {
    const dayEntries = [...placed.values()]
      .filter(e => e.dayIdx === d)
      .sort((a, b) => a.startPeriod - b.startPeriod);
    for (let i = 0; i < dayEntries.length; i++) {
      const entry = dayEntries[i];
      const next = dayEntries[i + 1];
      const maxEnd = next ? Math.max(entry.startPeriod, next.startPeriod - 1) : totalPeriods;
      const clampedEnd = Math.min(entry.endPeriod, maxEnd);
      cells.push({
        text: entry.texts.join('\n\n'),
        rowIndex: entry.startPeriod,
        colIndex: d + 1,
        rowSpan: Math.max(1, clampedEnd - entry.startPeriod + 1),
        colSpan: 1,
        isAnchor: true,
      });
    }
  }

  cells.sort((a, b) => a.rowIndex - b.rowIndex || a.colIndex - b.colIndex);

  return {
    cells,
    meta: {
      effectiveDays,
      totalPeriods,
      headerDetected,
      periodAnchorCount: periodAnchors.size,
      textCalibratedBoundaries: calibratedCount,
      clusterCount: mergedClusters.length,
      droppedLowConfidence,
    },
  };
}

export { DAY_ORDER };

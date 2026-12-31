package expo.modules.paddleocr

import kotlin.math.max
import kotlin.math.min

internal data class DetBox(
  val x1: Float,
  val y1: Float,
  val x2: Float,
  val y2: Float,
  val score: Float
) {
  val width: Float get() = (x2 - x1).coerceAtLeast(0f)
  val height: Float get() = (y2 - y1).coerceAtLeast(0f)
  val area: Float get() = width * height
  val cx: Float get() = (x1 + x2) * 0.5f
  val cy: Float get() = (y1 + y2) * 0.5f
}

/**
 * Pure-Kotlin DBNet post-processor (zero OpenCV dependency):
 *  - Binary thresholding + 4-connected BFS component labeling
 *  - Area-perimeter DBNet unclip expansion `d = (w * h * unclipRatio) / (2 * (w + h))`
 *  - Relaxed area/score thresholds in the leftmost 12% strip for low-contrast single period digits
 *  - IoU + containment deduplication for overlapping vertical tiles
 */
internal object DetPostProcessor {

  fun extractBoxes(
    probMap: FloatArray,
    mapW: Int,
    mapH: Int,
    validW: Int,
    validH: Int,
    thresh: Float = 0.3f,
    boxThresh: Float = 0.55f,
    unclipRatio: Float = 1.5f,
    leftStripFraction: Float = 0.12f,
    leftBoxThresh: Float = 0.40f
  ): List<DetBox> {
    val total = mapW * mapH
    if (total <= 0 || probMap.size < total) return emptyList()

    val visited = BooleanArray(total)
    val queue = IntArray(total)
    val results = mutableListOf<DetBox>()
    val limitW = validW.coerceIn(1, mapW)
    val limitH = validH.coerceIn(1, mapH)
    val leftStripX = limitW * leftStripFraction

    for (y in 0 until limitH) {
      val rowOffset = y * mapW
      for (x in 0 until limitW) {
        val startIdx = rowOffset + x
        if (visited[startIdx] || probMap[startIdx] <= thresh) continue

        var head = 0
        var tail = 0
        queue[tail++] = startIdx
        visited[startIdx] = true

        var minX = x
        var maxX = x
        var minY = y
        var maxY = y
        var count = 0
        var scoreSum = 0f

        while (head < tail) {
          val cur = queue[head++]
          val cy = cur / mapW
          val cx = cur - cy * mapW
          count++
          scoreSum += probMap[cur]
          if (cx < minX) minX = cx
          if (cx > maxX) maxX = cx
          if (cy < minY) minY = cy
          if (cy > maxY) maxY = cy

          // 4-connected neighbors within valid unpadded region
          if (cx > 0) {
            val left = cur - 1
            if (!visited[left] && probMap[left] > thresh) {
              visited[left] = true
              queue[tail++] = left
            }
          }
          if (cx + 1 < limitW) {
            val right = cur + 1
            if (!visited[right] && probMap[right] > thresh) {
              visited[right] = true
              queue[tail++] = right
            }
          }
          if (cy > 0) {
            val up = cur - mapW
            if (!visited[up] && probMap[up] > thresh) {
              visited[up] = true
              queue[tail++] = up
            }
          }
          if (cy + 1 < limitH) {
            val down = cur + mapW
            if (!visited[down] && probMap[down] > thresh) {
              visited[down] = true
              queue[tail++] = down
            }
          }
        }

        val w = (maxX - minX + 1).toFloat()
        val h = (maxY - minY + 1).toFloat()
        val centerX = (minX + maxX) * 0.5f
        val inLeftStrip = centerX < leftStripX
        val minArea = if (inLeftStrip) 6 else 12
        val minSide = if (inLeftStrip) 2f else 3f
        val scoreGate = if (inLeftStrip) leftBoxThresh else boxThresh

        if (count < minArea || w < minSide || h < minSide) continue
        val meanScore = scoreSum / count
        if (meanScore < scoreGate) continue

        // DBNet unclip formula: distance = area * unclipRatio / perimeter
        // Keeps wide single-line text boxes from over-expanding vertically.
        val distance = (w * h * unclipRatio) / (2f * (w + h))
        val ex1 = (minX - distance).coerceIn(0f, limitW.toFloat())
        val ey1 = (minY - distance).coerceIn(0f, limitH.toFloat())
        val ex2 = (maxX + 1f + distance).coerceIn(0f, limitW.toFloat())
        val ey2 = (maxY + 1f + distance).coerceIn(0f, limitH.toFloat())

        if (ex2 - ex1 >= 3f && ey2 - ey1 >= 3f) {
          results.add(DetBox(ex1, ey1, ex2, ey2, meanScore))
        }
      }
    }

    return results
  }

  fun dedupeBoxes(boxes: List<DetBox>, iouThreshold: Float = 0.45f): List<DetBox> {
    if (boxes.size <= 1) return boxes
    val sorted = boxes.sortedByDescending { it.score }
    val kept = mutableListOf<DetBox>()

    for (candidate in sorted) {
      var duplicate = false
      for (existing in kept) {
        val interX1 = max(candidate.x1, existing.x1)
        val interY1 = max(candidate.y1, existing.y1)
        val interX2 = min(candidate.x2, existing.x2)
        val interY2 = min(candidate.y2, existing.y2)
        val interW = (interX2 - interX1).coerceAtLeast(0f)
        val interH = (interY2 - interY1).coerceAtLeast(0f)
        val interArea = interW * interH
        if (interArea <= 0f) continue

        val unionArea = candidate.area + existing.area - interArea
        val iou = if (unionArea > 0f) interArea / unionArea else 0f
        val minArea = min(candidate.area, existing.area)
        val containment = if (minArea > 0f) interArea / minArea else 0f
        if (iou > iouThreshold || containment > 0.78f) {
          duplicate = true
          break
        }
      }
      if (!duplicate) kept.add(candidate)
    }

    return kept
  }
}

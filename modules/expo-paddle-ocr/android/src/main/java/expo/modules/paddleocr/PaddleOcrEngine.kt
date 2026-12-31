package expo.modules.paddleocr

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.SystemClock
import java.io.File
import java.io.FileOutputStream
import java.nio.FloatBuffer
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Offline PaddleOCR (PP-OCRv4 mobile) engine backed by ONNX Runtime Android.
 *
 * Key design features for mobile timetable screenshots:
 *  - Narrow screenshots (<1080px wide) get mild upscaling (<=1.5x) so dense 11px characters stay sharp
 *  - Tall screenshots (>1152px high) use overlapping vertical sliding-window tiling (1024px height, 160px overlap)
 *  - On-demand contrast-stretch fallback on the leftmost 12% strip recovers dark-background single period digits
 *  - Batched SVTR-LCNet recognition (batch=8) + lightweight 4-point perimeter RGB sampling
 */
internal class PaddleOcrEngine(private val context: Context) {

  private val lock = Any()
  private var env: OrtEnvironment? = null
  private var detSession: OrtSession? = null
  private var recSession: OrtSession? = null
  private var detInputName: String = "x"
  private var recInputName: String = "x"
  private var decoder: RecDecoder? = null

  private fun ensureInitialized() {
    if (detSession != null && recSession != null && decoder != null) return
    synchronized(lock) {
      if (detSession != null && recSession != null && decoder != null) return

      val detFile = ensureAssetCopied("paddleocr/det.onnx", "det.onnx")
      val recFile = ensureAssetCopied("paddleocr/rec.onnx", "rec.onnx")
      val ortEnv = OrtEnvironment.getEnvironment()
      val threads = min(4, max(1, Runtime.getRuntime().availableProcessors()))

      val opts = OrtSession.SessionOptions().apply {
        setIntraOpNumThreads(threads)
        setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
      }

      val dSession = ortEnv.createSession(detFile.absolutePath, opts)
      val rSession = ortEnv.createSession(recFile.absolutePath, opts)
      opts.close()

      detInputName = dSession.inputNames.firstOrNull() ?: "x"
      recInputName = rSession.inputNames.firstOrNull() ?: "x"
      decoder = RecDecoder.fromAsset(context.assets, "paddleocr/ppocr_keys_v1.txt")
      env = ortEnv
      detSession = dSession
      recSession = rSession
    }
  }

  private fun ensureAssetCopied(assetPath: String, fileName: String): File {
    val dir = File(context.filesDir, "paddleocr")
    if (!dir.exists()) dir.mkdirs()
    val target = File(dir, fileName)

    val assetSize = try {
      context.assets.openFd(assetPath).use { it.length }
    } catch (_: Exception) {
      -1L
    }
    if (target.exists() && target.length() > 0L && (assetSize < 0L || target.length() == assetSize)) {
      return target
    }

    context.assets.open(assetPath).use { input ->
      FileOutputStream(target).use { output ->
        input.copyTo(output, bufferSize = 64 * 1024)
      }
    }
    return target
  }

  fun recognize(imageUri: String): Map<String, Any> {
    val startClock = SystemClock.elapsedRealtime()
    ensureInitialized()

    val original = decodeBitmapWithExif(imageUri)
      ?: throw IllegalArgumentException("无法读取图片文件：$imageUri")

    var workBitmap: Bitmap? = null
    try {
      val origW = original.width
      val origH = original.height

      // Preserve small character legibility: mildly upscale narrow screenshots (<=1.5x),
      // downscale only extra-wide images (>1600px). Never crush tall screenshots by long edge.
      val scale = when {
        origW < 1080 -> min(1.5f, 1152f / origW.toFloat())
        origW > 1600 -> 1440f / origW.toFloat()
        else -> 1.0f
      }
      val workW = max(32, (origW * scale).roundToInt())
      val workH = max(32, (origH * scale).roundToInt())

      workBitmap = if (workW != origW || workH != origH) {
        Bitmap.createScaledBitmap(original, workW, workH, true)
      } else {
        original
      }

      // 1) Vertical sliding-window DBNet detection
      var detected = runTiledDetection(workBitmap)

      // 2) On-demand contrast-stretch pass on leftmost 12% strip when period digits appear scarce
      val leftStripCount = detected.count { it.cx < workW * LEFT_STRIP_FRACTION }
      if (leftStripCount < 4 && workW >= 200) {
        val extraLeft = runLeftStripContrastDetection(workBitmap)
        if (extraLeft.isNotEmpty()) {
          detected = DetPostProcessor.dedupeBoxes(detected + extraLeft, iouThreshold = 0.45f)
        }
      }

      // Map boxes back to original image coordinate space
      val invScale = 1f / scale
      val origBoxes = detected.map { b ->
        DetBox(
          x1 = (b.x1 * invScale).coerceIn(0f, origW.toFloat()),
          y1 = (b.y1 * invScale).coerceIn(0f, origH.toFloat()),
          x2 = (b.x2 * invScale).coerceIn(0f, origW.toFloat()),
          y2 = (b.y2 * invScale).coerceIn(0f, origH.toFloat()),
          score = b.score
        )
      }.filter { it.width >= 3f && it.height >= 3f }

      // 3) Batched text recognition + background RGB sampling
      val lines = recognizeBoxes(original, origBoxes)
      val elapsedMs = (SystemClock.elapsedRealtime() - startClock).toInt()

      return mapOf(
        "imageWidth" to origW,
        "imageHeight" to origH,
        "elapsedMs" to elapsedMs,
        "lines" to lines
      )
    } finally {
      if (workBitmap != null && workBitmap !== original && !workBitmap.isRecycled) {
        workBitmap.recycle()
      }
      if (!original.isRecycled) {
        original.recycle()
      }
    }
  }

  private fun runTiledDetection(bitmap: Bitmap): List<DetBox> {
    val w = bitmap.width
    val h = bitmap.height
    if (h <= 1152) {
      return runDetOnSlice(bitmap, yOffset = 0, xOffset = 0)
    }

    val tileH = 1024
    val overlap = 160
    val step = tileH - overlap
    val allBoxes = mutableListOf<DetBox>()
    var y = 0

    while (y < h) {
      val sliceH = min(tileH, h - y)
      val slice = Bitmap.createBitmap(bitmap, 0, y, w, sliceH)
      try {
        allBoxes.addAll(runDetOnSlice(slice, yOffset = y, xOffset = 0))
      } finally {
        if (!slice.isRecycled) slice.recycle()
      }
      if (y + sliceH >= h) break
      y += step
    }

    return DetPostProcessor.dedupeBoxes(allBoxes, iouThreshold = 0.45f)
  }

  private fun runLeftStripContrastDetection(bitmap: Bitmap): List<DetBox> {
    val stripW = max(32, (bitmap.width * LEFT_STRIP_FRACTION).roundToInt()).coerceAtMost(bitmap.width)
    val h = bitmap.height
    val tileH = 1024
    val overlap = 160
    val step = tileH - overlap
    val results = mutableListOf<DetBox>()
    var y = 0

    while (y < h) {
      val sliceH = min(tileH, h - y)
      val rawSlice = Bitmap.createBitmap(bitmap, 0, y, stripW, sliceH)
      val stretched = createContrastStretchedBitmap(rawSlice)
      rawSlice.recycle()
      try {
        results.addAll(
          runDetOnSlice(
            stretched,
            yOffset = y,
            xOffset = 0,
            boxThresh = 0.36f,
            leftStripFraction = 1.0f,
            leftBoxThresh = 0.35f
          )
        )
      } finally {
        if (!stretched.isRecycled) stretched.recycle()
      }
      if (y + sliceH >= h) break
      y += step
    }

    return results
  }

  private fun createContrastStretchedBitmap(src: Bitmap): Bitmap {
    val w = src.width
    val h = src.height
    val pixels = IntArray(w * h)
    src.getPixels(pixels, 0, w, 0, 0, w, h)

    var minLum = 255
    var maxLum = 0
    val lums = IntArray(pixels.size)
    for (i in pixels.indices) {
      val p = pixels[i]
      val lum = ((Color.red(p) * 77 + Color.green(p) * 150 + Color.blue(p) * 29) shr 8)
      lums[i] = lum
      if (lum < minLum) minLum = lum
      if (lum > maxLum) maxLum = lum
    }
    val span = max(1, maxLum - minLum)
    for (i in pixels.indices) {
      val v = (((lums[i] - minLum) * 255) / span).coerceIn(0, 255)
      pixels[i] = Color.rgb(v, v, v)
    }

    val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    out.setPixels(pixels, 0, w, 0, 0, w, h)
    return out
  }

  private fun runDetOnSlice(
    slice: Bitmap,
    yOffset: Int,
    xOffset: Int,
    boxThresh: Float = 0.55f,
    leftStripFraction: Float = LEFT_STRIP_FRACTION,
    leftBoxThresh: Float = 0.40f
  ): List<DetBox> {
    val ortEnv = env ?: return emptyList()
    val session = detSession ?: return emptyList()

    val srcW = slice.width
    val srcH = slice.height
    val padW = ceil(srcW / 32.0).toInt() * 32
    val padH = ceil(srcH / 32.0).toInt() * 32

    val pixels = IntArray(srcW * srcH)
    slice.getPixels(pixels, 0, srcW, 0, 0, srcW, srcH)

    val planeSize = padW * padH
    val inputData = FloatArray(3 * planeSize)
    // ImageNet normalization (RGB -> NCHW); right/bottom padding remains 0.0f
    val meanR = 0.485f
    val meanG = 0.456f
    val meanB = 0.406f
    val stdR = 0.229f
    val stdG = 0.224f
    val stdB = 0.225f

    for (y in 0 until srcH) {
      val srcRow = y * srcW
      val dstRow = y * padW
      for (x in 0 until srcW) {
        val p = pixels[srcRow + x]
        // RapidOCR / PaddleOCR ONNX models consume OpenCV BGR channel order
        val b = (p and 0xFF) / 255f
        val g = ((p shr 8) and 0xFF) / 255f
        val r = ((p shr 16) and 0xFF) / 255f
        val idx = dstRow + x
        inputData[idx] = (b - meanR) / stdR
        inputData[planeSize + idx] = (g - meanG) / stdG
        inputData[2 * planeSize + idx] = (r - meanB) / stdB
      }
    }

    val shape = longArrayOf(1L, 3L, padH.toLong(), padW.toLong())
    val tensor = OnnxTensor.createTensor(ortEnv, FloatBuffer.wrap(inputData), shape)
    var result: OrtSession.Result? = null
    try {
      result = session.run(mapOf(detInputName to tensor))
      val outTensor = result[0] as OnnxTensor
      val outShape = outTensor.info.shape
      val outH = outShape[outShape.size - 2].toInt()
      val outW = outShape[outShape.size - 1].toInt()
      val probBuf = outTensor.floatBuffer
      val probArr = FloatArray(outW * outH)
      probBuf.rewind()
      probBuf.get(probArr)

      val scaleX = srcW.toFloat() / padW.toFloat()
      val scaleY = srcH.toFloat() / padH.toFloat()
      val validOutW = (outW * scaleX).roundToInt().coerceIn(1, outW)
      val validOutH = (outH * scaleY).roundToInt().coerceIn(1, outH)

      val boxes = DetPostProcessor.extractBoxes(
        probMap = probArr,
        mapW = outW,
        mapH = outH,
        validW = validOutW,
        validH = validOutH,
        boxThresh = boxThresh,
        leftStripFraction = leftStripFraction,
        leftBoxThresh = leftBoxThresh
      )

      val mapToSliceX = padW.toFloat() / outW.toFloat()
      val mapToSliceY = padH.toFloat() / outH.toFloat()

      return boxes.map { b ->
        DetBox(
          x1 = (b.x1 * mapToSliceX).coerceIn(0f, srcW.toFloat()) + xOffset,
          y1 = (b.y1 * mapToSliceY).coerceIn(0f, srcH.toFloat()) + yOffset,
          x2 = (b.x2 * mapToSliceX).coerceIn(0f, srcW.toFloat()) + xOffset,
          y2 = (b.y2 * mapToSliceY).coerceIn(0f, srcH.toFloat()) + yOffset,
          score = b.score
        )
      }
    } finally {
      result?.close()
      tensor.close()
    }
  }

  private data class CropItem(
    val box: DetBox,
    val resizedW: Int,
    val cropX: Int,
    val cropY: Int,
    val cropW: Int,
    val cropH: Int
  )

  private fun recognizeBoxes(original: Bitmap, boxes: List<DetBox>): List<Map<String, Any>> {
    val ortEnv = env ?: return emptyList()
    val session = recSession ?: return emptyList()
    val recDecoder = decoder ?: return emptyList()
    if (boxes.isEmpty()) return emptyList()

    val origW = original.width
    val origH = original.height
    val recH = 48

    val items = boxes.mapNotNull { box ->
      val x1 = (box.x1 - 2f).roundToInt().coerceIn(0, origW - 1)
      val y1 = (box.y1 - 1f).roundToInt().coerceIn(0, origH - 1)
      val x2 = (box.x2 + 2f).roundToInt().coerceIn(x1 + 1, origW)
      val y2 = (box.y2 + 1f).roundToInt().coerceIn(y1 + 1, origH)
      val cw = x2 - x1
      val ch = y2 - y1
      if (cw < 2 || ch < 2) return@mapNotNull null
      val rw = ((cw.toFloat() / ch.toFloat()) * recH).roundToInt().coerceIn(8, 640)
      CropItem(box, rw, x1, y1, cw, ch)
    }.sortedBy { it.resizedW }

    val output = ArrayList<Pair<DetBox, Map<String, Any>>>(items.size)
    val batchSize = 8
    var start = 0

    while (start < items.size) {
      val end = min(start + batchSize, items.size)
      val batch = items.subList(start, end)
      val curBatch = batch.size
      val maxW = ceil(batch.maxOf { it.resizedW } / 4.0).toInt() * 4
      val planeSize = recH * maxW
      val batchStride = 3 * planeSize
      val inputData = FloatArray(curBatch * batchStride)

      for (bi in 0 until curBatch) {
        val item = batch[bi]
        val crop = Bitmap.createBitmap(original, item.cropX, item.cropY, item.cropW, item.cropH)
        val resized = Bitmap.createScaledBitmap(crop, item.resizedW, recH, true)
        crop.recycle()
        try {
          val pixels = IntArray(item.resizedW * recH)
          resized.getPixels(pixels, 0, item.resizedW, 0, 0, item.resizedW, recH)
          val baseOffset = bi * batchStride
          for (y in 0 until recH) {
            val srcRow = y * item.resizedW
            val dstRow = y * maxW
            for (x in 0 until item.resizedW) {
              val p = pixels[srcRow + x]
              // PaddleOCR rec expects OpenCV BGR normalized to [-1, 1]
              val b = ((p and 0xFF) / 255f - 0.5f) / 0.5f
              val g = (((p shr 8) and 0xFF) / 255f - 0.5f) / 0.5f
              val r = (((p shr 16) and 0xFF) / 255f - 0.5f) / 0.5f
              val idx = dstRow + x
              inputData[baseOffset + idx] = b
              inputData[baseOffset + planeSize + idx] = g
              inputData[baseOffset + 2 * planeSize + idx] = r
            }
          }
        } finally {
          if (!resized.isRecycled) resized.recycle()
        }
      }

      val shape = longArrayOf(curBatch.toLong(), 3L, recH.toLong(), maxW.toLong())
      val tensor = OnnxTensor.createTensor(ortEnv, FloatBuffer.wrap(inputData), shape)
      var result: OrtSession.Result? = null
      try {
        result = session.run(mapOf(recInputName to tensor))
        val outTensor = result[0] as OnnxTensor
        val outShape = outTensor.info.shape
        val timeSteps = outShape[1].toInt()
        val numClasses = outShape[2].toInt()
        val buf = outTensor.floatBuffer
        buf.rewind()
        val decoded = recDecoder.decodeBatch(buf, curBatch, timeSteps, numClasses)

        for (bi in 0 until curBatch) {
          val (text, confidence) = decoded[bi]
          if (text.isEmpty()) continue
          val box = batch[bi].box
          val bgRgb = sampleBackgroundRgb(original, box)
          val quad = listOf(
            listOf(box.x1.toDouble(), box.y1.toDouble()),
            listOf(box.x2.toDouble(), box.y1.toDouble()),
            listOf(box.x2.toDouble(), box.y2.toDouble()),
            listOf(box.x1.toDouble(), box.y2.toDouble())
          )
          output.add(
            box to mapOf(
              "text" to text,
              "confidence" to confidence.toDouble(),
              "box" to quad,
              "bgRgb" to bgRgb
            )
          )
        }
      } finally {
        result?.close()
        tensor.close()
      }

      start = end
    }

    return output
      .sortedWith(compareBy<Pair<DetBox, Map<String, Any>>> { it.first.y1 }.thenBy { it.first.x1 })
      .map { it.second }
  }

  /** Sample 4 perimeter pixels 2px outside the box and return median [r, g, b]. */
  private fun sampleBackgroundRgb(bitmap: Bitmap, box: DetBox): List<Int> {
    val maxX = bitmap.width - 1
    val maxY = bitmap.height - 1
    val cx = box.cx.roundToInt().coerceIn(0, maxX)
    val cy = box.cy.roundToInt().coerceIn(0, maxY)
    val pts = arrayOf(
      cx to (box.y1.roundToInt() - 2).coerceIn(0, maxY),
      cx to (box.y2.roundToInt() + 2).coerceIn(0, maxY),
      (box.x1.roundToInt() - 2).coerceIn(0, maxX) to cy,
      (box.x2.roundToInt() + 2).coerceIn(0, maxX) to cy
    )
    val rs = IntArray(4)
    val gs = IntArray(4)
    val bs = IntArray(4)
    for (i in pts.indices) {
      val p = bitmap.getPixel(pts[i].first, pts[i].second)
      rs[i] = Color.red(p)
      gs[i] = Color.green(p)
      bs[i] = Color.blue(p)
    }
    rs.sort()
    gs.sort()
    bs.sort()
    return listOf((rs[1] + rs[2]) / 2, (gs[1] + gs[2]) / 2, (bs[1] + bs[2]) / 2)
  }

  private fun decodeBitmapWithExif(imageUri: String): Bitmap? {
    val parsed = Uri.parse(imageUri)
    val opts = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.ARGB_8888 }

    val decoded = if (parsed.scheme == "content") {
      context.contentResolver.openInputStream(parsed)?.use { BitmapFactory.decodeStream(it, null, opts) }
    } else {
      val path = if (parsed.scheme == "file") parsed.path else imageUri
      if (path.isNullOrBlank()) null else BitmapFactory.decodeFile(path, opts)
    } ?: return null

    val orientation = try {
      if (parsed.scheme == "content") {
        context.contentResolver.openInputStream(parsed)?.use {
          ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        } ?: ExifInterface.ORIENTATION_NORMAL
      } else {
        val path = if (parsed.scheme == "file") parsed.path else imageUri
        if (path.isNullOrBlank()) ExifInterface.ORIENTATION_NORMAL
        else ExifInterface(path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
      }
    } catch (_: Exception) {
      ExifInterface.ORIENTATION_NORMAL
    }

    val matrix = Matrix()
    when (orientation) {
      ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
      ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
      ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
      else -> return if (decoded.config == Bitmap.Config.ARGB_8888) decoded else decoded.copy(Bitmap.Config.ARGB_8888, false).also { decoded.recycle() }
    }

    val rotated = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
    if (rotated !== decoded) decoded.recycle()
    return rotated
  }

  fun release() {
    synchronized(lock) {
      try { detSession?.close() } catch (_: Exception) {}
      try { recSession?.close() } catch (_: Exception) {}
      detSession = null
      recSession = null
      decoder = null
    }
  }

  companion object {
    private const val LEFT_STRIP_FRACTION = 0.12f
  }
}

package expo.modules.paddleocr

import android.content.res.AssetManager
import java.io.BufferedReader
import java.io.InputStreamReader
import java.nio.FloatBuffer
import kotlin.math.exp

/**
 * CTC greedy decoder for PaddleOCR PP-OCRv4 recognition models (`ppocr_keys_v1.txt`).
 * Index 0 is reserved for CTC blank; trailing space is appended after dictionary lines.
 */
internal class RecDecoder(private val dict: List<String>) {

  fun decodeBatch(
    buffer: FloatBuffer,
    batchSize: Int,
    timeSteps: Int,
    numClasses: Int
  ): List<Pair<String, Float>> {
    val results = ArrayList<Pair<String, Float>>(batchSize)
    val sb = StringBuilder()

    for (b in 0 until batchSize) {
      sb.setLength(0)
      var prevIndex = 0
      var confSum = 0f
      var charCount = 0
      val batchOffset = b * timeSteps * numClasses

      for (t in 0 until timeSteps) {
        val stepOffset = batchOffset + t * numClasses
        var bestIdx = 0
        var bestVal = Float.NEGATIVE_INFINITY
        var minVal = Float.POSITIVE_INFINITY

        for (c in 0 until numClasses) {
          val v = buffer.get(stepOffset + c)
          if (v > bestVal) {
            bestVal = v
            bestIdx = c
          }
          if (v < minVal) minVal = v
        }

        if (bestIdx != 0 && bestIdx != prevIndex) {
          if (bestIdx < dict.size) {
            sb.append(dict[bestIdx])
            val prob = if (bestVal <= 1.0001f && minVal >= -0.0001f) {
              bestVal.coerceIn(0f, 1f)
            } else {
              // Fallback softmax if exported model outputs raw logits
              var sumExp = 0.0
              for (c in 0 until numClasses) {
                sumExp += exp((buffer.get(stepOffset + c) - bestVal).toDouble())
              }
              (1.0 / sumExp).toFloat().coerceIn(0f, 1f)
            }
            confSum += prob
            charCount++
          }
        }
        prevIndex = bestIdx
      }

      val confidence = if (charCount > 0) confSum / charCount else 0f
      results.add(sb.toString().trim() to confidence)
    }

    return results
  }

  companion object {
    fun fromAsset(assets: AssetManager, assetPath: String): RecDecoder {
      val entries = ArrayList<String>(7000)
      entries.add("") // index 0 = CTC blank
      assets.open(assetPath).use { stream ->
        BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { reader ->
          var line: String? = reader.readLine()
          while (line != null) {
            entries.add(line)
            line = reader.readLine()
          }
        }
      }
      entries.add(" ") // PaddleOCR trailing space token
      return RecDecoder(entries)
    }
  }
}

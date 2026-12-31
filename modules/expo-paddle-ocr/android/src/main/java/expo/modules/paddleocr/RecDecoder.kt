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
    val stepBuf = FloatArray(numClasses)
    val dictSize = dict.size

    buffer.rewind()
    for (b in 0 until batchSize) {
      sb.setLength(0)
      var prevIndex = 0
      var confSum = 0f
      var charCount = 0

      for (t in 0 until timeSteps) {
        // Bulk native copy (1 memcpy per timestep instead of 6,625 DirectFloatBuffer.get calls)
        buffer.get(stepBuf, 0, numClasses)
        var bestIdx = 0
        var bestVal = stepBuf[0]

        for (c in 1 until numClasses) {
          val v = stepBuf[c]
          if (v > bestVal) {
            bestVal = v
            bestIdx = c
          }
        }

        if (bestIdx != 0 && bestIdx != prevIndex) {
          if (bestIdx < dictSize) {
            sb.append(dict[bestIdx])
            val prob = if (bestVal >= 0f && bestVal <= 1.0001f) {
              bestVal.coerceIn(0f, 1f)
            } else {
              // Fallback softmax if exported model outputs raw logits
              var sumExp = 0.0
              for (c in 0 until numClasses) {
                sumExp += exp((stepBuf[c] - bestVal).toDouble())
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

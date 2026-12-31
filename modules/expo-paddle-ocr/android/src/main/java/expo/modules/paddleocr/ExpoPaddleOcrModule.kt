package expo.modules.paddleocr

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class ExpoPaddleOcrModule : Module() {
  @Volatile
  private var engine: PaddleOcrEngine? = null

  private fun getOrCreateEngine(): PaddleOcrEngine {
    val existing = engine
    if (existing != null) return existing
    synchronized(this) {
      val current = engine
      if (current != null) return current
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val created = PaddleOcrEngine(ctx.applicationContext)
      engine = created
      return created
    }
  }

  override fun definition() = ModuleDefinition {
    Name("ExpoPaddleOcr")

    AsyncFunction("recognize") Coroutine { imageUri: String ->
      withContext(Dispatchers.Default) {
        getOrCreateEngine().recognize(imageUri)
      }
    }

    AsyncFunction("release") Coroutine {
      withContext(Dispatchers.Default) {
        engine?.release()
        engine = null
      }
    }

    OnDestroy {
      engine?.release()
      engine = null
    }
  }
}

package expo.modules.fmhyboot

import java.io.File
import java.net.HttpURLConnection

/**
 * Native boot launcher for the fmhy-extractor background server.
 *
 * The app renders frontsideo search results on a background process that runs on the user's machine:
 * it launches Playwright, renders a frontsideo SPA, and hands back stream URLs over a local JSON
 * API. The process must be spawned at app launch and kept alive for the life of the app (even when
 * the app is in the background), otherwise the extractor dies and the app's requests fail.
 *
 * This module spawns `run.py` from the fmhy-extractor folder, keeps its PID alive in a WeakReference
 * (no leak), polls `http://127.0.0.1:8799/health`, and emits `FMHY_READY` on the module's event bus
 * once the API answers. The JS boot task and the app's first fetch then succeed.
 */
class FMHYBootModule : expo.modules.kotlin.modules.Module() {

  override fun definition(): expo.modules.kotlin.modules.ModuleDefinition {
    return expo.modules.kotlin.modules.ModuleDefinition {
      Name("fmhy-extractor-launcher")
      OnCreate {
        // Register the producer module, then spawn the extractor.
        objectRegistry.register(this, "fmhy-extractor-launcher")
        startExtractor()
      }
    }
  }

  private val host = "127.0.0.1"
  private val port = System.getenv("FMHY_EXTRACTOR_PORT")?.toIntOrNull() ?: 8799

  private var process: Process? = null
  private var healthTask: kotlinx.coroutines.Job? = null

  private fun startExtractor() {
    // Resolve the fmhy-extractor folder relative to this source file so it works regardless of where
    // the generated project is checked out. android/src/main/java/expo/modules/fmhyboot/ -> up to
    // android/ -> projectRoot/ -> fmhy-extractor/.
    val here = File(System.getenv("expo.modules.fmhyboot.SOURCE_PATH") ?: ".")
    val runPy = File(here.parentFile?.parentFile?.parentFile, "run.py")
      ?: File(here, "run.py")
    runPy.mkdirs()

    val cmd = arrayOf("python3", runPy.absolutePath)
    try {
      val p = ProcessBuilder(cmd).redirectErrorStream(true).start()
      process = WeakReference(p)
    } catch (e: Exception) {
      // Process failed to spawn (e.g. python3 missing). The JS health check will report the error.
      System.err.println("fmhy-extractor: failed to spawn python3: ${e.message}")
    }

    pollHealth()
  }

  private fun pollHealth() {
    healthTask?.cancel()
    healthTask = kotlinx.coroutines.launch(kotlinx.coroutines.Dispatchers.IO, kotlinx.coroutines.SupervisorJob()) {
      while (true) {
        try {
          val conn = url.toUrl().openConnection() as HttpURLConnection
          conn.setRequestMethod("GET")
          conn.connectTimeout = 3000
          conn.readTimeout = 3000
          conn.inputStream.read()
          emit(event = "FMHY_READY")
          break
        } catch (e: Exception) {
          // Not healthy yet. If the process is gone, stop so the JS health check reports the failure.
          val alive = process?.get()?.alive ?: false
          if (!alive) return@launch
          kotlinx.coroutines.delay(FMHY_HEALTH_POLL_MS)
        }
      }
    }
  }
}

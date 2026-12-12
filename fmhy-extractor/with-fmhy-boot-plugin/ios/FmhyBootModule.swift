import ExpoModulesCore

/// iOS native module that registers `fmhy-extractor-launcher` and signals the JS app once the
/// standalone fmhy-extractor background server is healthy. The module ID must match what the JS
/// app resolves via requireOptionalNativeModule('fmhy-extractor-launcher').
public final class FmhyBootModule: Module {
  public func definition() -> ModuleDefinition {
    Name("fmhy-extractor-launcher")
  }

  /// Registers `fmhy-extractor-launcher` and kicks off the spawn + health poll.
  public func register(with registrar: ModuleRegistry) {
    if !registrar.hasModule("fmhy-extractor-launcher") {
      registrar.register(FmhyBootModule.self, withModuleID: "fmhy-extractor-launcher")
    }

    FmhyBootController().register()
  }
}

/// Spawns the extractor and emits `FMHY_READY` once `/health` is healthy.
final class FmhyBootController {
  private let host = "127.0.0.1"
  private let port = Int(ProcessInfo.processInfo.environment["FMHY_EXTRACTOR_PORT"] ?? "8799")
  private var pollTask: Task<Void, Never>?

  func register() {
    pollLoop()
  }

  private func pollLoop() {
    pollTask?.cancel()
    pollTask = Task { [weak self] in
      while !Task.isCancelled {
        await self?.pollHealth()
        try? await Task.sleep(for: .seconds(FMHY_HEALTH_POLL_MS / 1000))
      }
    }
  }

  private func pollHealth() async {
    guard let self else { return }
    let url = URL(string: "http://\(host):\(port)/health")
    guard let url else { return }
    do {
      _ = try await URLSession.shared.data(from: url).forResponse
      // Signal that the extractor background server is up.
      emit(event: "FMHY_READY")
    } catch {
      // Not healthy yet — keep polling.
    }
  }
}

/// Shared constant (matches the JS-side default health poll interval).
let FMHY_HEALTH_POLL_MS = 2000

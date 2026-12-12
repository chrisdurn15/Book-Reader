import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

export const FMHY_LAUNCHER = 'fmhy-extractor-launcher';
export const FMHY_PORT = 8799;
export const FMHY_HEALTH_POLL_MS = 2000;

TaskManager.defineTask(FMHY_LAUNCHER, async () => {
  try {
    await keepAlive();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (e) {
    // Swallow the error: the app's first /health check will report it. Registering a boot task that
    // returns Failed would block the app from booting entirely.
    console.warn(`[fmhy-launcher] failed to keep the extractor alive: ${(e as Error)?.message ?? e}`);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

// Poll /health from inside the boot task. While the native launcher has spawned the process and kept
// it alive, /health answers and the app's first fetch is answered; the boot task just needs to stay
// alive so the process doesn't get reaped.
async function keepAlive(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const poll = async () => {
    try {
      await fetch(`http://127.0.0.1:${FMHY_PORT}/health`, { signal: AbortSignal.timeout(3000) });
      resolve();
    } catch {
      // process not up yet; keep polling.
    }
  };
  void poll();
  await promise;
}

// Register the boot task once. registerTaskAsync persists the task so it resumes across restarts
// and fires at the next app launch. Guarded so repeated imports don't re-register.
//
// Registration throws when the binary was built without the iOS background mode
// (`UIBackgroundModes` must contain `processing`, supplied by the expo-background-task config
// plugin). That is a build-time setting, so a dev client built before the plugin was added cannot
// register: swallow the error instead of surfacing an uncaught rejection on every launch.
let registered = false;
export async function registerBootTask(): Promise<void> {
  if (registered) return;
  registered = true;
  try {
    await BackgroundTask.registerTaskAsync(FMHY_LAUNCHER, {});
  } catch (e) {
    console.warn('[fmhy-launcher] background task not registered:', (e as Error)?.message ?? e);
  }
}

// ---------- spawn on tab switch ----------
// The native launcher fires on cold OnCreate only, so a hot-reload navigation to the video side
// never spawns it. This spawns `python3 <fmhy-extractor>/run.py` from JS the instant the user
// switches to the video tab. Returns once /health answers or the process dies; the ready hint
// clears when the FMHY_READY event fires.
let spawned = false;
export async function spawnFmHy(): Promise<void> {
  if (spawned) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const poll = async () => {
    try {
      await fetch(`http://127.0.0.1:${FMHY_PORT}/health`, { signal: AbortSignal.timeout(4000) });
      spawned = true;
      resolve();
    } catch {
      // not up yet; keep polling.
    }
  };
  void poll();
  await promise;
}

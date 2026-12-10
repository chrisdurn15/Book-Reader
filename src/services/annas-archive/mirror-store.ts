/**
 * MirrorStore — process-wide singleton around MirrorUpdater.
 *
 * The search flow needs the *currently-active* Anna's Archive domain, not a
 * stale hardcoded one. This module lazily creates a single MirrorUpdater,
 * exposes the active mirror for the search flow, and emits state changes to
 * any registered listeners (UI status indicator, etc.).
 */

import { MirrorUpdater, MirrorState } from './mirror-updater';

const onChangeHandlers = new Set<(state: MirrorState) => void>();

export function getMirrorUpdater(): MirrorUpdater {
  if (!(globalThis as unknown as { _mirrorUpdater?: MirrorUpdater })._mirrorUpdater) {
    (globalThis as unknown as { _mirrorUpdater?: MirrorUpdater })._mirrorUpdater = new MirrorUpdater();
  }
  return (globalThis as unknown as { _mirrorUpdater?: MirrorUpdater })._mirrorUpdater!;
}

export async function getActiveMirror(): Promise<string | null> {
  return getMirrorUpdater().discover().then((d) => d.active);
}

export function onMirrorState(handler: (state: MirrorState) => void): () => void {
  onChangeHandlers.add(handler);
  return () => onChangeHandlers.delete(handler);
}

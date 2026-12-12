// JS-side bridge for the fmhy-extractor boot launcher.
//
// The native boot task spawns the extractor and polls /health. It tells the app the extractor is
// up (or has failed) by emitting `FMHY_READY` on the BootLauncher module. This module holds the
// ready/error state and renders a small hint on the Movies & TV screen until the extractor answers.

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';

// The native module emits this event with a payload of `{ ok?: boolean; error?: string }`.
export const FMHY_READY = 'FMHY_READY';

export type FmhyReadyState = { ready: boolean; error: string };

let readyState = false; // false until the boot task reports ready, so the hint stays visible on first launch.
let error = '';

// Batches status updates that arrive together (e.g. ready + error in the same payload) into a
// single listener notification, so the screen re-renders at most once per event.
let pending = false;

const listeners = new Set<(v: FmhyReadyState) => void>();

function setReady(ready: boolean, error = '') {
  if (ready === readyState && !error) return;
  readyState = ready;
  error = ready ? '' : error;
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    listeners.forEach((l) => l({ ready: readyState, error }));
  });
}

function notify() {
  listeners.forEach((l) => l({ ready: readyState, error }));
}

// Native -> JS: the boot task posts the extractor's status.
export function fmhyReport(status: 'ready' | 'error' | 'timeout', error = '') {
  if (status === 'ready') {
    setReady(true, '');
  } else {
    setReady(false, error || (status === 'timeout' ? 'The extractor timed out.' : 'The extractor could not start.'));
  }
  notify();
}

export function isFmhyReady(): boolean {
  return readyState;
}

export function fmhyLaunchError(): string {
  return error;
}

// Called once the extractor is known to be up (or has failed). Runs immediately if it already is.
export function whenFmhyReady(fn: () => void): void {
  if (readyState) fn();
}

export function subscribeFmhyReady(fn: (v: FmhyReadyState) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// ---------- hint ----------
// A small card shown above the search until the extractor is up. Kept in this module so the signal
// lives in one place and the screen only renders a dumb view.
export function FmhyReadyHint() {
  if (readyState) return null;
  return (
    <ThemedView type="backgroundSelected" style={{ paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderColor: 'inherit' }}>
      <ThemedText type="smallBold">Frontsideo</ThemedText>
      <ThemedText type="small">{error || 'Starting the Frontsideo extractor\u2026'}</ThemedText>
    </ThemedView>
  );
}

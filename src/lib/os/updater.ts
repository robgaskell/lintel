import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import type { UiError } from '../i18n/uiError';
import type { Workspace } from '../layout/workspace';
import { QUIT_ROUND, runQuitRounds, type QuitRoundEvent } from './quit';

// Rust checks, downloads and installs; windows only show its state and ask (Ruling 343).
export const UPDATE_STATE = 'lintel://update-state';
/** Settings has no app commands, so it asks by event (Ruling 245). Windows send "later" on it. */
export const UPDATE_REQUEST = 'lintel://update-request';
/** Sent by Rust when Settings asks for the restart; `label` names the window that runs it. */
export const UPDATE_RESTART = 'lintel://update-restart';
/** Sent by Rust to Settings when it asks for the restart and no document window is open. */
export const UPDATE_NO_WINDOW = 'lintel://update-no-window';

// 'installing': from the install request until the relaunch; windows are locked meanwhile.
export type UpdateStatus = 'none' | 'checking' | 'downloading' | 'ready' | 'installing' | 'error';

export interface UpdateState {
  status: UpdateStatus;
  /** The update's version, once one is found. */
  version: string | null;
  /** Why the last check or download failed, for the catalog to word. */
  error: UiError | null;
  appVersion: string;
  /** Milliseconds since 1970 when the last check ended. */
  lastChecked: number | null;
  /** Grows with each change, so an older answer never replaces a newer event. */
  revision: number;
  /** "Later" was chosen for this version in this launch, in any window. */
  dismissed: boolean;
}

export interface UpdateRequestEvent {
  action: 'state' | 'check' | 'restart' | 'later';
}

export interface UpdateRestartEvent {
  label: string;
}

/** Calls `onState` with the update state now and on every change. Returns a stop function. */
export function followUpdates(onState: (state: UpdateState) => void): () => void {
  return follow(onState, () => invoke<UpdateState>('update_state'));
}

/** As followUpdates, for the Settings window, which asks by event. */
export function followUpdatesInSettings(onState: (state: UpdateState) => void): () => void {
  return follow(onState, async () => {
    await emit(UPDATE_REQUEST, { action: 'state' } satisfies UpdateRequestEvent);
    return null;
  });
}

/** Settings > Updates' Check now. The result arrives as a state change. */
export async function checkForUpdates(): Promise<void> {
  await emit(UPDATE_REQUEST, { action: 'check' } satisfies UpdateRequestEvent);
}

/** Settings > Updates' Restart now. Rust asks one document window to run restartToUpdate. */
export async function restartFromSettings(): Promise<void> {
  await emit(UPDATE_REQUEST, { action: 'restart' } satisfies UpdateRequestEvent);
}

/** Calls `onNoWindow` when Rust found no document window to run Restart now. Returns a stop function. */
export function followRestartRefusals(onNoWindow: () => void): () => void {
  const stop = listen(UPDATE_NO_WINDOW, () => onNoWindow());
  stop.catch((err) => console.error('Could not listen for restart refusals:', err));
  return () => void stop.then((unlisten) => unlisten()).catch(() => {});
}

/** The update bar's Later: Rust hides the bar in every window until the next launch. */
export async function dismissUpdate(): Promise<void> {
  await emit(UPDATE_REQUEST, { action: 'later' } satisfies UpdateRequestEvent);
}

/** Calls `onRestart` when Settings' Restart now picks this window. Returns a stop function. */
export function listenForRestartRequests(label: string, onRestart: () => void): () => void {
  // Every window hears each request; only the one it names runs it.
  const stop = listen<UpdateRestartEvent>(UPDATE_RESTART, ({ payload }) => {
    if (payload.label === label) onRestart();
  });
  stop.catch((err) => console.error('Could not listen for restart requests:', err));
  return () => void stop.then((unlisten) => unlisten()).catch(() => {});
}

/**
 * A window closed mid-round, or whose end announcement failed, never says its round ended.
 * After this long it counts as over; a request sent meanwhile is still dropped by the
 * window running the round.
 */
export const ROUND_GIVE_UP_MS = 30_000;

/**
 * Calls `onRunning` with true while any window runs a quit or update round, and false once
 * none does. Settings uses it to turn Restart now off. Returns a stop function.
 */
export function followQuitRounds(onRunning: (running: boolean) => void): () => void {
  const running = new Map<string, ReturnType<typeof setTimeout>>();
  const end = (label: string) => {
    clearTimeout(running.get(label));
    running.delete(label);
  };
  const stop = listen<QuitRoundEvent>(QUIT_ROUND, ({ payload }) => {
    end(payload.label);
    if (payload.running) {
      running.set(
        payload.label,
        setTimeout(() => {
          end(payload.label);
          onRunning(running.size > 0);
        }, ROUND_GIVE_UP_MS),
      );
    }
    onRunning(running.size > 0);
  });
  stop.catch((err) => console.error('Could not follow quit rounds:', err));
  return () => {
    for (const label of [...running.keys()]) end(label);
    void stop.then((unlisten) => unlisten()).catch(() => {});
  };
}

/**
 * "Update ready: restart" and the update bar's Restart now: the quit prompts run in every
 * window first, then Rust installs and relaunches. Cancel leaves the update ready.
 * A call while a round runs joins it: a second round would install again if the first failed.
 */
export function restartToUpdate(workspace?: Pick<Workspace, 'docIdsInOrder' | 'activateDoc'>): Promise<void> {
  restartRound ??= runQuitRounds(workspace, () => invoke('install_update'), 'update')
    .then(() => {})
    .finally(() => (restartRound = null));
  return restartRound;
}

let restartRound: Promise<void> | null = null;

// Listens before asking, so a change between the two is not missed.
function follow(
  onState: (state: UpdateState) => void,
  ask: () => Promise<UpdateState | null>,
): () => void {
  let stopped = false;
  let newest = -1;
  const take = (state: UpdateState) => {
    if (stopped || state.revision <= newest) return;
    newest = state.revision;
    onState(state);
  };
  const stop = listen<UpdateState>(UPDATE_STATE, ({ payload }) => take(payload));
  stop
    .then(ask)
    .then((state) => state && take(state))
    .catch((err) => console.error('Could not read the update state:', err));
  return () => {
    stopped = true;
    void stop.then((unlisten) => unlisten()).catch(() => {});
  };
}

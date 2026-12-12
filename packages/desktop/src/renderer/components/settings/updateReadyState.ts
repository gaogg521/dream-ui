/**
 * Copyright 2026 One Work
 */

export const UPDATE_READY_STATE_EVENT = 'one-update-ready-state-changed';

export type UpdateReadyState = {
  /** A downloaded update is sitting there waiting to be installed. */
  ready: boolean;
  /**
   * A newer version exists — found by a check, possibly still downloading.
   * `ready` is the subset of this where the bytes have already arrived; the
   * titlebar prompt keys off `available` so it appears the moment a version is
   * found rather than minutes later when a ~700 MB download finishes.
   */
  available?: boolean;
  version: string;
  filePath?: string;
  preparing?: boolean;
};

let currentUpdateReadyState: UpdateReadyState = {
  ready: false,
  available: false,
  version: '',
};

export const getUpdateReadyState = () => currentUpdateReadyState;

export const setUpdateReadyState = (state: UpdateReadyState) => {
  currentUpdateReadyState = state;
  window.dispatchEvent(new CustomEvent<UpdateReadyState>(UPDATE_READY_STATE_EVENT, { detail: state }));
};

export const subscribeUpdateReadyState = (listener: (state: UpdateReadyState) => void) => {
  const handler = (evt: Event) => {
    listener((evt as CustomEvent<UpdateReadyState>).detail);
  };
  window.addEventListener(UPDATE_READY_STATE_EVENT, handler);
  return () => window.removeEventListener(UPDATE_READY_STATE_EVENT, handler);
};

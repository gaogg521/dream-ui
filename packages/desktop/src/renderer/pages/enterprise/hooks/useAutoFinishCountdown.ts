/**
 * Copyright 2026 One Work
 */

import { useEffect, useState } from 'react';

/**
 * Counts `seconds` down while `active`, then fires `onFinish` once.
 *
 * Used by the enterprise wizard's last step: the join already succeeded and
 * the only control left says "done", so the page returns to the conversation
 * by itself. The remaining count is rendered on that button — a screen that
 * navigates on its own with no warning reads as a glitch.
 *
 * Going inactive resets it, so re-entering the step starts a fresh countdown
 * rather than firing immediately on a stale zero.
 */
export const useAutoFinishCountdown = (active: boolean, seconds: number, onFinish: () => void): number => {
  const [remaining, setRemaining] = useState(seconds);

  useEffect(() => {
    if (!active) {
      setRemaining(seconds);
      return;
    }
    const timer = setInterval(() => {
      setRemaining((value) => (value > 0 ? value - 1 : value));
    }, 1000);
    return () => clearInterval(timer);
  }, [active, seconds]);

  useEffect(() => {
    if (!active || remaining > 0) return;
    onFinish();
    // `onFinish` navigates away; it must not re-fire if the caller re-renders
    // with a new callback identity before the unmount lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, remaining]);

  return remaining;
};

export default useAutoFinishCountdown;

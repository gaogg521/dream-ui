import { blurActiveElement } from '@/renderer/utils/ui/focus';
import { WORKSPACE_TOGGLE_EVENT, dispatchWorkspaceStateEvent } from '@/renderer/utils/workspace/workspaceEvents';
import { useEffect, useState } from 'react';

type UseWorkspaceCollapseParams = {
  workspaceEnabled: boolean;
  isMobile: boolean;
  /**
   * Identifier whose change forces a mobile collapse (typically the active
   * conversation id; in team mode, the active agent's conversation id).
   */
  conversation_id?: string;
  /**
   * Stable key used to persist the user's manual toggle preference. Single-chat
   * uses `conversation_id`; team mode passes `team_id` so the preference
   * survives agent-tab switches and follows the team as a whole.
   */
  preferenceKey?: string;
};

type UseWorkspaceCollapseReturn = {
  rightSiderCollapsed: boolean;
  setRightSiderCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
};

const readStoredCollapsed = (preferenceKey: string | undefined): boolean => {
  if (!preferenceKey || typeof window === 'undefined') return true;
  try {
    return localStorage.getItem(`workspace-preference-${preferenceKey}`) !== 'expanded';
  } catch {
    return true;
  }
};

/** Starts closed and restores only a manually selected desktop preference. */
export function useWorkspaceCollapse({
  workspaceEnabled,
  isMobile,
  conversation_id,
  preferenceKey,
}: UseWorkspaceCollapseParams): UseWorkspaceCollapseReturn {
  const [rightSiderCollapsed, setRightSiderCollapsed] = useState(
    () => !workspaceEnabled || isMobile || readStoredCollapsed(preferenceKey)
  );

  useEffect(() => {
    setRightSiderCollapsed(!workspaceEnabled || isMobile || readStoredCollapsed(preferenceKey));
  }, [conversation_id, isMobile, preferenceKey, workspaceEnabled]);

  // Listen for workspace toggle events
  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const handleWorkspaceToggle = (event: Event) => {
      if (!workspaceEnabled) {
        return;
      }
      // Mark the cancelable event as handled so keyboard callers only suppress
      // the native shortcut when a mounted workspace actually toggles.
      event.preventDefault();
      setRightSiderCollapsed((prev) => {
        const newState = !prev;
        if (preferenceKey) {
          try {
            localStorage.setItem(`workspace-preference-${preferenceKey}`, newState ? 'collapsed' : 'expanded');
          } catch {
            // ignore errors
          }
        }
        return newState;
      });
    };
    window.addEventListener(WORKSPACE_TOGGLE_EVENT, handleWorkspaceToggle);
    return () => {
      window.removeEventListener(WORKSPACE_TOGGLE_EVENT, handleWorkspaceToggle);
    };
  }, [workspaceEnabled, preferenceKey]);

  useEffect(() => {
    if (workspaceEnabled) dispatchWorkspaceStateEvent(rightSiderCollapsed);
  }, [rightSiderCollapsed, workspaceEnabled]);

  // Mobile: blur active element on conversation switch to prevent soft keyboard
  useEffect(() => {
    if (!isMobile) {
      return;
    }
    const rafId = requestAnimationFrame(() => {
      blurActiveElement();
    });
    return () => cancelAnimationFrame(rafId);
  }, [conversation_id, isMobile]);

  return { rightSiderCollapsed, setRightSiderCollapsed };
}

import { ipcBridge } from '@/common';
import { useEffect, useRef } from 'react';
import { useSWRConfig } from 'swr';
import { useMessageList } from '../Messages/hooks';
import { toLocalFileHref } from '@/renderer/components/Markdown/markdownUtils';
import {
  DELIVERY_MAX_PROBES_PER_PASS,
  canProbeDelivery,
  deliveryParent,
  deliveryPaths,
  folderContains,
  isDeliveryProcessed,
  markDeliveryProcessed,
  recordDeliveryFailure,
  sharedDeliveryAttempts,
} from './deliveryFolders';
import { getCurrentProject } from './currentProjectStore';
import { reveal } from './explorerStore';
import { isBackendHttpError } from '@/common/adapter/httpBridge';
import { PROJECT_ERROR_DUPLICATE, PROJECT_ERROR_OVERLAP } from '@/common/types/project';

/** Persist verified delivery roots on the owning project, including historical replies. */
export function useDeliveryFolders(conversationId: string) {
  const messages = useMessageList();
  const { mutate } = useSWRConfig();
  const queue = useRef(Promise.resolve());

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      const candidates = deliveryPaths(messages);
      if (!candidates.length) return;
      queue.current = queue.current
        .then(async () => {
          if (cancelled) return;
          const conversation = await ipcBridge.conversation.get.invoke({ id: conversationId });
          const projectId = conversation?.project_id;
          if (!projectId || cancelled) return;
          const detail = await ipcBridge.project.get.invoke({ project_id: projectId });
          const roots = detail.explorer.entries.map((entry) => entry.display_path);
          let probes = 0;
          // Newest replies first: they are the deliveries the user is looking at, and the
          // per-pass budget below is spent on them before any old history.
          for (const path of candidates.toReversed()) {
            if (cancelled) return;
            const key = `${projectId}:${path}`;
            if (isDeliveryProcessed(key)) continue;
            if (roots.some((root) => folderContains(root, path))) {
              markDeliveryProcessed(key);
              continue;
            }
            if (!canProbeDelivery(sharedDeliveryAttempts(), key, Date.now())) continue;
            if (probes >= DELIVERY_MAX_PROBES_PER_PASS) break;
            probes += 1;
            try {
              const metadata = await ipcBridge.fs.getFileMetadata.invoke({ path });
              if (!metadata) {
                recordDeliveryFailure(sharedDeliveryAttempts(), key, Date.now());
                continue;
              }
              const folder = metadata.isDirectory ? path : deliveryParent(path);
              // A delivery must not turn an entire drive or filesystem into a project root.
              if (!folder || /^(?:[A-Za-z]:\/?|\/)$/u.test(folder)) continue;
              // The backend rejects a folder that *contains* an existing root as an
              // overlap, and answers the reverse (a folder inside a root) by focusing
              // that root. Testing only the inside direction here left an ancestor
              // delivery looking un-attached forever: every pass re-posted it and took
              // another 409 back, which is where this project's attach traffic came
              // from. Both directions mean "already covered", so neither is attached.
              if (!roots.some((root) => folderContains(root, folder) || folderContains(folder, root))) {
                const entry = await ipcBridge.project.attachFolder.invoke({
                  project_id: projectId,
                  uri: toLocalFileHref(folder),
                });
                roots.push(entry.display_path);
                await mutate(`explorer-project/${projectId}`);
                if (getCurrentProject() === projectId) reveal({ pe_id: entry.pe_id, relative_path: '' });
              }
              markDeliveryProcessed(key);
            } catch (error) {
              // A rejected attach is the project's settled answer about this folder, not a
              // transient miss, so retrying can only produce the same 409. Retire the path.
              if (
                isBackendHttpError(error) &&
                (error.code === PROJECT_ERROR_OVERLAP || error.code === PROJECT_ERROR_DUPLICATE)
              ) {
                markDeliveryProcessed(key);
                continue;
              }
              // Incomplete streamed paths and files removed since an older reply are retried a
              // few times, spaced out (see `canProbeDelivery`). Log the message, not the error
              // object: console arguments are deep-copied by the error reporter on this thread.
              recordDeliveryFailure(sharedDeliveryAttempts(), key, Date.now());
              console.debug(
                '[delivery-folders] Could not associate delivery:',
                error instanceof Error ? error.message : error
              );
            }
          }
        })
        .catch((error) => console.debug('[delivery-folders] Could not load owning project', error));
    }, 800);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [conversationId, messages, mutate]);
}

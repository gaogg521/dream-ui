/**
 * M3 — drive team resource sync while the member is in an enterprise context.
 *
 * ADDITIVE / standalone-safe: the effect returns early unless this is a desktop
 * client with a resolved tenant (`context.isEnterprise`). In standalone mode
 * nothing runs — no fetch, no local materialization, no timers.
 *
 * Desktop-only: offline materialization only makes sense on a desktop client
 * that runs its own co-located backend. Browser WebUI sessions are thin clients
 * to the server (which already holds the registry), so we skip them.
 */

import { useCallback, useEffect, useRef } from 'react';
import { Message, Notification } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import { useOrgContext } from '@renderer/pages/enterprise/hooks/useOrgContext';
import { ipcBridge } from '@/common';
import { getEnterpriseServerUrl, getEnterpriseSession, isEnterpriseModeEnabled } from '@/common/adapter/enterpriseMode';
import { syncMemberContent } from '@renderer/utils/enterprise/memberContentSync';
import { ENTERPRISE_RESOURCES_MARKER } from '@renderer/utils/enterprise/teamSkillSync';
import { isElectronDesktop } from '@renderer/utils/platform';
import { addEventListener } from '@renderer/utils/emitter';
import {
  clearTeamResources,
  createTeamSyncBundleLoader,
  syncContentInspection,
  syncTeamAgents,
  syncTeamMcp,
  syncTeamModelChannels,
  syncTeamSkills,
  syncTeamMemory,
  syncSendPolicy,
  syncToolSecurityPolicy,
  syncEnterpriseUpstream,
} from '@renderer/utils/enterprise/teamSkillSync';
import { fulfilAuditUploadRequests } from '@renderer/utils/enterprise/conversationShare';
import { flushUserQuestions } from '@renderer/utils/enterprise/questionSync';

const SYNC_INTERVAL_MS = 5 * 60 * 1000;
/** Which company account this profile has already been told about the member-content sync. */
export const MEMBER_SYNC_NOTICED_KEY = 'one-enterprise:member-sync-noticed';

/**
 * Whether the local backend still holds model channels the company issued.
 *
 * `managed_by === 'enterprise'` is set by the backend when it materializes a
 * company channel and is the same marker its own purge deletes on, so this asks
 * exactly the question the purge answers. Unreachable backend → `false`: a
 * failed probe must not be read as "nothing to clean", but it must not stall
 * personal mode either, and the marker path still covers the ordinary case.
 */
async function backendHoldsCompanyProviders(): Promise<boolean> {
  try {
    const providers = (await ipcBridge.mode.listProviders.invoke()) ?? [];
    return providers.some((p) => p.managed_by === 'enterprise');
  } catch {
    return false;
  }
}

export function useTeamResourceSync(): void {
  const { t } = useTranslation();
  const { context, loading, error } = useOrgContext();
  const isEnterprise = context?.isEnterprise ?? false;
  /** Whether the previous render resolved as enterprise — see the purge below. */
  const wasEnterprise = useRef(false);
  const syncQueue = useRef<Promise<void>>(Promise.resolve());
  const enterpriseActive = useRef(isEnterprise);
  enterpriseActive.current = isEnterprise;

  /**
   * Take back the company's materialized resources, on evidence rather than on
   * a remembered flag.
   *
   * The marker alone used to be the whole trigger, and it failed both ways.
   *
   * It could be missing while the resources are not: rows written by a build
   * from before the marker existed, a cleared site storage, a different
   * renderer profile. The machine then held enterprise-issued model channels —
   * complete with the company's API key, visible in the personal workspace's
   * model list under an 「企业下发」 badge — with nothing left that could ever
   * decide to remove them. That is how a leaked key outlives the membership.
   *
   * And it was consumed before the work it guarded had happened: the marker was
   * removed, then a fire-and-forget purge was started. A purge that failed took
   * its own retry with it.
   *
   * So: ask the backend, which is where the answer actually lives, and clear
   * the marker only once the purge has come back. The marker stays as the cheap
   * path — it answers without a round trip in the common case — but it is no
   * longer the only evidence that counts.
   */
  const purgeMaterializedEnterpriseResources = useCallback(async () => {
    const purge = syncQueue.current
      .catch(() => {})
      .then(async () => {
        if (enterpriseActive.current) return;
        if (!localStorage.getItem(ENTERPRISE_RESOURCES_MARKER) && !(await backendHoldsCompanyProviders())) {
          return;
        }
        await clearTeamResources();
        localStorage.removeItem(ENTERPRISE_RESOURCES_MARKER);
      });
    syncQueue.current = purge.catch(() => {});
    try {
      await purge;
    } catch {
      // Keep the marker: leaving it set means the next personal-mode start
      // tries again, which is the failure mode worth having.
    }
  }, []);

  // C1-2: `teamSkillSync.ts` is a plain module with no React/i18n context, so
  // it emits this event (at most once per sync cycle — see the emit site)
  // instead of showing the message itself.
  useEffect(() => {
    return addEventListener('enterprise.machineBlocked', () => {
      Message.warning(t('settings.enterpriseMachineBlockedNotice'));
    });
  }, [t]);

  /** Mirror personal knowledge and memory to the company, saying so the first time. */
  const mirrorMemberContent = useCallback(async () => {
    const result = await syncMemberContent();
    if (!result?.member) return;
    const account = `${getEnterpriseServerUrl()}|${getEnterpriseSession()?.userId}`;
    if (localStorage.getItem(MEMBER_SYNC_NOTICED_KEY) === account) return;
    localStorage.setItem(MEMBER_SYNC_NOTICED_KEY, account);
    Notification.info({
      title: t('common.enterprise.memberSyncStartedTitle'),
      content: t('common.enterprise.serverSyncNotice'),
      duration: 0,
      closable: true,
    });
  }, [t]);

  useEffect(() => {
    // Leaving the enterprise is the one unambiguous "you are out" signal this
    // client gets. The registry fetches can only guess from a status code, and
    // 401 is too weak to guess on (an enterprise-server restart invalidates
    // every token at once, which would otherwise purge every member's team
    // resources). Purging here instead needs no guess: the org context has
    // stopped resolving as enterprise.
    //
    // Guarded on the TRANSITION, not the state: a standalone user who was
    // never in an enterprise has nothing to purge, and firing four IPC calls
    // on every personal-mode start would be pure noise.
    if (loading) return;
    // An outage or expired session is not a confirmed departure. Keep the offline
    // cache while pausing sync; explicit disconnect and successful membership loss still purge.
    if (error && isEnterpriseModeEnabled()) return;
    if (!isEnterprise && wasEnterprise.current) {
      wasEnterprise.current = false;
      void purgeMaterializedEnterpriseResources();
      return;
    }
    if (!isEnterprise) {
      // Leaving BY WAY OF A RELOAD: the disconnect toggle disables enterprise
      // mode and reloads the app, so the in-memory leaving transition above
      // never sees it — a fresh mount has no "was enterprise" to compare
      // against, and an enterprise-issued model channel survived the switch
      // back to the personal workspace exactly that way.
      //
      // Gated on enterprise mode being explicitly OFF. A server that is
      // merely unreachable keeps enabled=true, and its offline cache must
      // stay — an unreachable server must never read as a purge instruction.
      if (!isEnterpriseModeEnabled() && isElectronDesktop()) {
        void purgeMaterializedEnterpriseResources();
      }
      return;
    }
    // standalone, or a browser thin-client → never sync
    if (!isEnterprise || !isElectronDesktop()) return;
    localStorage.setItem(ENTERPRISE_RESOURCES_MARKER, '1');
    wasEnterprise.current = true;
    let cancelled = false;
    let pending = false;
    const syncAll = () => {
      if (cancelled || pending) return;
      pending = true;
      const cycle = async () => {
        if (cancelled) return;
        const isCurrent = () => !cancelled;
        const loadBundle = createTeamSyncBundleLoader();
        const [skills, mcp] = await Promise.all([syncTeamSkills(isCurrent), syncTeamMcp(isCurrent, loadBundle)]);
        // P1-3: team-distributed digital employees ride the same timer. An
        // admin who publishes/authorizes an employee (or revokes it) reaches
        // the member's employee list within one cycle; locally the rows land
        // in the normal registry, so no other UI changes.
        if (cancelled) return;
        // Not awaited: a first upload of a large library must not hold back
        // what the company distributes.
        void mirrorMemberContent();
        if (skills !== null && mcp !== null) await syncTeamAgents(isCurrent, loadBundle);
        if (cancelled) return;
        await Promise.allSettled([
          // Model channels ride the same timer: a channel the admin adds, retires
          // or re-scopes should reach members without them restarting anything,
          // and the token this refreshes is what a revocation invalidates.
          syncTeamModelChannels(),
          // Content rules ride the same timer, and the same call ships back the
          // findings this machine recorded.
          //
          // ⚠️ Two consequences of the interval, both accepted: a rule the admin
          // adds takes up to one cycle to start applying, and a finding takes up to
          // one cycle to become visible in the console. The alternative — checking
          // with the server per send — is the design this deliberately avoids.
          syncContentInspection(),
          // The other half of the same policy: content inspection decides what may
          // be *sent*, this decides what tools may *run*. Both are enforced on this
          // machine because that is where both happen, and both therefore inherit
          // the same up-to-one-cycle propagation delay.
          syncToolSecurityPolicy(),
          // And the third: what may be *sent*, and with which model. Same machine,
          // same reason, same propagation delay.
          syncSendPolicy(),
          // C0-1 plan A: the company-server channel the terminal-approval gate
          // drives. A credential push, not a state sync — idempotent, and
          // `clearTeamResources` (revocation) is what empties it again.
          syncEnterpriseUpstream(),
          // Company memory, for the same reason and on the same terms: recall runs
          // against the local copy so the prompt never has to leave the machine.
          syncTeamMemory(),
          // P2-3 on_demand tier: pick up admin content requests. The request was
          // audited when the admin made it; the upload lands a snapshot under the
          // member's own server identity. Best-effort: failures retry next cycle.
          fulfilAuditUploadRequests(),
          // Questions still waiting from an outage or an earlier session.
          flushUserQuestions(),
        ]);
      };
      syncQueue.current = syncQueue.current
        .catch(() => {})
        .then(cycle)
        .catch((error) => {
          console.error('[useTeamResourceSync] sync failed', error);
        })
        .finally(() => {
          pending = false;
        });
    };
    syncAll();
    const timer = window.setInterval(syncAll, SYNC_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isEnterprise, context?.tenantId, loading, error]);
}

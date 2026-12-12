/**
 * Desktop enterprise onboarding — connect → sign in → join, ONE page.
 *
 * Reached from the sidebar identity pill (「登录 / 加入项目组」), from the
 * settings pages' login buttons, and back from the sso-callback deep link.
 * This used to be a bare login-channel picker while connecting lived on one
 * settings page and the invite-code form on another, each page pointing at
 * the other two — three entrances narrating one task (E6). The settings pages
 * keep status views and single-item edits; the narrative lives here and
 * nowhere else.
 *
 * Auth still happens in the system browser (credentials never enter the
 * Electron renderer — see enterpriseBrowserLogin.ts). A completed browser
 * login hands the token back via the deep link, which lands the app back on
 * this page with a session present, i.e. at step 3.
 */

import React, { useEffect, useRef, useState } from 'react';
import useAutoFinishCountdown from './hooks/useAutoFinishCountdown';
import { Alert, AutoComplete, Button, Input, Message } from '@arco-design/web-react';
import { Left } from '@icon-park/react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ipcBridge } from '@/common';
import { isBackendHttpError } from '@/common/adapter/httpBridge';
import {
  getEnterpriseServerUrl,
  getEnterpriseSession,
  isEnterpriseModeEnabled,
  setEnterpriseModeEnabled,
} from '@/common/adapter/enterpriseMode';
import { DEPLOYMENT_ROLE_CHANGED_EVENT, normalizeEnterpriseServerUrl } from '@/common/config/webuiEnterpriseConfig';
import { ORG_CONTEXT_CHANGED_EVENT, useOrgContext } from './hooks/useOrgContext';
import { persistDeploymentServerUrl, useDeploymentRole } from '@renderer/hooks/enterprise/useDeploymentRole';
import { describeConnectFailure, readLocalClientInfo } from '@renderer/pages/settings/components/EnterpriseServerCard';
import { probeRemoteEnterpriseServer, resolveEnterpriseServer } from '@renderer/utils/enterprise/probeEnterpriseServer';
import EnterpriseLoginChannelPanel from './components/EnterpriseLoginChannelPanel';
import { openEnterprisePasswordLoginInBrowser } from '@renderer/utils/enterprise/enterpriseBrowserLogin';
import '@renderer/pages/login/LoginPage.css';

type Step = 1 | 2 | 3;

const STEPS: ReadonlyArray<{ step: Step; labelKey: string; labelDefault: string }> = [
  { step: 1, labelKey: 'common.enterprise.wizardStepConnect', labelDefault: '连接服务器' },
  { step: 2, labelKey: 'common.enterprise.wizardStepLogin', labelDefault: '登录' },
  { step: 3, labelKey: 'common.enterprise.wizardStepJoin', labelDefault: '加入项目组' },
];

/** Seconds the finished wizard waits before returning to the conversation. */
const AUTO_FINISH_SECONDS = 3;

const EnterpriseLoginPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { serverUrl: savedUrl, serverUrlHistory } = useDeploymentRole();
  // Org context decides what step 3 shows: joined (SSO auto-placed, or invite
  // accepted) vs still outside. Before a session exists the remote answers
  // 401 and `context` stays null — that is exactly the pre-step-3 state, and
  // the hook's error branch is never rendered here.
  const { context } = useOrgContext();

  const [connected, setConnected] = useState(isEnterpriseModeEnabled());
  // getEnterpriseSession() parses localStorage fresh every render and returns
  // a new object each time — depend on the boolean, never the object.
  const [hasSession, setHasSession] = useState(() => Boolean(getEnterpriseSession()));
  const [step, setStep] = useState<Step>(() => {
    if (!isEnterpriseModeEnabled()) return 1;
    if (!getEnterpriseSession()) return 2;
    return 3;
  });
  /**
   * Live reachability of the saved address, probed whenever step 1 shows the
   * connected summary. The mode flag alone lies: it stays `true` after the
   * server dies or the stored address goes stale (e.g. a history entry from
   * another environment), and step 1 then claimed 「已连接」 for a server that
   * answers nothing (N1). The channel panel's copy depends on the same truth.
   */
  const [probe, setProbe] = useState<'probing' | 'ok' | 'unreachable' | 'no-enterprise' | null>(null);
  const [editingAddress, setEditingAddress] = useState(false);

  // Step 1 — address entry. A `?remote=` query (from the settings pages'
  // login buttons) prefills the field; the saved address is the next fallback.
  const [url, setUrl] = useState(() => searchParams.get('remote')?.trim() || '');
  const [connecting, setConnecting] = useState(false);

  // Invitation drafts are scoped to the hosting server and survive the browser callback.
  const remoteOrigin = getEnterpriseServerUrl() || searchParams.get('remote')?.replace(/\/+$/, '') || null;
  const draftKey = `onework:project-invite:${remoteOrigin ?? ''}`;
  const readInviteDraft = () => {
    try {
      return sessionStorage.getItem(draftKey) ?? '';
    } catch {
      return '';
    }
  };
  const [inviteCode, setInviteCode] = useState(readInviteDraft);
  const previousDraftKey = useRef(draftKey);
  useEffect(() => {
    if (previousDraftKey.current !== draftKey) {
      previousDraftKey.current = draftKey;
      setInviteCode(readInviteDraft());
      return;
    }
    try {
      if (inviteCode.trim()) sessionStorage.setItem(draftKey, inviteCode.trim());
      else sessionStorage.removeItem(draftKey);
    } catch {
      /* Storage can be unavailable in restricted browser contexts. */
    }
  }, [draftKey, inviteCode]);
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    document.body.classList.add('login-page-active');
    return () => document.body.classList.remove('login-page-active');
  }, []);

  // savedUrl arrives asynchronously (config service) — prefill once.
  useEffect(() => {
    setUrl((prev) => prev || savedUrl || '');
  }, [savedUrl]);

  // A browser login completed → the deep link reloads this page with a
  // session present. Advance to the join step when a session APPEARS — but
  // only on the false→true transition. A user who already has a session and
  // deliberately walked back to step 2 to re-login as someone else must not
  // be bounced forward again (the mount-time initial step covers the
  // reload-based deep-link arrival, so this is for in-place appearances).
  const prevHasSession = useRef(hasSession);
  useEffect(() => {
    if (hasSession && !prevHasSession.current && step === 2) setStep(3);
    prevHasSession.current = hasSession;
  }, [hasSession, step]);

  // Mirror a session arriving without a reload (defensive; the deep-link path
  // reloads the whole renderer).
  useEffect(() => {
    setHasSession(Boolean(getEnterpriseSession()));
  }, [step]);

  // Probe the saved address whenever one is connected (and again after edits),
  // so 「已连接」 reflects a server that actually answers.
  //
  // Deliberately NOT gated on `step === 1`. It used to be, and that left the
  // whole unreachable story invisible to the people most likely to hit it: a
  // member who already has a session lands on step 3, the probe never ran, and
  // Last step, nothing left to do: the wizard has already joined the project
  // group and the only button on screen says "done". Leaving the user parked
  // on a success card waiting for them to dismiss it is busywork, so it
  // returns to the conversation by itself. The button counts down rather than
  // navigating silently — a screen that changes on its own with no warning
  // reads as a glitch — and clicking it still goes immediately.
  const joinedAndDone = step === 3 && Boolean(context?.isEnterprise) && !inviteCode.trim();
  const finishCountdown = useAutoFinishCountdown(joinedAndDone, AUTO_FINISH_SECONDS, () => {
    void navigate('/guid');
  });

  // an unreachable server produced no warning at all — the invite form was
  // simply presented as actionable and every submission failed with nothing on
  // screen explaining why. Reachability is a fact about the server, not about
  // which step is open or whether anyone is logged in.
  useEffect(() => {
    if (!connected || editingAddress) {
      setProbe(null);
      return;
    }
    const url = getEnterpriseServerUrl();
    if (!url) {
      setProbe(null);
      return;
    }
    let cancelled = false;
    setProbe('probing');
    void probeRemoteEnterpriseServer(url).then((result) => {
      if (cancelled) return;
      setProbe(result === 'ok' ? 'ok' : result === 'no-enterprise' ? 'no-enterprise' : 'unreachable');
    });
    return () => {
      cancelled = true;
    };
  }, [connected, editingAddress, step]);

  const stepLabel = (s: (typeof STEPS)[number]) => t(s.labelKey, { defaultValue: s.labelDefault });

  /** Step 1 = connect. Reuses the deployment card's probe so "type address →
   * connect" behaves identically in both places (single source of truth). */
  const handleConnect = async () => {
    const normalized = normalizeEnterpriseServerUrl(url);
    if (!normalized) {
      Message.warning(
        t('common.enterprise.serverUrlInvalid', {
          defaultValue: '请输入有效的地址，例如 http://192.168.1.10 或 https://ai.example.com',
        })
      );
      return;
    }
    setConnecting(true);
    try {
      const result = await resolveEnterpriseServer(normalized, await readLocalClientInfo());
      if (!result.ok) {
        Message.error(describeConnectFailure(result, t));
        return;
      }
      await persistDeploymentServerUrl(result.url);
      setUrl(result.url);
      if (result.adjustedFrom) {
        Message.info(
          t('common.enterprise.serverAdjusted', {
            typed: result.adjustedFrom,
            url: result.url,
            defaultValue: '{{typed}} 不是企业服务器入口，已自动改用 {{url}}。',
          })
        );
      }
      setEnterpriseModeEnabled(true);
      window.dispatchEvent(new CustomEvent(DEPLOYMENT_ROLE_CHANGED_EVENT));
      setConnected(true);
      setEditingAddress(false);
      setProbe('ok');
      setStep(2);
    } finally {
      setConnecting(false);
    }
  };

  const handleJoin = async () => {
    const code = inviteCode.trim();
    if (!code) {
      Message.warning(t('common.enterprise.inviteCodeRequired', { defaultValue: '请输入邀请码' }));
      return false;
    }
    if (!getEnterpriseSession()) {
      Message.warning(t('common.enterprise.projectInviteHint'));
      return false;
    }
    setJoining(true);
    try {
      const tenant = await ipcBridge.oneOrg.join.invoke({ code });
      Message.success(
        t('common.enterprise.joinSuccess', {
          name: tenant?.tenantName ?? '',
          defaultValue: '已加入企业 {{name}}',
        })
      );
      setInviteCode('');
      window.dispatchEvent(new CustomEvent(ORG_CONTEXT_CHANGED_EVENT));
      return true;
    } catch (e) {
      // A membership in some other group cannot prove that this invitation succeeded.
      if (isBackendHttpError(e) && e.code === 'ALREADY_IN_ENTERPRISE') {
        Message.info(t('common.enterprise.joinAlready', { defaultValue: '您已加入该项目组' }));
        return false;
      }
      const detail = isBackendHttpError(e) && e.backendMessage ? `: ${e.backendMessage}` : '';
      Message.error(t('common.enterprise.joinFailed', { defaultValue: '加入失败' }) + detail);
      return false;
    } finally {
      setJoining(false);
    }
  };

  /** The address-entry form: used for the not-connected state AND for the
   * N1 flows (unreachable / no-enterprise / user pressed 修改地址). */
  const renderAddressInput = () => (
    <>
      {/* Editing context for an ALREADY-connected user: without this the edit
          form is visually identical to first-time onboarding, and the user
          has no idea what they are about to change (real-client feedback). */}
      {connected && getEnterpriseServerUrl() ? (
        <div className='text-12px text-t-tertiary mb-8px'>
          {t('common.enterprise.wizardEditingContext', {
            defaultValue: '当前已连接：{{url}}。只有新地址连接成功后才会切换，取消不会改动现有连接。',
            url: getEnterpriseServerUrl(),
          })}
        </div>
      ) : null}
      <div className='text-13px text-t-secondary mb-8px'>
        {t('common.enterprise.serverUrlLabel', { defaultValue: '企业服务器地址' })}
      </div>
      <div className='flex gap-8px'>
        <AutoComplete
          value={url}
          onChange={setUrl}
          data={serverUrlHistory}
          placeholder={t('common.enterprise.serverUrlPlaceholder', {
            defaultValue: '例如 http://192.168.1.10 或 https://ai.example.com',
          })}
          style={{ flex: 1 }}
        />
        <Button type='primary' loading={connecting} onClick={() => void handleConnect()}>
          {t('common.enterprise.wizardConnectButton', { defaultValue: '连接' })}
        </Button>
      </div>
      <div className='text-11px text-t-tertiary mt-8px'>
        {t('common.enterprise.serverUrlHint', {
          defaultValue:
            '填写管理员提供的企业版访问地址，也就是浏览器打开企业管理后台用的地址。一般不带端口；不要填 25808、25809 这类内部端口。',
        })}
      </div>
      <Alert
        type='info'
        className='mt-12px'
        content={t('common.enterprise.wizardConnectHint', {
          defaultValue: '连接后，你发送的提问和助手记忆会同步到该服务器，管理员可以查看；本机知识库不会上传。',
        })}
      />
      {/* Escape hatch: editing must never trap a connected user in onboarding. */}
      {connected ? (
        <div className='flex justify-center mt-12px'>
          <Button type='text' onClick={() => setEditingAddress(false)}>
            {t('common.cancel', { defaultValue: '取消' })}
          </Button>
        </div>
      ) : null}
    </>
  );

  const renderStepIndicator = () => (
    <div className='enterprise-login__steps'>
      {STEPS.map((s, index) => {
        // Forward navigation unlocks when the prerequisite holds; going back
        // is always allowed. Step 2 stays reachable even when disconnected:
        // that is the fallback where「本地账户」opens the LOCAL WebUI login
        // (personal / server mode must keep that path, see red line 3), and
        // the channel panel explains the not-connected state itself.
        const reachable = s.step === 1 || s.step === 2 || (s.step === 3 && connected && hasSession);
        const active = step === s.step;
        // Three visually distinct states (real-client feedback: with one flat
        // dim style the whole row read as disabled):
        //   active     — primary border + tinted background
        //   reachable  — solid border, normal text
        //   locked     — dashed border, dimmed, not-allowed cursor
        return (
          <React.Fragment key={s.step}>
            {index > 0 && <span className='enterprise-login__connector' aria-hidden='true' />}
            <Button
              onClick={() => reachable && setStep(s.step)}
              className='enterprise-login__step'
              aria-current={active ? 'step' : undefined}
              disabled={!reachable}
            >
              <span className='text-12px text-t-secondary'>{s.step}</span>
              <span className={`text-13px ${active || reachable ? 'font-600 text-t-primary' : 'text-t-secondary'}`}>
                {stepLabel(s)}
              </span>
            </Button>
          </React.Fragment>
        );
      })}
    </div>
  );

  return (
    <div className='login-page enterprise-login-page'>
      <div className='login-page__card enterprise-login__card'>
        <div className='mb-12px'>
          <Button type='text' icon={<Left theme='outline' size='16' />} onClick={() => navigate('/guid')}>
            {t('common.back', { defaultValue: '返回' })}
          </Button>
        </div>
        <div className='login-page__header'>
          <h1 className='login-page__title'>
            {t('common.enterprise.loginPageTitle', { defaultValue: '登录您的账户' })}
          </h1>
          <p className='login-page__subtitle'>
            {t('common.enterprise.wizardSubtitle', { defaultValue: '连接企业服务器 → 登录 → 加入项目组' })}
          </p>
        </div>
        {renderStepIndicator()}

        {step === 1 && (
          <div>
            {connected && !editingAddress ? (
              <>
                {probe === 'probing' && (
                  <Alert
                    type='info'
                    className='mb-12px'
                    title={t('common.enterprise.wizardProbingTitle', { defaultValue: '正在检查与服务器的连接…' })}
                  />
                )}
                {probe === 'ok' && (
                  <>
                    <Alert
                      type='success'
                      className='mb-12px'
                      title={t('common.enterprise.wizardConnectedTitle', { defaultValue: '已连接企业服务器' })}
                      content={getEnterpriseServerUrl() ?? ''}
                    />
                    <div className='flex justify-center gap-8px'>
                      <Button type='primary' onClick={() => setStep(2)}>
                        {t('common.enterprise.wizardNextLogin', { defaultValue: '下一步：登录' })}
                      </Button>
                      <Button onClick={() => setEditingAddress(true)}>
                        {t('common.enterprise.wizardEditAddress', { defaultValue: '修改地址' })}
                      </Button>
                    </div>
                  </>
                )}
                {(probe === 'unreachable' || probe === 'no-enterprise') && (
                  <>
                    {/* The mode flag said connected but the address does not
                        answer (or answers without the enterprise API) — say
                        THAT, not 「已连接」, and drop the user straight into
                        the address editor (N1). */}
                    <Alert
                      type='warning'
                      className='mb-12px'
                      title={
                        probe === 'unreachable'
                          ? t('common.enterprise.wizardAddressUnreachableTitle', {
                              defaultValue: '保存的服务器地址连不上',
                            })
                          : t('common.enterprise.wizardAddressNoEnterpriseTitle', {
                              defaultValue: '该地址没有提供企业 API',
                            })
                      }
                      content={
                        (getEnterpriseServerUrl() ?? '') +
                        ' — ' +
                        (probe === 'unreachable'
                          ? t('common.enterprise.wizardAddressUnreachableHint', {
                              defaultValue: '请检查服务器是否在线、地址与端口是否正确，修改后重新连接。',
                            })
                          : t('common.enterprise.wizardAddressNoEnterpriseHint', {
                              defaultValue: '对方可能运行的是不带企业模块的版本，请确认地址或联系管理员。',
                            }))
                      }
                    />
                    {renderAddressInput()}
                  </>
                )}
              </>
            ) : (
              renderAddressInput()
            )}
          </div>
        )}

        {step === 2 && (
          <div>
            {!connected && (
              <Alert
                type='warning'
                className='mb-12px'
                content={t('common.enterprise.wizardLoginNeedsConnect', {
                  defaultValue: '请先完成第一步，连接企业服务器。',
                })}
              />
            )}
            <EnterpriseLoginChannelPanel
              remoteOrigin={remoteOrigin}
              oauthRedirect='/enterprise/login'
              projectInviteForm={
                <div>
                  <p className='text-13px text-t-secondary mt-0'>{t('common.enterprise.projectInviteHint')}</p>
                  <div className='flex flex-wrap gap-8px'>
                    <Input
                      className='flex-1 min-w-160px'
                      maxLength={128}
                      value={inviteCode}
                      onChange={setInviteCode}
                      placeholder={t('common.enterprise.projectInviteEntry')}
                    />
                    <Button
                      type='primary'
                      loading={joining}
                      style={{
                        background: 'rgb(var(--blue-6))',
                        borderColor: 'rgb(var(--blue-6))',
                        color: 'var(--color-white)',
                      }}
                      onClick={async () => {
                        if (!inviteCode.trim()) {
                          Message.warning(t('common.enterprise.inviteCodeRequired', { defaultValue: '请输入邀请码' }));
                          return;
                        }
                        if (!connected || probe === 'unreachable') {
                          Message.warning(
                            t('common.enterprise.wizardLoginNeedsConnect', {
                              defaultValue: '请先完成第一步，连接企业服务器。',
                            })
                          );
                          setStep(1);
                          return;
                        }
                        if (!getEnterpriseSession()) {
                          try {
                            await openEnterprisePasswordLoginInBrowser('/enterprise/login', { remoteOrigin });
                          } catch {
                            Message.error(t('common.enterprise.joinFailed', { defaultValue: '加入失败' }));
                          }
                          return;
                        }
                        if (await handleJoin()) setStep(3);
                      }}
                    >
                      {t(hasSession ? 'common.enterprise.joinButton' : 'common.enterprise.projectInviteSignIn')}
                    </Button>
                  </div>
                </div>
              }
            />
            {hasSession && (
              <div className='flex justify-center mt-12px'>
                <Button type='primary' onClick={() => setStep(3)}>
                  {t('common.enterprise.wizardNextJoin', { defaultValue: '下一步：加入项目组' })}
                </Button>
              </div>
            )}
          </div>
        )}

        {step === 3 && (
          <div>
            {context?.isEnterprise && !inviteCode.trim() ? (
              <>
                <Alert
                  type='success'
                  className='mb-12px'
                  title={t('common.enterprise.wizardJoinedTitle', { defaultValue: '已加入项目组' })}
                  content={context.tenantName ?? context.tenantId ?? ''}
                />
                <div className='flex justify-center'>
                  <Button type='primary' data-testid='btn-wizard-finish' onClick={() => void navigate('/guid')}>
                    {finishCountdown > 0
                      ? t('common.enterprise.wizardFinishCountdown', {
                          seconds: finishCountdown,
                          defaultValue: '完成（{{seconds}}s）',
                        })
                      : t('common.enterprise.wizardFinish', { defaultValue: '完成' })}
                  </Button>
                </div>
              </>
            ) : (
              <>
                {/* An unreachable server makes every submission here fail, so
                    say so and take the form out of play rather than presenting
                    it as actionable. Ordered before the login hint because a
                    server nobody can reach is the more fundamental blocker. */}
                {probe === 'unreachable' && (
                  <Alert
                    type='error'
                    className='mb-12px'
                    content={t('common.enterprise.wizardJoinUnreachableHint', {
                      defaultValue:
                        '无法连接企业服务器（{{url}}）。请回到第一步检查服务器地址——地址连通后才能加入项目组。',
                      url: getEnterpriseServerUrl() ?? '',
                    })}
                  />
                )}
                <div className='text-13px text-t-secondary mb-8px'>
                  {t('common.enterprise.joinHint', { defaultValue: '输入管理员提供的邀请码加入企业。' })}
                </div>
                <div className='flex gap-8px'>
                  <Input
                    value={inviteCode}
                    onChange={setInviteCode}
                    disabled={probe === 'unreachable'}
                    placeholder={t('common.enterprise.inviteCodePlaceholder', { defaultValue: '邀请码' })}
                    style={{ flex: 1 }}
                  />
                  <Button
                    type='primary'
                    loading={joining}
                    disabled={probe === 'unreachable'}
                    onClick={() => void handleJoin()}
                  >
                    {t('common.enterprise.joinButton', { defaultValue: '加入' })}
                  </Button>
                </div>
                {probe !== 'unreachable' && !hasSession && (
                  <Alert
                    type='warning'
                    className='mt-12px'
                    content={t('common.enterprise.joinNeedsLoginOnlyHint', {
                      defaultValue: '已连接企业服务器，还需先登录企业账号再加入。',
                    })}
                  />
                )}
              </>
            )}
          </div>
        )}

        <div className='login-page__footer'>
          <div className='login-page__footer-content'>
            <span>{t('login.footerPrimary', { defaultValue: '命令行 AI 的现代化体验' })}</span>
            <span className='login-page__footer-divider'>•</span>
            <span>{t('login.footerSecondary', { defaultValue: '高效且优雅' })}</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EnterpriseLoginPage;

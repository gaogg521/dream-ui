import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const upload = vi.hoisted(() => vi.fn());
vi.mock('@/common', () => ({ ipcBridge: { oneBilling: { syncConversationQuestions: { invoke: upload } } } }));

import { BackendHttpError } from '@/common/adapter/httpBridge';
import {
  ENTERPRISE_OFFLINE_GRACE_MS,
  ENTERPRISE_QUESTION_QUEUE_KEY,
  recordEnterpriseReachability,
  resumeEnterpriseConnection,
  setEnterpriseModeEnabled,
  setEnterpriseServerUrl,
  setEnterpriseSession,
} from '@/common/adapter/enterpriseMode';
import {
  QUESTION_MAX_CHARS,
  QUESTION_QUEUE_LIMIT,
  flushUserQuestions,
  recordUserQuestion,
} from '@/renderer/utils/enterprise/questionSync';
import { SECURE_ATTACHMENT_MARKER } from '@/renderer/utils/enterprise/secureExport/packageText';

const SERVER = 'https://company.example';
const refused = (status: number) => new BackendHttpError({ method: 'POST', path: '/x', status, body: {} });
const offline = () => new TypeError('Failed to fetch');

function connect(userId = 'u'): void {
  setEnterpriseServerUrl(SERVER);
  setEnterpriseModeEnabled(true);
  setEnterpriseSession({ token: 't', userId, username: userId });
}

const queued = (): Array<{ content: string }> =>
  JSON.parse(localStorage.getItem(ENTERPRISE_QUESTION_QUEUE_KEY) ?? '[]') as Array<{ content: string }>;
const uploaded = (): string[] =>
  upload.mock.calls.flatMap(([body]) =>
    (body as { questions: Array<{ content: string }> }).questions.map((q) => q.content)
  );

/** Record a question and wait for the attempt it starts. */
async function ask(content: string, conversationId = 'conv'): Promise<void> {
  recordUserQuestion(conversationId, content);
  await flushUserQuestions();
}

beforeEach(() => {
  localStorage.clear();
  upload.mockReset().mockResolvedValue(undefined);
  vi.useFakeTimers();
});
afterEach(async () => {
  // Let a pending retry run out so it cannot leak into the next test.
  upload.mockResolvedValue(undefined);
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

describe('what leaves the machine', () => {
  it('uploads the typed text with its conversation, and nothing else about it', async () => {
    connect();
    await ask('怎么申请测试环境？', 'conv-1');

    expect(upload).toHaveBeenCalledTimes(1);
    const [{ questions }] = upload.mock.calls[0] as [{ questions: Array<Record<string, unknown>> }];
    expect(Object.keys(questions[0]).toSorted()).toEqual(['askedAt', 'content', 'conversationId', 'messageId']);
    expect(questions[0]).toMatchObject({ conversationId: 'conv-1', content: '怎么申请测试环境？' });
    expect(queued()).toEqual([]);
  });

  it('records nothing in personal mode, and a later connection uploads nothing from it', async () => {
    await ask('单机版的提问');
    connect();
    await flushUserQuestions();

    expect(queued()).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });

  it('records nothing while connected but not signed in', async () => {
    setEnterpriseServerUrl(SERVER);
    setEnterpriseModeEnabled(true);
    await ask('还没登录');
    expect(upload).not.toHaveBeenCalled();
    expect(queued()).toEqual([]);
  });

  it('leaves the text of an opened attachment behind', async () => {
    connect();
    await ask(`帮我总结一下\n\n${SECURE_ATTACHMENT_MARKER} 加密文件\n\n### 记录.md\n\n机密内容`);
    await ask(`${SECURE_ATTACHMENT_MARKER} 只有附件`);
    expect(uploaded()).toEqual(['帮我总结一下']);
  });

  it.each(['/compact', '/compact 保留结论', '/clear', '  /help  ', '   '])(
    'skips the control input %j',
    async (text) => {
      connect();
      await ask(text);
      expect(upload).not.toHaveBeenCalled();
    }
  );

  it('keeps a question that merely starts with a command, and cuts an oversized one', async () => {
    connect();
    await ask('/review 帮我看看这段代码');
    await ask('长'.repeat(QUESTION_MAX_CHARS + 5));
    expect(uploaded()[0]).toBe('/review 帮我看看这段代码');
    expect(uploaded()[1]).toHaveLength(QUESTION_MAX_CHARS);
  });
});

describe('when the server cannot take them', () => {
  it('keeps questions through an outage and retries on its own', async () => {
    connect();
    upload.mockRejectedValue(offline());
    await ask('离线时的提问');
    expect(queued()).toHaveLength(1);

    upload.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queued()).toEqual([]);
    expect(uploaded().at(-1)).toBe('离线时的提问');
  });

  it('keeps them across the automatic fallback and sends them after the reconnect', async () => {
    connect();
    upload.mockRejectedValue(offline());
    await ask('断线前的提问');
    recordEnterpriseReachability(false, 1000);
    expect(recordEnterpriseReachability(false, 1000 + ENTERPRISE_OFFLINE_GRACE_MS)).toBe(true);
    await ask('退回单机版后的提问');
    expect(queued().map((q) => q.content)).toEqual(['断线前的提问']);

    upload.mockReset().mockResolvedValue(undefined);
    expect(resumeEnterpriseConnection(SERVER)).toBe(true);
    await flushUserQuestions();
    expect(uploaded()).toEqual(['断线前的提问']);
  });

  it.each([
    ['disconnecting', () => setEnterpriseModeEnabled(false)],
    ['signing out', () => setEnterpriseSession(null)],
    ['pointing at another server', () => setEnterpriseServerUrl('https://other.example')],
  ])('drops what is waiting on %s', async (_label, leave) => {
    connect();
    upload.mockRejectedValue(offline());
    await ask('还没传出去');
    leave();
    expect(queued()).toEqual([]);
  });

  it('never sends one account’s questions under another', async () => {
    connect('first');
    upload.mockRejectedValue(offline());
    await ask('第一个账号的提问');
    upload.mockReset().mockResolvedValue(undefined);
    setEnterpriseSession({ token: 't2', userId: 'second', username: 'second' });
    await flushUserQuestions();
    expect(upload).not.toHaveBeenCalled();
    expect(queued()).toEqual([]);
  });

  it.each([404, 403])('gives up on a %i instead of holding it for later', async (status) => {
    connect();
    upload.mockRejectedValue(refused(status));
    await ask('旧服务器不认识这个接口');
    expect(queued()).toEqual([]);
  });

  it.each([401, 500])('holds a %i for later', async (status) => {
    connect();
    upload.mockRejectedValue(refused(status));
    await ask('稍后再试');
    expect(queued()).toHaveLength(1);
  });

  it('bounds the backlog, dropping the oldest', async () => {
    connect();
    upload.mockRejectedValue(offline());
    for (let i = 0; i < QUESTION_QUEUE_LIMIT + 3; i++) recordUserQuestion('conv', `q${i}`);
    await flushUserQuestions();
    expect(queued()).toHaveLength(QUESTION_QUEUE_LIMIT);
    expect(queued()[0].content).toBe('q3');
  });
});

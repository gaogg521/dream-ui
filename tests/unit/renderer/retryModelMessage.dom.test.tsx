// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import type { TMessage } from '@/common/chat/chatLib';
import RetryModelMessage, {
  failedRequest,
  RetryContext,
} from '@/renderer/pages/conversation/Messages/components/RetryModelMessage';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-CN' }, t: (key: string) => key }) }));
const input = '检查附件\n[[DREAM_FILES]]\nD:/test.txt';
const question = {
  id: 'q',
  type: 'text',
  position: 'right',
  conversation_id: 'c',
  content: { content: input },
} as TMessage;
const error = {
  id: 'err',
  type: 'tips',
  conversation_id: 'c',
  content: {
    type: 'error',
    content: '404',
    error: { message: '404', code: 'USER_LLM_PROVIDER_ENDPOINT_NOT_FOUND', ownership: 'user_llm_provider' },
  },
} as TMessage;
describe('Model error retry', () => {
  it('keeps resolved attachments and only targets the latest failed request', () => {
    expect(failedRequest([question, error], 'c')).toEqual({ input, errorId: 'err' });
    expect(failedRequest([question, error, question], 'c')).toBeNull();
    expect(failedRequest([question, error], 'another')).toBeNull();
    expect(failedRequest([error], 'c')).toBeNull();
  });
  it('does not re-execute tools, partial replies or hidden prompts', () => {
    expect(failedRequest([{ ...question, hidden: true }, error], 'c')).toBeNull();
    expect(failedRequest([question, { ...question, position: 'left' }, error], 'c')).toBeNull();
    expect(failedRequest([question, { type: 'tool_call', conversation_id: 'c' } as TMessage, error], 'c')).toBeNull();
  });
  it('ignores repeated clicks and remains usable if dispatch failed', async () => {
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const element = render(
      <RetryContext.Provider value={{ input, errorId: 'err', send: { current: send } }}>
        <RetryModelMessage id='err' />
        <RetryModelMessage id='stale' />
      </RetryContext.Provider>
    );
    const btn = element.getByText('点击重试');
    await act(async () => {
      fireEvent.click(btn);
      fireEvent.click(btn);
    });
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith(input);
    element.unmount();
  });
});

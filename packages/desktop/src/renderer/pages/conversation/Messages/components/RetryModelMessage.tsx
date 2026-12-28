import type { TMessage } from '@/common/chat/chatLib';
import React, { createContext, useContext, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Refresh } from '@icon-park/react';

export type RetrySender = React.MutableRefObject<((input: string) => Promise<boolean>) | null>;
export const RetryContext = createContext<{ errorId: string; input: string; send: RetrySender } | null>(null);

// Only the last failed turn is safe to retry with the current conversation
// context. Do not replay tool effects, partial answers, scheduled work or peers.
export function failedRequest(messages: TMessage[], conversationId: string) {
  let errorId: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.conversation_id !== conversationId) continue;
    if (m.type === 'tips') {
      if (m.content.type !== 'error') continue;
      const error = m.content.error;
      if (
        errorId ||
        m.hidden ||
        !(error?.ownership === 'user_llm_provider' || error?.code?.startsWith('USER_LLM_PROVIDER_'))
      )
        return null;
      errorId = m.id;
    } else if (m.type === 'text') {
      if (m.position !== 'right') {
        if (m.content.content?.trim()) return null;
        continue;
      }
      if (!errorId || m.hidden || m.content.cronMeta || m.content.teammateMessage || !m.content.content?.trim())
        return null;
      // Use the persisted input verbatim, including the backend-resolved file
      // marker. Never convert untrusted message text into new local file grants.
      return { errorId, input: m.content.content };
    } else if (m.type === 'tool_call' || m.type === 'tool_group' || m.type === 'acp_tool_call') return null;
  }
  return null;
}

export default function RetryModelMessage({ id }: { id: string }) {
  const retry = useContext(RetryContext);
  const { t, i18n } = useTranslation();
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  if (!retry || retry.errorId !== id) return null;
  const click = async () => {
    if (locked.current || !retry.send.current) return;
    locked.current = true;
    setPending(true);
    let accepted = false;
    try {
      accepted = await retry.send.current(retry.input);
    } finally {
      if (!accepted) {
        locked.current = false;
        setPending(false);
      }
    }
  };
  return (
    <button
      type='button'
      disabled={pending}
      onClick={() => void click()}
      className='inline-flex items-center gap-4px select-none b-none px-8px py-4px rd-16px bg-transparent hover:bg-fill-2 text-primary text-13px leading-18px cursor-pointer disabled:opacity-50'
    >
      <Refresh theme='outline' size='14' fill='currentColor' className={pending ? 'animate-spin' : ''} />
      {i18n.language?.startsWith('zh') ? (i18n.language === 'zh-TW' ? '點擊重試' : '点击重试') : t('common.retry')}
    </button>
  );
}

import MarkdownView from '@/renderer/components/Markdown';
import { Button, Input, Message } from '@arco-design/web-react';
import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ipcBridge } from '@/common';
import { isNativeDialogAvailable } from '@/common/adapter/ipcBridge';
import { SectionCard } from './editorSectionPrimitives';

type RulesSectionProps = {
  isReadOnly: boolean;
  promptViewMode: 'edit' | 'preview';
  setPromptViewMode: (value: 'edit' | 'preview') => void;
  rulesExpanded: boolean;
  setRulesExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  rulesContainerHeight: string;
  editContext: string;
  setEditContext: (value: string) => void;
  readOnlyLabel: string;
};

const RulesSection: React.FC<RulesSectionProps> = ({
  isReadOnly,
  promptViewMode,
  setPromptViewMode,
  rulesExpanded,
  setRulesExpanded,
  rulesContainerHeight,
  editContext,
  setEditContext,
  readOnlyLabel,
}) => {
  const { t } = useTranslation();
  const isRuleEditable = !isReadOnly;
  const [importing, setImporting] = useState(false);
  // Empty rules are the failure this notice exists for: a member whose
  // assistant had `rules_content: ''` was sure the session was constrained to
  // one platform, because he had said so in the conversation. Said in a
  // conversation is not stored anywhere — and until now nothing on this page
  // said so either, it just looked like a field he had filled in.
  const rulesAreEmpty = isRuleEditable && editContext.trim().length === 0;

  const importFromFile = useCallback(async () => {
    setImporting(true);
    try {
      const filePaths = await ipcBridge.dialog.showOpen.invoke({
        properties: ['openFile'],
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (!filePaths || filePaths.length === 0) return;
      const files = await ipcBridge.application.readTextFiles.invoke({ filePaths });
      const file = files?.[0];
      // The result is a union: a file that could not be read carries `error`
      // instead of `content`, and reporting "empty" for an unreadable file
      // would send the member looking for the wrong problem.
      const content = file && 'content' in file ? file.content.trim() : '';
      if (!content) {
        Message.error(t('settings.assistantRulesImportEmpty'));
        return;
      }
      setEditContext(content);
      Message.success(t('settings.assistantRulesImported'));
    } catch {
      Message.error(t('settings.assistantRulesImportFailed'));
    } finally {
      setImporting(false);
    }
  }, [setEditContext, t]);

  return (
    <SectionCard
      title={t('settings.assistantRules', { defaultValue: 'Rules' })}
      legend={{
        label: t('settings.assistantOnlyNewConversation', { defaultValue: 'New conversations only' }),
        tone: 'next',
      }}
      readOnlyLabel={readOnlyLabel}
      extra={
        <div className='flex items-center gap-6px'>
          {isReadOnly ? (
            <span className='rounded-8px bg-fill-1 px-8px py-3px text-10px font-500 text-t-tertiary'>
              {readOnlyLabel}
            </span>
          ) : null}
          {isRuleEditable ? (
            <div className='flex items-center rounded-10px bg-fill-1 p-2px'>
              <Button
                type='text'
                size='mini'
                className={`${promptViewMode === 'edit' ? '!rounded-8px !bg-base !text-primary-6' : '!rounded-8px !text-t-secondary'}`}
                onClick={() => setPromptViewMode('edit')}
              >
                {t('settings.promptEdit', { defaultValue: 'Edit' })}
              </Button>
              <Button
                type='text'
                size='mini'
                className={`${promptViewMode === 'preview' ? '!rounded-8px !bg-base !text-primary-6' : '!rounded-8px !text-t-secondary'}`}
                onClick={() => setPromptViewMode('preview')}
              >
                {t('settings.promptPreview', { defaultValue: 'Preview' })}
              </Button>
            </div>
          ) : null}
          <Button
            type='text'
            size='mini'
            data-testid='btn-expand-rules'
            onClick={() => setRulesExpanded((previous) => !previous)}
          >
            {rulesExpanded
              ? t('common.collapse', { defaultValue: 'Collapse' })
              : t('common.expand', { defaultValue: 'Expand' })}
          </Button>
        </div>
      }
      testId='assistant-card-rules'
    >
      {rulesAreEmpty && (
        <div
          className='mb-8px rounded-8px bg-fill-2 px-12px py-8px text-12px lh-18px text-t-secondary flex items-start gap-8px flex-wrap'
          data-testid='assistant-rules-empty-notice'
        >
          <span className='flex-1 min-w-200px'>{t('settings.assistantRulesEmptyNotice')}</span>
          {isNativeDialogAvailable() && (
            <Button size='mini' type='secondary' loading={importing} onClick={() => void importFromFile()}>
              {t('settings.assistantRulesImport')}
            </Button>
          )}
        </div>
      )}
      <div className='overflow-hidden rounded-12px border border-2 bg-fill-1' style={{ height: rulesContainerHeight }}>
        {promptViewMode === 'edit' && isRuleEditable ? (
          <div className='h-full'>
            <Input.TextArea
              value={editContext}
              onChange={(value) => setEditContext(value)}
              placeholder={t('settings.assistantRulesPlaceholder', {
                defaultValue: 'Enter rules in Markdown format...',
              })}
              autoSize={false}
              className='!h-full !rounded-none !border-none !bg-transparent'
            />
          </div>
        ) : (
          <div className='h-full overflow-auto px-14px py-12px text-13px leading-22px text-t-secondary'>
            {editContext ? (
              <MarkdownView hiddenCodeCopyButton>{editContext}</MarkdownView>
            ) : (
              <div className='py-24px text-center text-t-tertiary'>
                {t('settings.promptPreviewEmpty', { defaultValue: 'No content to preview' })}
              </div>
            )}
          </div>
        )}
      </div>
    </SectionCard>
  );
};

export default RulesSection;

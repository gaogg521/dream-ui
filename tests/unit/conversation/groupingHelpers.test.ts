/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import type { TChatConversation } from '@/common/config/storage';
import { buildGroupedHistory } from '@/renderer/pages/conversation/GroupedHistory/utils/groupingHelpers';

const t = (key: string): string => key;

const conversation = (id: string, extra: TChatConversation['extra'], modified_at: number): TChatConversation =>
  ({
    id,
    name: id,
    type: 'acp',
    created_at: modified_at,
    modified_at,
    extra,
  }) as TChatConversation;

describe('buildGroupedHistory', () => {
  it('uses the remote project directory when Core only stored the working directory', () => {
    const project = conversation('remote-legacy', { backend: 'dreamcore', workspace: '/root/backup/' }, 100);
    const unrelated = conversation('unrelated', { backend: 'dreamcore', workspace: '/root/backup-other' }, 90);
    const moved = conversation(
      'moved',
      { backend: 'dreamcore', workspace: '/root/backup', sidebar_project_workspace: '/root/another' },
      80
    );

    expect(buildGroupedHistory([project, unrelated, moved], t, '/root/backup').timelineSections[0]?.items).toEqual([
      expect.objectContaining({
        type: 'workspace',
        workspaceGroup: expect.objectContaining({ workspace: '/root/backup', conversations: [project] }),
      }),
      expect.objectContaining({ type: 'conversation', conversation: unrelated }),
      expect.objectContaining({
        type: 'workspace',
        workspaceGroup: expect.objectContaining({ workspace: '/root/another', conversations: [moved] }),
      }),
    ]);
    expect(buildGroupedHistory([project], t).timelineSections[0]?.items[0]).toMatchObject({
      type: 'conversation',
    });
  });

  it('uses the saved sidebar folder without changing the conversation workspace', () => {
    const moved = conversation(
      'moved',
      { backend: 'dreamcore', workspace: '/scratch/session', sidebar_project_workspace: '/repo/one' },
      100
    );
    expect(buildGroupedHistory([moved], t).timelineSections[0]?.items).toEqual([
      expect.objectContaining({
        type: 'workspace',
        workspaceGroup: expect.objectContaining({ workspace: '/repo/one', conversations: [moved] }),
      }),
    ]);
    expect(moved.extra.workspace).toBe('/scratch/session');
  });

  it('keeps scheduled-task conversations in the regular conversation timeline', () => {
    const result = buildGroupedHistory(
      [conversation('cron-conversation', { backend: 'dreamcore', cron_job_id: 'job-1' }, 100)],
      t
    );

    expect(result.timelineSections[0]?.items).toEqual([
      expect.objectContaining({
        type: 'conversation',
        conversation: expect.objectContaining({ id: 'cron-conversation' }),
      }),
    ]);
  });

  it('keeps scheduled-task conversations with workspaces in the project section', () => {
    const result = buildGroupedHistory(
      [
        conversation(
          'cron-project-conversation',
          {
            backend: 'dreamcore',
            cron_job_id: 'job-1',
            workspace: '/repo/one',
            custom_workspace: true,
          },
          100
        ),
      ],
      t
    );

    expect(result.timelineSections[0]?.items).toEqual([
      expect.objectContaining({
        type: 'workspace',
        workspaceGroup: expect.objectContaining({
          workspace: '/repo/one',
          conversations: [expect.objectContaining({ id: 'cron-project-conversation' })],
        }),
      }),
    ]);
  });

  it('continues to hide team-owned conversations from the regular history', () => {
    const result = buildGroupedHistory(
      [conversation('team-conversation', { backend: 'dreamcore', team_id: 'team-1' }, 100)],
      t
    );

    expect(result.timelineSections).toEqual([]);
  });
});

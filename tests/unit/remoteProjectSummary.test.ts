import { describe, expect, it } from 'vitest';
import {
  summarizeRemoteProjects,
  isRemoteProjectSummary,
} from '../../packages/desktop/src/renderer/components/workspace/remoteProjectSummary';

describe('WebUI remote project catalog', () => {
  const profiles = [
    {
      id: 'local-handle',
      target: 'user@host',
      directory: '/private/project',
      identityFile: '/private/key',
      device: { deviceId: 'device-id' },
      conversations: [{ id: 'remote-id', title: 'Example', updatedAt: 1 }],
    },
  ];

  it('shares only display fields and respects the hidden device preference', () => {
    expect(summarizeRemoteProjects(profiles, false)).toEqual([
      {
        id: 'local-handle',
        sessions: ['remote-id'],
        name: 'project',
        device: 'host',
        protocol: 'SSH',
        titles: ['Example'],
      },
    ]);
    expect(summarizeRemoteProjects(profiles, true)[0].device).toBe('');
    expect(summarizeRemoteProjects([], false)).toEqual([]);
  });

  it('rejects malformed data and permits devices without saved conversations', () => {
    const [project] = summarizeRemoteProjects([{ id: 'id', kind: 'wsl', target: 'Ubuntu', directory: '/' }], false);
    expect(isRemoteProjectSummary(project)).toBe(true);
    expect(project.name).toBe('/');
    expect(isRemoteProjectSummary({ ...project, titles: [{}] })).toBe(false);
    expect(isRemoteProjectSummary(null)).toBe(false);
  });
});

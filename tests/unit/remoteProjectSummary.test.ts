import { remoteCoreUpdate } from '../../packages/desktop/src/renderer/components/workspace/remoteCoreUpdate';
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

describe('remote Core reminders', () => {
  it('compares numeric releases and ignores the glibc build suffix', () => {
    expect(remoteCoreUpdate('v0.1.9-glibc-2.28', 'v0.1.100')).toEqual({ current: 'v0.1.9', target: 'v0.1.100' });
    for (const slot of ['v0.1.100-glibc-2.28', 'v0.2.0', 'v1.0.0', undefined, 'bad'])
      expect(remoteCoreUpdate(slot, 'v0.1.100')).toBeUndefined();
  });
  it('publishes only the update flag to WebUI', () => {
    const [project] = summarizeRemoteProjects(
      [{ id: 'id', directory: '/private/work', target: 'server', device: { coreVersion: 'v0.0.1', user: 'root' } }],
      true
    );
    expect(project.coreUpdate).toBe(true);
    expect(JSON.stringify(project)).not.toMatch(/v0.0.1|root|server|private/);
    expect(isRemoteProjectSummary({ ...project, coreUpdate: 'true' })).toBe(false);
  });
});

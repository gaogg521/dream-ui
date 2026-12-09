import { contextBridge, ipcRenderer } from 'electron';
import type {
  REMOTE_WORKSPACE_IDENTITY,
  REMOTE_WORKSPACE_OPEN_CONVERSATION,
  RemoteWorkspaceIdentity,
} from '../common/types/remoteWorkspace';

// Keep sandbox preloads self-contained. A shared runtime import would emit a require() chunk.
const channel: typeof REMOTE_WORKSPACE_IDENTITY = 'remote-workspace:identity';
const identity = ipcRenderer.sendSync(channel) as RemoteWorkspaceIdentity | null;
if (identity) contextBridge.exposeInMainWorld('remoteWorkspaceIdentity', identity);

const openConversation: typeof REMOTE_WORKSPACE_OPEN_CONVERSATION = 'remote-workspace:open-conversation';
ipcRenderer.on(openConversation, (_event, id: string) => {
  window.location.hash = '/conversation/' + encodeURIComponent(id);
});

export const webProject =
  typeof window === 'undefined' || window.remoteWorkspace
    ? ''
    : (window.location?.search?.match(/^\?project=([a-f0-9-]{36})$/)?.[1] ?? '');
if (webProject) {
  const stored = sessionStorage.getItem('remote:' + webProject);
  if (stored) window.remoteWorkspaceIdentity = JSON.parse(stored);
}
export const projectSocketQuery = webProject ? '?project=' + webProject : '';

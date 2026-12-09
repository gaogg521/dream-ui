// Restrict engine addresses to endpoints understood by Docker's native CLI.
export function normalizeDockerEndpoint(input: string): string | undefined {
  const address = input.trim();
  if (!address || address.length > 512 || /[\s\\?#]/.test(address)) return undefined;
  const candidate = address.includes('://') ? address : 'tcp://' + address;
  try {
    const endpoint = new URL(candidate);
    const protocol = endpoint.protocol.toLowerCase();
    const host = endpoint.hostname;
    if (
      !/^(?:[a-z\d][a-z\d_.-]*|\[[a-f\d:]+\])$/i.test(host) ||
      endpoint.password ||
      (endpoint.pathname && endpoint.pathname !== '/')
    ) {
      return undefined;
    }
    if (endpoint.port === '0') return undefined;
    if (protocol === 'tcp:' && (!endpoint.port || endpoint.username)) return undefined;
    if (protocol === 'ssh:' && endpoint.username && !/^(?:[a-z\d_.-]+%5c)?[a-z\d_.-]+$/i.test(endpoint.username)) {
      return undefined;
    }
    if (protocol !== 'ssh:' && protocol !== 'tcp:') return undefined;
    return (
      protocol +
      '//' +
      (endpoint.username ? endpoint.username + '@' : '') +
      host +
      (endpoint.port ? ':' + endpoint.port : '')
    );
  } catch {
    return undefined;
  }
}

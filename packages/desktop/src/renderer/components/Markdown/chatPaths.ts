import { resolveLocalFileLinkReference, type LocalFileLinkReference } from './markdownUtils';

// Bare filenames need a recognizable extension. A path with a drive or
// directory is less ambiguous and may also point to a folder.
const outputName =
  /\.(?:docx?|xlsx?|pptx?|pdf|csv|tsv|rtf|txt|md|json|ya?ml|html?|zip|7z|tar|gz|png|jpe?g|webp|gif|svg|mp[34]|mov|webm|wav|m4a|avi|py|tsx?|jsx?|rs|go|css|sql|log)$/i;
const absolute = /^(?:[a-z]:[\\/]|\/(?!\/)|file:\/\/\/)/i;
export function chatReference(value: string, workspace?: string): LocalFileLinkReference | null {
  if (!value || /[\r\n]/.test(value)) return null;
  if (absolute.test(value))
    return (
      resolveLocalFileLinkReference(value) ??
      (/^\/[^/]/.test(value) && !/[?#]/.test(value) ? { filePath: value, rawReference: value } : null)
    );
  if (!workspace || /[:?*<>"|#]/.test(value) || /^[\\/]/.test(value) || value.split(/[\\/]/).includes('..'))
    return null;
  if (!outputName.test(value) && !/^\.[\\/]/.test(value)) return null;
  return resolveLocalFileLinkReference(workspace.replace(/[\\/]+$/, '') + '/' + value.replace(/^\.[\\/]/, ''));
}

type Part = { text: string; reference?: LocalFileLinkReference };
export function chatPathParts(text: string, workspace?: string): Part[] {
  const parts: Part[] = [];
  // Consume web addresses intact so their path components never become file links.
  const pattern =
    /(?:https?|ftp):\/\/[^\s<>"，。]+|["“'‘]([^"”'’\r\n]+)["”'’]|(?<![\w@./\\-])(?:(?:[a-z]:[\\/](?![\\/])|file:\/\/\/|\/(?:Users|home|root|tmp|private|var|mnt|Volumes|opt|etc|usr|srv|workspace|data|app)\/|\.[\\/])[^\s<>"'`“”‘’，。；！？、（）【】()[\],;]+|(?<![\p{L}\p{N}])[\p{L}\p{N}_.-]+(?:[\\/][\p{L}\p{N}_.-]+)*\.[a-z0-9]{1,8}(?![\w./\\@]))/giu;
  let offset = 0;
  for (const m of text.matchAll(pattern)) {
    if (/^(https?|ftp):/i.test(m[0])) continue;
    if (m.index < offset) continue;
    let value = m[1] ?? m[0].replace(/[.:!?]+$/, '');
    if (!m[1] && absolute.test(value) && !outputName.test(value)) {
      // Only consume spaces when a file extension or directory separator confirms the end.
      const end = m.index + value.length;
      const tail = text
        .slice(end, end + 512)
        .match(
          /^(?:[ \t]+(?![\\/])[^\s:<>“”‘’"'，。；！？、（）【】()[\],;]+?)+?(?:[\\/]|\.[a-z0-9]{1,8})(?=$|[\s，。；！？、,;])/iu
        )?.[0];
      if (tail && (outputName.test(tail) || /[\\/]$/.test(tail))) value += tail;
    }
    const ref = chatReference(value, workspace);
    if (!ref) continue;
    const start = m.index + (m[1] ? 1 : 0);
    if (start > offset) parts.push({ text: text.slice(offset, start) });
    parts.push({ text: value, reference: ref });
    offset = start + value.length;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts;
}

type Node = { type: string; value?: string; children?: Node[]; url?: string };
// Transform prose only. Leave links, inline/fenced code, math and images to their own renderers.
export const chatPathPlugin = (workspace?: string) => () => (root: Node) => {
  function visit(node: Node) {
    if (
      !node.children ||
      ['link', 'linkReference', 'image', 'imageReference', 'code', 'inlineCode', 'html', 'math', 'inlineMath'].includes(
        node.type
      )
    )
      return;
    node.children = node.children.flatMap((child): Node[] => {
      if (child.type !== 'text' || !child.value) {
        visit(child);
        return [child];
      }
      return chatPathParts(child.value, workspace).map(({ text, reference }) =>
        reference
          ? {
              type: 'link',
              url: reference.rawReference,
              children: [{ type: 'text', value: text }],
              data: { hProperties: { 'data-chat-path': 'true' } },
            }
          : { type: 'text', value: text }
      );
    });
  }
  visit(root);
};

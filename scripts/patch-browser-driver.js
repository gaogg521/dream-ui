// Apply only to the private, version-pinned runtime copy, never node_modules.
// Fail the build if upstream changes a hook instead of shipping unchecked clicks.
const fs = require('node:fs');
const path = require('node:path');

function patchBrowserDriver(root) {
  const src = path.join(root, 'build', 'src');
  function patch(file, additions, changes, range) {
    const target = path.join(src, file);
    let source = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
    const start = range ? source.indexOf(range[0]) : 0;
    const end = range ? source.indexOf(range[1], start) : source.length;
    if (start < 0 || end <= start) throw new Error('Browser driver changed: review ' + file);
    let block = source.slice(start, end);
    for (const [original, replacement] of changes) {
      if (block.split(original).length !== 2) throw new Error('Browser driver changed: review ' + file);
      block = block.replace(original, replacement);
    }
    fs.writeFileSync(target, additions + '\n' + source.slice(0, start) + block + source.slice(end));
  }
  fs.copyFileSync(path.join(__dirname, 'browser-click.mjs'), path.join(src, 'browser-click.mjs'));
  patch(
    'tools/input.js',
    "import { checkedClick } from '../browser-click.mjs';",
    [
      [
        'Clicks on the provided element',
        'Clicks the specified uid after hit testing. Prefer visible duplicates. If obstructed, dismiss the overlay and take a fresh snapshot before retrying.',
      ],
      [
        'dblClick: dblClickSchema,',
        'dblClick: dblClickSchema, timeout: zod.number().int().min(100).max(10000).optional().describe("Maximum milliseconds to wait for click readiness, default 1200."),',
      ],
      [
        'await handle.asLocator().click({\n                    count: request.params.dblClick ? 2 : 1,\n                });',
        'await checkedClick(context.getSelectedPage(), handle, request.params);',
      ],
      ['handleActionError(error, uid);', 'throw new Error("Click failed for uid " + uid + ": " + error.message);'],
    ],
    ['export const click =', 'export const clickAt =']
  );
  patch('McpContext.js', "import { annotateDuplicates } from './browser-click.mjs';", [
    [
      'const rootNodeWithId = assignIds(rootNode);',
      'const rootNodeWithId = assignIds(rootNode);\n        await annotateDuplicates(idToNode);',
    ],
  ]);
}
module.exports = { patchBrowserDriver };

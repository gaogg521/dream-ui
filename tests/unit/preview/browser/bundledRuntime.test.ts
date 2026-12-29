import { it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { patchBrowserDriver } from '../../../../scripts/patch-browser-driver';
import { mkdtemp, cp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

it('cold-starts the shipped browser driver without npm, npx, PATH or a project node_modules directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'one-work-browser-offline-qa & space-'));
  const client = new Client({ name: 'one-work-offline-qa', version: '1.0.0' }, { capabilities: {} });
  try {
    await build({
      entryPoints: [resolve('packages/desktop/src/process/resources/builtinMcp/browserServer.ts')],
      outfile: join(directory, 'builtin-mcp-browser.js'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
    });
    await cp(resolve('node_modules/chrome-devtools-mcp'), join(directory, 'browser-runtime'), {
      recursive: true,
      dereference: true,
    });
    patchBrowserDriver(join(directory, 'browser-runtime'));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(directory, 'builtin-mcp-browser.js')],
      cwd: directory,
      env: {
        PATH: '',
        NODE_PATH: '',
        npm_config_offline: 'true',
        npm_config_registry: 'http://127.0.0.1:1',
        DREAM_CDP_ACTIVE_PORT: '65530',
        DREAM_CDP_BRIDGE_TOKEN: 'offline-probe',
        CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: 'true',
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
      stderr: 'pipe',
    });
    await client.connect(transport);
    const tools = await client.listTools();
    expect(tools.tools.some((tool) => tool.name === 'navigate_page')).toBe(true);
    expect(tools.tools.some((tool) => tool.name === 'take_snapshot')).toBe(true);
  } finally {
    await client.close();
    // mkdtemp owns this exact directory under the OS temp folder.
    expect(dirname(resolve(directory))).toBe(resolve(tmpdir()));
    expect(basename(directory).startsWith('one-work-browser-offline-qa & space-')).toBe(true);
    await rm(directory, { recursive: true, force: true });
  }
  // Spawns a real Node process and bundles with esbuild first; the whole suite runs this next to hundreds of
  // workers, where 15 s was not enough.
}, 60000);

const chrome = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((file) => file && existsSync(file));

it.runIf(chrome)(
  'hit-tests the packaged click tool against a real Chrome fixture',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'one-browser-click-'));
    const client = new Client({ name: 'one-browser-click', version: '1.0.0' }, { capabilities: {} });
    const src = join(directory, 'build', 'src');
    try {
      await cp(resolve('node_modules/chrome-devtools-mcp'), directory, { recursive: true, dereference: true });
      patchBrowserDriver(directory);
      const { puppeteer } = await import(pathToFileURL(join(src, 'third_party/index.js')).href);
      const browser = await puppeteer.launch({ headless: true, executablePath: chrome });
      try {
        const [page] = await browser.pages();
        await page.setContent(`<style>
      button{height:45px;width:78px;}
      #cover{position:absolute;top:8px;left:8px;background:red;height:45px;width:78px;z-index:999;}
      @keyframes pulse{to{transform:scale(1.09)}}
      </style>
      <button>Covered</button><div id="cover"></div><button disabled>Disabled</button>
      <button style="position:absolute;left:-9999px">Twin</button><button>Twin</button>
      <button style="animation:pulse .4s linear infinite alternate">Motion</button>
      <div style="width:0;height:0;overflow:hidden" role="button" aria-label="Zero"></div>
      <div onclick="this.dataset.clicked=1">ClickMe</div>
      <span style="position:absolute;left:-9999px">ClickMe</span>
      <div style="height:56px;overflow:auto;"><button style="margin-top:150px">Nested</button></div>
      <div style="height:56px;overflow:auto;"><button style="margin-top:48px">Partial</button></div>
      <span style="opacity:0">InvisibleText</span>
      <div style="position:relative;width:320px;height:155px">
        <iframe srcdoc="<button onclick='parent.targets.push(this.textContent)'>Inside</button>"></iframe>
        <div id="frameCover" style="position:absolute;inset:0"></div>
      </div>
      <button style="margin-top:1400px;">Below</button>
      <script>window.targets=[];document.addEventListener("click",e=>targets.push(e.target.id||e.target.textContent))</script>`);
        await client.connect(
          new StdioClientTransport({
            command: process.execPath,
            env: {
              ONE_LOG_DIR: join(directory, 'logs'),
              ONE_CONVERSATION_ID: 'qa-session',
              ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
            },
            args: [join(src, 'index.js'), '--wsEndpoint=' + browser.wsEndpoint(), '--no-usage-statistics'],
            stderr: 'pipe',
          })
        );
        const call = async (name: string, args: Record<string, unknown>) => {
          const result = await client.callTool({ name, arguments: args });
          return (result.content as Array<{ text: string }>).map((item) => item.text).join('\n');
        };
        const snapshot = await call('take_snapshot', {});
        const click = (label: string, state = '', dblClick = false) => {
          const row = snapshot.split('\n').find((line) => line.includes('"' + label + '"') && line.includes(state));
          const uid = row?.match(/uid=(\S+)/)?.[1];
          expect(uid, snapshot).toBeDefined();
          return call('click', { uid, timeout: 450, dblClick });
        };
        expect(await click('Covered')).toContain('obstructed');
        expect(await click('Disabled')).toContain('disabled');
        expect(await click('Zero')).toContain('zero-size');
        expect(await click('Twin', 'offscreen')).toContain('offscreen');
        expect(await click('Twin', 'visible')).toContain('Successfully');
        expect(await click('Motion')).toContain('Successfully');
        expect(await click('ClickMe', 'visible', true)).toContain('Successfully double');
        expect(await click('Inside')).toContain('frame-obstructed');
        await page.evaluate('document.getElementById("frameCover").remove()');
        expect(await click('Inside')).toContain('Successfully');
        expect(await click('InvisibleText')).toContain('hidden');
        expect(await click('Partial')).toContain('Successfully');
        expect(await click('Nested')).toContain('Successfully');
        expect(await click('Below')).toContain('Successfully');
        expect(await page.evaluate('window.targets')).toEqual([
          'Twin',
          'Motion',
          'ClickMe',
          'ClickMe',
          'Inside',
          'Partial',
          'Nested',
          'Below',
        ]);
        const logDir = join(directory, 'logs');
        const logFile = (await readdir(logDir, { recursive: true })).find(
          (file) => basename(file) === 'browser-qa-session.log'
        );
        expect(logFile).toBeDefined();
        const entries = await readFile(join(logDir, logFile!), 'utf8');
        expect(entries).toContain('obstructed');
        expect(entries).not.toContain('Covered');
      } finally {
        await client.close();
        await browser.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  60000
);

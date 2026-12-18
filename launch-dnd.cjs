const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const url = 'http://localhost:5000/';
async function ready() {
  let response;
  try {
    response = await fetch(url, {signal: AbortSignal.timeout(2000)});
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED' || error.cause?.errors?.every(item => item.code === 'ECONNREFUSED')) return false;
    throw error;
  }
  if (!response.ok || !(await response.text()).includes('DnD Session Manager')) {
    throw Error('Port 5000 is busy.');
  }
  const drive = await fetch(url + 'api/drive/status', {
    method: 'POST',
    headers: { Origin: new URL(url).origin, 'X-DnD': '1' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000)
  });
  if (drive.status === 404) {
    throw Object.assign(Error('Running server lacks Google Drive support.'), { exitCode: 42 });
  }
  if (!drive.ok || (await drive.json()).engine !== "sqlite-sync-3") {
    throw Object.assign(Error('Different DnD server is running.'), {exitCode:42});
  }
  return true;
}
async function main() {
  const chrome = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).map(root => path.join(root, 'Google/Chrome/Application/chrome.exe')).find(existsSync);
  if (!chrome) throw Error('Google Chrome was not found.');
  let server;
  try {
    if (!await ready()) {
      server = spawn(process.execPath, ['server/server.ts'], {
        cwd: __dirname, windowsHide: true, stdio: 'ignore', env: {...process.env, PORT: '5000', DND_TAB_LAUNCH: '1'}
      });
      for (let attempt = 0; attempt < 80 && !await ready(); attempt++) {
        if (server.exitCode !== null) throw Error('Server failed to start.');
        await delay(250);
      }
      if (!await ready()) throw Error('Server startup timed out.');
    }
    const browser = spawn(chrome, [url], {stdio: 'ignore', detached: true});
    await once(browser, 'spawn');
    browser.unref();
    if (server && server.exitCode === null) await once(server, 'exit');
  } catch (error) {
    if (server && server.exitCode === null) server.kill();
    throw error;
  }
}
main().catch(error => { require('node:fs').writeFileSync(path.join(require('node:os').tmpdir(), 'dnd-launch-error.log'), String(error.stack)); console.error(error.message); process.exitCode = error.exitCode || 1; });

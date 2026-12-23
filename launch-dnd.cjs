const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const url = 'http://localhost:5000/';
async function ready() {
  try {
    const response=await fetch(url+'api/dnd-ready',{signal:AbortSignal.timeout(3000)});
    if(response.ok && (await response.json().catch(()=>null))?.engine==="sqlite-sync-4") return true;
    throw Object.assign(Error('Different DnD server is running.'), {exitCode:42});
  } catch(error) {
    if(error.cause?.code==='ECONNREFUSED' || error.cause?.errors?.every(e=>e.code==='ECONNREFUSED')) return false;
    if(error.name==='TimeoutError' || error.cause?.code==='ECONNRESET') return null;
    throw error;
  }
}
async function main() {
  const chrome = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).map(root => path.join(root, 'Google/Chrome/Application/chrome.exe')).find(existsSync);
  if (!chrome) throw Error('Google Chrome was not found.');
  let server;
  try {
    const initial=await ready();
    if (initial===false) {
      server = spawn(process.execPath, ['server/server.ts'], {
        cwd: __dirname, windowsHide: true, stdio: 'ignore', env: {...process.env, PORT: '5000', DND_TAB_LAUNCH: '1'}
      });
    }
    if(!initial) {
      const end=Date.now()+90000;
      while(!await ready()) {
        if(server && server.exitCode!==null) throw Error('Server failed to start.');
        if(Date.now()>end) throw Error('Local HTTP server unavailable after 90 seconds.');
        await delay(250);
      }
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

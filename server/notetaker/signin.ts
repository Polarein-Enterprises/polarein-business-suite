/*
 * 7.3 MT-23: signs the notetaker's browser in to Google once. It shows the browser's own screen on a page of this
 * computer and passes clicks and keys on; what is typed goes to Google's page and is neither kept nor logged.
 * Run: node signin.ts <profile folder>; the address with its one-time key is printed. It ends by itself after the sign-in or 15 minutes.
 */
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Browser } from './browser.ts';

const PORT = Number(process.env.NOTETAKER_SIGNIN_PORT || 8190);
const key = randomBytes(18).toString('base64url');
const right = (k: string | null) => Boolean(k) && k!.length === key.length && timingSafeEqual(Buffer.from(k!), Buffer.from(key));

const HTML = `<!doctype html><meta name=viewport content="width=device-width"><title>Sign the notetaker in</title>
<style>body{margin:0;background:#f3f3f1;font:14px system-ui;display:grid;place-items:center;min-height:100vh}#s{display:block;width:800px;max-width:100vw;border:1px solid #ddd;border-radius:12px;outline:none;background:#fff}#s:focus{border-color:#888}p{margin:10px 0;text-align:center}</style>
<div><p id=m>Click into the page and sign in.</p><img id=s tabindex=0 draggable=false alt="Google sign-in"></div>
<script>
const k=new URLSearchParams(location.hash.slice(1)).get('key'),s=document.getElementById('s'),m=document.getElementById('m');
const send=(b)=>q=q.then(()=>fetch('/input',{method:'POST',headers:{'x-key':k},body:JSON.stringify(b)})).catch(()=>{});let q=Promise.resolve();
s.onmousedown=e=>{e.preventDefault();s.focus();const r=s.getBoundingClientRect();send({x:(e.clientX-r.left)*s.naturalWidth/r.width,y:(e.clientY-r.top)*s.naturalHeight/r.height})};
s.onkeydown=e=>{if(e.metaKey||e.ctrlKey)return;e.preventDefault();if(e.key.length===1)send({text:e.key});else send({key:e.key})};
document.onpaste=e=>send({text:e.clipboardData.getData('text')});
(async()=>{for(;;){try{const r=await fetch('/screen',{headers:{'x-key':k}});if(r.status===204){m.textContent='Signed in. You can close this page.';s.remove();return}if(!r.ok)throw 0;const u=URL.createObjectURL(await r.blob()),o=s.src;s.src=u;if(o)URL.revokeObjectURL(o)}catch{m.textContent='This page has ended.';return}await new Promise(r=>setTimeout(r,350))}})();
</script>`;
const KEYS: Record<string, number> = { Enter: 13, Backspace: 8, Tab: 9, Delete: 46, ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, Escape: 27 };

const browser = new Browser({ profile: process.argv[2], flags: process.env.NOTETAKER_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
const page = await browser.page();
await page.send('Page.navigate', { url: 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmeet.google.com%2F' });

/** Google's session cookie is there. */
const signedIn = async () => (await page.send<{ cookies: { name: string; domain: string }[] }>('Network.getCookies', { urls: ['https://accounts.google.com', 'https://meet.google.com'] })).cookies.some((c) => c.name === 'SID' && c.domain.endsWith('google.com'));
let done = false;
const end = async (code: number) => {
  // Cookies reach the disk within half a minute, or when the browser closes in good order.
  await browser.close();
  process.exit(code);
};
const MINUTES = Number(process.env.NOTETAKER_SIGNIN_MINUTES || 15);
setTimeout(() => (console.log(`Nobody signed in within ${MINUTES} minutes.`), void end(1)), MINUTES * 60_000);

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') return void res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' }).end(HTML);
    if (!right(req.headers['x-key'] as string)) return void res.writeHead(403).end();
    if (req.url === '/screen') {
      if (!done && (await signedIn())) {
        done = true;
        console.log('Signed in.');
        setTimeout(() => void end(0), 4000);
      }
      if (done) return void res.writeHead(204).end();
      return void res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(await page.screenshot());
    }
    if (req.url === '/input' && req.method === 'POST') {
      let body = '';
      for await (const c of req) if ((body += c).length > 5000) return void res.writeHead(413).end();
      const i = JSON.parse(body) as { x?: number; y?: number; text?: string; key?: string };
      if (typeof i.x === 'number' && typeof i.y === 'number') await page.click(i.x, i.y);
      else if (i.key === 'Enter') await page.enter();
      else if (i.key && KEYS[i.key]) for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: i.key, code: i.key, windowsVirtualKeyCode: KEYS[i.key] });
      else if (typeof i.text === 'string') await page.type(i.text);
      return void res.writeHead(200).end();
    }
    res.writeHead(404).end();
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.listen(PORT, () => console.log(`http://localhost:${PORT}/#key=${key}`));

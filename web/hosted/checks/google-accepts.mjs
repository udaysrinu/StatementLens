// Click "connect Gmail" on the live site in a fresh, signed-out headless Chrome and report what Google's
// own page says. Google checks the client id and the return address BEFORE asking anyone to sign in, so a
// sign-in page means both are accepted and an "Error 400" page means they are not. Nobody signs in here.
import { chrome } from './cdp.mjs';
const site = (process.env.SL_SITE || 'https://statementlens-app.vercel.app').replace(/\/$/, '');
const b = await chrome();
try {
  const page = await b.tab(site);
  await page.phase('welcome');
  await page.click('[data-ob=gmail]');
  await page.waitFor(`location.hostname === 'accounts.google.com' && document.readyState === 'complete' && document.body.innerText.length > 40`, "Google's page", 60000);
  await new Promise((r) => setTimeout(r, 2500));
  const seen = await page.run(`JSON.stringify({ host: location.hostname, path: location.pathname, title: document.title,
    hasEmailField: !!document.querySelector('input[type=email]'), text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 400) })`);
  const sent = page.requests.find((u) => u.startsWith('https://accounts.google.com/o/oauth2/v2/auth'));
  const q = sent ? new URL(sent).searchParams : null;
  console.log(seen);
  console.log(JSON.stringify(q ? { client_id: q.get('client_id'), redirect_uri: q.get('redirect_uri'), scope: q.get('scope'), response_type: q.get('response_type') } : 'no request to Google seen'));
} catch (e) { console.log('FAILED:', e.message.slice(0, 600)); }
await b.close();

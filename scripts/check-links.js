// Run:  npm run check-links   – checks every scheme's official link is still reachable
const s = require('../schemes.json').schemes;
(async () => { for (const x of s) { try { const r = await fetch(x.link, { method:'GET', redirect:'follow', signal: AbortSignal.timeout(15000) }); console.log(r.ok ? 'OK  ' : 'FAIL', r.status, x.id, x.link); } catch (e) { console.log('FAIL', 'ERR', x.id, x.link, e.message); } } })();

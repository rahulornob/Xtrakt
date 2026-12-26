// Watches for media streams per tab, and owns the link to the local helper.
const HOST = 'com.xtrakt.helper';
const tabs = {};            // tabId -> [{url, kind, type, size, referer, time}]
let jobs = {};              // jobId -> state shown in the Downloads tab
let port = null, seq = 0, idle = null, saveTimer = null;
const waiting = new Map();  // request id -> resolve
const popups = new Set();

const ready = chrome.storage.session.get(['tabs', 'jobs']).then(s => {
  for (const [id, list] of Object.entries(s.tabs || {})) tabs[id] = [...list, ...(tabs[id] || [])];
  jobs = { ...(s.jobs || {}), ...jobs };
  // The worker can only have restarted if the helper link was gone, so nothing is still running.
  for (const j of Object.values(jobs)) if (active(j)) { j.state = 'failed'; j.error = 'Interrupted. Try again.'; }
});
const active = j => !['done', 'failed', 'cancelled'].includes(j.state);
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; chrome.storage.session.set({ tabs, jobs }).catch(() => {}); }, 400);
}

// ---------- stream detection ----------
const SKIP = /googlevideo\.com|[?&]bytestart=|\.(ts|m4s|vtt|key)(\?|$)/i;
function kindOf(url, type, from, status) {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (/mpegurl/.test(type) || path.endsWith('.m3u8')) return 'hls';
  if (/dash\+xml/.test(type) || path.endsWith('.mpd')) return 'dash';
  if (/mp2t/.test(type)) return null;
  if (/^audio\//.test(type) || (/\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac)$/.test(path) && !/^(text|image|video|application\/json)/.test(type))) {
    return from !== 'media' && status === 206 && !/\.(mp3|ogg|opus|wav|flac)$/.test(path) ? null : 'audio';    // partial script requests are stream pieces
  }
  if (/^video\//.test(type) || (/\.(mp4|webm|mov|m4v|mkv)$/.test(path) && !/^(text|image|application\/json)/.test(type))) return 'file';
  return null;
}
chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0) return;
  if (d.type === 'main_frame') { tabs[d.tabId] = []; save(); }
  if (d.statusCode >= 300 || SKIP.test(d.url)) return;
  const h = {};
  for (const x of d.responseHeaders || []) h[x.name.toLowerCase()] = x.value || '';
  const kind = kindOf(d.url, (h['content-type'] || '').toLowerCase(), d.type, d.statusCode);
  if (!kind) return;
  const size = +(h['content-range']?.split('/')[1]) || (d.statusCode === 200 ? +h['content-length'] : 0) || 0;
  if ((kind === 'file' || kind === 'audio') && size && size < 60000) return;     // too small: interface sounds and stream pieces
  const list = tabs[d.tabId] ||= [];
  const key = d.url.split('#')[0];
  if (list.some(x => x.url === key)) return;
  const from = d.initiator && d.initiator !== 'null' ? d.initiator : null;
  list.push({ url: key, kind, type: d.type, size: kind === 'file' || kind === 'audio' ? size : 0, referer: from ? from + '/' : null, time: Date.now() });
  if (list.length > 40) list.shift();
  badge(d.tabId, streams(d.tabId).length);
  save();
}, { urls: ['http://*/*', 'https://*/*'], types: ['main_frame', 'sub_frame', 'media', 'xmlhttprequest', 'other', 'object'] }, ['responseHeaders']);

// Single-page sites change address without reloading: drop what belonged to the previous view.
chrome.tabs.onUpdated.addListener((id, c) => {
  if (c.url && tabs[id]) { tabs[id] = tabs[id].filter(x => Date.now() - x.time < 3000); badge(id, streams(id).length); save(); }
});
chrome.tabs.onRemoved.addListener(id => { delete tabs[id]; save(); });

function streams(id) {
  const list = tabs[id] || [];
  const manifest = list.some(x => x.kind === 'hls' || x.kind === 'dash');
  // Next to a manifest, files fetched by script are pieces of that stream.
  return list.filter(x => !(manifest && (x.kind === 'file' || x.kind === 'audio') && x.type === 'xmlhttprequest'));
}
function badge(id, n) {
  chrome.action.setBadgeBackgroundColor({ color: '#FF5A1F' }).catch(() => {});
  chrome.action.setBadgeText({ tabId: id, text: n ? String(n) : '' }).catch(() => {});
}

// ---------- helper link ----------
function connect() {
  if (port) return port;
  const p = port = chrome.runtime.connectNative(HOST);
  p.onMessage.addListener(m => {
    if (m.job) return onJob(m);
    const done = waiting.get(m.id);
    waiting.delete(m.id);
    done?.(m);
    if (m.restart) { if (!Object.values(jobs).some(active)) p.disconnect(), dropped(p, 'Restarted'); }
    rest();
  });
  p.onDisconnect.addListener(() => dropped(p, chrome.runtime.lastError?.message || 'The helper stopped.'));
  return p;
}
function dropped(p, why) {
  if (port !== p) return;
  port = null;
  const missing = /not found|forbidden/i.test(why);
  for (const done of waiting.values()) done({ error: missing ? 'The Xtrakt helper is not installed.' : why, missing });
  waiting.clear();
  for (const j of Object.values(jobs)) if (active(j)) { j.state = 'failed'; j.error = missing ? 'The Xtrakt helper is not installed.' : 'The helper stopped.'; }
  tell();
}
// Let the helper go after four quiet minutes so it costs no memory.
function rest() {
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (popups.size || waiting.size || Object.values(jobs).some(active)) return rest();
    const p = port; port = null; p?.disconnect();
  }, 240000);
}
function ask(msg) {
  return new Promise(done => {
    const id = `${Date.now()}-${++seq}`;
    waiting.set(id, done);
    try { connect().postMessage({ ...msg, id }); } catch (e) { waiting.delete(id); done({ error: e.message }); }
    rest();
  });
}
const cookiesFor = async url => {
  try { return await chrome.cookies.getAll({ url }); } catch { return []; }
};
// Your sign-in for a site is only used when that site refuses a signed-out request.
async function askWithLogin(msg) {
  const r = await ask(msg);
  if (!r.login) return r;
  const cookies = await cookiesFor(msg.url);
  return cookies.length ? ask({ ...msg, cookies }) : r;
}

// ---------- downloads ----------
function tell() {
  for (const p of popups) { try { p.postMessage({ jobs }); } catch {} }
  save();
}
async function onJob(m) {
  const j = jobs[m.job];
  if (!j || j.state === 'cancelled') return;
  if (m.state === 'failed' && m.login && !j.signedIn) {
    const cookies = await cookiesFor(j.request.url);
    if (cookies.length) {
      j.signedIn = true; j.state = 'retrying'; tell();
      connect().postMessage({ ...j.request, job: m.job, cookies });
      return;
    }
  }
  const { job, ...rest_ } = m;
  if (rest_.state === 'running' && !rest_.speed) { delete rest_.speed; delete rest_.eta; }   // brief gaps: keep the last reading
  Object.assign(j, rest_);
  tell(); rest();
}
function start(request, view) {
  const id = `j${Date.now()}${++seq}`;
  jobs[id] = { ...view, id, time: Date.now(), state: 'queued', request };
  const old = Object.values(jobs).filter(j => !active(j)).sort((a, b) => b.time - a.time).slice(30);
  for (const j of old) delete jobs[j.id];
  try { connect().postMessage({ ...request, job: id }); } catch (e) { jobs[id].state = 'failed'; jobs[id].error = e.message; }
  tell(); rest();
  return { job: id };
}

const actions = {
  streams: m => streams(m.tab),
  badge: m => badge(m.tab, m.count),
  ask: m => m.msg.url ? askWithLogin(m.msg) : ask(m.msg),
  start: m => start(m.request, m.view),
  retry: m => { const j = jobs[m.job]; if (!j) return; delete jobs[m.job]; const { request, title, thumb, label } = j; return start(request, { title, thumb, label }); },
  cancel: m => { const j = jobs[m.job]; if (j && active(j)) { j.state = 'cancelled'; port?.postMessage({ op: 'cancel', job: m.job }); tell(); } },
  clear: () => { for (const j of Object.values(jobs)) if (!active(j)) delete jobs[j.id]; tell(); },
};
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !actions[m.do]) return;
  ready.then(() => actions[m.do](m)).then(r => reply(r ?? null), e => reply({ error: e.message }));
  return true;
});
chrome.runtime.onConnect.addListener(p => {
  popups.add(p);
  p.onDisconnect.addListener(() => popups.delete(p));
  ready.then(() => { p.postMessage({ jobs }); connect(); rest(); });
});

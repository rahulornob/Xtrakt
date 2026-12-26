const $ = s => document.querySelector(s);
const call = m => chrome.runtime.sendMessage(m);
const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
};
const icon = (d, s = 14) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  n.setAttribute('width', s); n.setAttribute('height', s); n.setAttribute('viewBox', '0 0 14 14'); n.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(n.namespaceURI, 'path');
  p.setAttribute('d', d.path); p.setAttribute(d.fill ? 'fill' : 'stroke', 'currentColor');
  if (!d.fill) { p.setAttribute('fill', 'none'); p.setAttribute('stroke-width', '2'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round'); }
  n.append(p); return n;
};
const PLAY = { path: 'M4 2.2v9.6L12 7z', fill: true }, PAUSE = { path: 'M3 2h3v10H3zM8 2h3v10H8z', fill: true }, TICK = { path: 'M3 7.5 5.8 10 11 4.2' };
const bytes = n => !n ? '' : n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? Math.round(n / 1e6) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
const clock = s => { s = Math.round(s); const m = Math.floor(s / 60), x = String(s % 60).padStart(2, '0'); return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const bare = u => (u || '').split(/[?#]/)[0];
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

let tab, page = { title: '', referer: null }, jobs = {}, warp = true, wantRes = 1080;
let videos = [], scanning = true, note = null, helperMissing = false, open = 'videos';
let images = [], picked = new Set(), minSide = 200, deep = null, deepNote = null;
let tracks = [], album = '', chosen = false;
let playing = null;    // {item, stop}

// ---------- hotlink protection: send the page's address when previewing ----------
let ruleId = 1;
const ruled = new Set();
async function allow(url, referer) {
  const d = (() => { try { return new URL(url).hostname; } catch { return null; } })();
  if (!d || !referer || ruled.has(d)) return;
  ruled.add(d);
  await chrome.declarativeNetRequest.updateSessionRules({ addRules: [{ id: ruleId++, priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: referer }], responseHeaders: [{ header: 'cross-origin-resource-policy', operation: 'remove' }] },
    condition: { requestDomains: [d], initiatorDomains: [chrome.runtime.id], resourceTypes: ['media', 'image', 'xmlhttprequest', 'other'] } }] }).catch(() => {});
}

// ---------- videos ----------
const same = (a, b) => bare(a) === bare(b) && (!/youtube\.com\/watch/.test(a) || new URL(a).searchParams.get('v') === new URL(b).searchParams.get('v'));
function addVideo(v) {
  if (v.url && videos.some(x => same(x.url, v.url))) return;
  videos.push(v);
}
function pickQ(it) {
  const qs = it.qualities || [];
  it.q ??= Math.max(0, qs.findIndex(q => q.res <= wantRes));
  return qs[it.q];
}
async function probe(it) {
  it.busy = true; it.error = null; draw(it);
  const r = await call({ do: 'ask', msg: { op: 'probe', url: it.url, headers: it.referer ? { Referer: it.referer } : {} } });
  it.busy = false;
  if (r.missing) { helperMissing = true; renderAudio(); return renderVideos(); }
  if (r.error) it.error = r.error;
  else { const f = r.items[0]; Object.assign(it, f, { title: it.kind || it.named ? it.title : f.title, url: it.url, thumb: f.thumb || it.thumb, ready: !!(f.qualities || f.audioOnly) }); }
  draw(it);
}
function download(it, audio) {
  const q = audio ? null : pickQ(it);
  const label = audio ? 'Audio' : q?.label && q.label !== 'Original' ? q.label : 'Video';
  call({ do: 'start', view: { title: it.title, thumb: it.thumb, label }, request: { op: 'download', url: it.url, title: it.title, probe: it.probe, fmt: q?.fmt, res: q ? q.res : (it.kind ? 0 : wantRes), audio: !!audio || it.audioOnly, warp, headers: it.referer ? { Referer: it.referer } : {} } });
  flash(it, audio ? 'a' : 'd');
}
function flash(it, k) { it.sent = k; draw(it); setTimeout(() => { it.sent = null; draw(it); }, 1600); }

async function play(it) {
  if (!it.ready && !it.direct) { await probe(it); if (it.error || !it.ready) return; }
  const q = pickQ(it), src = q?.v || it.preview || it.direct;
  if (!src) { it.error = 'This one cannot be previewed, but you can still download it.'; return draw(it); }
  const from = playing?.item === it ? playing.video.currentTime : 0;
  const before = playing?.item; playing?.stop();
  const ref = q?.headers?.Referer || it.referer;
  await Promise.all([allow(src, ref), q?.a && allow(q.a, ref)]);
  const v = h('video', { controls: true, autoplay: true, playsInline: true, src });
  let a = null;
  if (q?.a) {       // picture and sound arrive as two files: keep them in step
    a = new Audio(q.a); a.preload = 'auto';
    const sync = () => { if (Math.abs(a.currentTime - v.currentTime) > .2) a.currentTime = v.currentTime; };
    v.addEventListener('playing', () => { sync(); a.play().catch(() => {}); });
    for (const e of ['pause', 'waiting', 'ended']) v.addEventListener(e, () => a.pause());
    v.addEventListener('seeking', sync); v.addEventListener('timeupdate', sync);
    v.addEventListener('ratechange', () => a.playbackRate = v.playbackRate);
    v.addEventListener('volumechange', () => { a.volume = v.volume; a.muted = v.muted; });
  }
  v.addEventListener('loadedmetadata', () => {
    if (from) v.currentTime = from;
    if (!it.qualities?.length && v.videoHeight) { it.size2 = `${v.videoWidth} × ${v.videoHeight}`; it.duration ||= v.duration; const m = it.el.querySelector('.meta'); if (m) m.textContent = metaOf(it); }
  });
  v.addEventListener('error', () => { if (playing?.video === v) { playing.stop(); it.error = 'The preview would not play here, but you can still download it.'; draw(it); } });
  playing = { item: it, video: v, stop() { v.pause(); v.removeAttribute('src'); v.load(); if (a) { a.pause(); a.removeAttribute('src'); a.load(); } playing = null; } };
  if (before && before !== it) draw(before);
  it.error = null; draw(it);
}
const metaOf = it => [it.live && 'Live', it.by, it.kind === 'hls' || it.kind === 'dash' ? 'Stream' : null, it.by ? null : hostOf(it.url), it.size2, bytes(it.size)].filter(Boolean).join(' · ');

function thumb(it) {
  const first = it.direct || it.qualities?.at(-1)?.v;      // no poster: show the first frame instead
  if (!it.thumb && first) allow(first, it.referer);
  const im = it.thumb ? h('img', { src: it.thumb, alt: '', loading: 'lazy', onerror: e => { e.target.remove(); it.thumb = null; } })
    : first && h('video', { src: first + '#t=0.5', muted: true, preload: 'metadata', tabIndex: -1 });
  return h('button', { className: 'thumb', title: 'Play preview', 'aria-label': `Play ${it.title}`, onclick: () => play(it) }, im,
    h('span', { className: 'play' }, icon(PLAY)), it.duration ? h('span', { className: 'time' }, clock(it.duration)) : null);
}
function card(it) {
  const q = it.ready && pickQ(it), live = playing?.item === it;
  const el = h('article', { className: 'card' + (it.ready || it.kind ? '' : ' row') });
  if (live) el.append(h('div', { className: 'player' }, playing.video));
  el.append(h('div', { className: 'top' }, live ? null : thumb(it), h('div', { className: 'info' },
    h('div', { className: 'title', title: it.title }, it.title), h('div', { className: 'meta' }, metaOf(it)),
    !it.ready && !it.kind && !it.busy ? h('div', { className: 'acts' },
      h('button', { className: 'btn small', onclick: () => download(it) }, it.sent ? 'Started' : 'Download'),
      h('button', { className: 'btn small', onclick: () => probe(it) }, 'Choose quality')) : null)));
  if (it.busy) el.append(h('div', { className: 'busy', role: 'status' }, 'Reading available qualities'));
  if (q?.res) el.append(h('div', { className: 'read' }, q.label, h('small', {}, [bytes(q.size), q.fps > 30 && `${q.fps} fps`].filter(Boolean).join(' · '))));
  if (it.ready && it.qualities?.length > 1) {
    el.append(h('div', { className: 'chips' }, it.qualities.map((x, i) => h('button', { className: 'chip', 'aria-pressed': String(i === it.q), title: [x.codec, x.fps && x.fps + ' fps', bytes(x.size)].filter(Boolean).join(' · '),
      onclick: () => { it.q = i; wantRes = x.res; chrome.storage.local.set({ wantRes }); if (playing?.item === it) play(it); else draw(it); } }, x.res ? String(x.res) : x.label))));
  }
  if (q && ['VP9', 'AV1', 'VP8'].includes(q.codec)) el.append(h('div', { className: 'hint' }, `This size uses ${q.codec}. Open it in VLC or Chrome, not QuickTime.`));
  if (it.ready || it.kind) {
    const size = q?.res ? '' : bytes(q?.size || it.size), what = it.audioOnly ? 'audio' : q?.res ? q.label : '';
    el.append(h('div', { className: 'acts' },
      h('button', { className: 'btn main', disabled: it.busy, onclick: () => download(it) }, it.sent === 'd' ? 'Started' : ['Download', what].filter(Boolean).join(' ') + (size ? ` · ${size}` : '')),
      it.ready && !it.audioOnly ? h('button', { className: 'btn', title: 'Save only the sound, as M4A', onclick: () => download(it, true) }, it.sent === 'a' ? 'Started' : 'Audio only') : null,
      !it.ready && it.kind && it.kind !== 'file' ? h('button', { className: 'btn', disabled: it.busy, onclick: () => probe(it) }, 'Choose quality') : null));
  }
  if (it.error) el.append(h('div', { className: 'err', role: 'alert' }, it.error));
  return el;
}
function draw(it) {
  if (!it.el?.isConnected) return;
  const n = it.track ? trackRow(it) : card(it);
  it.el.replaceWith(n); it.el = n;
  // Moving a playing video in the page pauses it.
  if (playing?.item === it && !it.track) playing.video.play().catch(() => {});
}
function renderVideos() {
  const box = $('#videos');
  count('videos', videos.length);
  if (helperMissing) return box.replaceChildren(h('div', { className: 'empty' }, h('strong', {}, 'The helper is not connected'), 'Run this once in Terminal from the Xtrakt folder, then open Xtrakt again.', h('code', {}, './install.sh')));
  if (!videos.length && !scanning) return box.replaceChildren(h('div', { className: 'empty' }, h('strong', {}, 'No video found'), note || 'If the video has not started, press play on the page and scan again.', h('div', {}, h('button', { className: 'btn', onclick: scan }, 'Scan again'))));
  const main = videos.filter(v => !v.linked), linked = videos.filter(v => v.linked);
  const add = v => v.el = card(v);
  box.replaceChildren(...[scanning ? h('div', { className: 'busy', role: 'status' }, 'Scanning this page') : null, ...main.map(add),
    linked.length ? h('h2', {}, main.length ? 'Also linked on this page' : 'Linked on this page') : null, ...linked.map(add)].filter(Boolean));
  if (playing && !playing.item.track) playing.video.play().catch(() => {});
}

// ---------- audio ----------
const AUDIO_SITE = /(^|\.)(soundcloud\.com|bandcamp\.com|mixcloud\.com|audiomack\.com|audius\.co|hearthis\.at|podcasts\.apple\.com|podbean\.com|spreaker\.com|iheart\.com|audioboom\.com|freesound\.org|jamendo\.com|music\.youtube\.com)$/;
const isAudio = i => i.audioOnly || AUDIO_SITE.test(hostOf(i.url)) || AUDIO_SITE.test(hostOf(tab.url));
const spoken = u => { try { return decodeURIComponent(bare(u).replace(/\/+$/, '').split('/').pop()).replace(/\.\w{2,4}$/, '').replace(/[-_+]+/g, ' ').replace(/^./, c => c.toUpperCase()); } catch { return ''; } };
// The same file is often reached through different servers, so compare the last two parts of its address.
const tail = u => { const p = bare(u).split('/').slice(-2).join('/'); try { return decodeURIComponent(p); } catch { return p; } };
// Sites often offer one recording at several bitrates: file_64kb.mp3, file_128kb.mp3, file.mp3.
const RATE = /[_-](?:(vbr)|(\d{2,3})k(?:b|bps)?)(?=\.\w+$)/i;
const rate = u => { const m = tail(u).match(RATE); return m ? +m[2] || 200 : 128; };
function addTrack(t) {
  const had = tracks.find(x => x.url && t.url && (bare(x.url) === bare(t.url) || (x.direct && t.direct && tail(x.url).replace(RATE, '') === tail(t.url).replace(RATE, ''))));
  if (had && had.direct && t.direct && rate(t.url) > rate(had.url)) Object.assign(had, { url: t.url, direct: t.direct, size: t.size, referer: t.referer });
  if (had) { had.size ||= t.size; had.duration ||= t.duration; if (t.title && !had.named) { had.title = t.title; had.named = true; } return; }
  t.track = true; t.named = !!t.title;
  t.title ||= t.heard && !/[a-z]{4}/i.test(spoken(t.url)) ? page.title : spoken(t.url) || page.title || 'Audio';
  t.ext ||= bare(t.direct || '').match(/\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac)$/i)?.[1];
  tracks.push(t);
}
function addEngineTracks(list, r) {
  if (!list.length) return;
  const known = new Set(list.flatMap(i => [i.url, ...(i.urls || [])]).filter(Boolean).map(tail)), inUse = playing?.item;
  // The site's own listing has better names, so it replaces what was overheard from the player.
  const kept = tracks.filter(t => t === inUse || !(known.has(tail(t.url)) || (t.heard && !r.generic)));
  const names = new Map(tracks.filter(t => t.named).map(t => [tail(t.url), t.title]));
  tracks = [];
  for (const i of list) {
    const better = r.generic && [i.url, ...(i.urls || [])].map(u => names.get(tail(u || ''))).find(Boolean);
    tracks.push({ ...i, track: true, title: better || (i.title && i.title !== i.url ? i.title.replace(list.length === 1 ? / \(1\)$/ : /$^/, '') : spoken(i.url)), named: !!(better || i.title), thumb: i.thumb, ready: !!i.audioOnly, referer: page.referer });
  }
  tracks.push(...kept);
  if (list.length > 1) album = r.title || page.title;
}
function getTrack(it, folder, n) {
  const own = !!(it.probe && it.audioOnly) || !!it.direct;
  call({ do: 'start', view: { title: it.title, thumb: it.thumb, label: (it.ext || 'Audio').toUpperCase() }, request: { op: 'download', url: it.url, title: it.title, probe: it.probe, fmt: it.audioOnly ? it.fmt : null, audio: own ? true : 'best', keep: own && it.kind !== 'hls', folder, n, warp, headers: it.referer ? { Referer: it.referer } : {} } });
  if (!folder) flash(it, 'd');
}
async function listen(it) {
  if (playing?.item === it) return playing.video.paused ? playing.video.play().catch(() => {}) : playing.video.pause();
  if (!it.direct && !it.preview) { await probe(it); if (it.error) return; }
  const best = it.qualities?.find(q => q.a) || it.qualities?.at(-1), src = it.preview || it.direct || best?.a || best?.v;
  if (!src) { it.error = 'This one cannot be previewed, but you can still download it.'; return draw(it); }
  const before = playing?.item; playing?.stop();
  await allow(src, it.referer);
  const a = new Audio(src), mine = () => playing?.video === a;
  playing = { item: it, video: a, stop() { playing = null; a.pause(); a.removeAttribute('src'); a.load(); deck.hide(); } };
  a.addEventListener('loadedmetadata', () => { if (isFinite(a.duration)) it.duration ||= a.duration; });
  for (const e of ['play', 'pause', 'ended', 'timeupdate', 'durationchange']) a.addEventListener(e, () => mine() && deck.paint(e !== 'timeupdate'));
  a.addEventListener('error', () => { if (mine()) { playing.stop(); it.error = 'The preview would not play here, but you can still download it.'; draw(it); } });
  if (before) draw(before);
  it.error = null; deck.show(it); draw(it);
  a.play().catch(() => {});
}
const deck = (() => {
  const name = h('div', { className: 'title', style: '-webkit-line-clamp:1' }), now = h('div', { className: 'now' }), btn = h('button', { className: 'disc' });
  const seek = h('input', { type: 'range', className: 'seek', min: 0, max: 1000, value: 0, 'aria-label': 'Position', oninput: e => { const a = playing?.video; if (a && isFinite(a.duration)) a.currentTime = a.duration * e.target.value / 1000; } });
  const el = h('div', { className: 'tile deck', hidden: true }, h('div', { className: 'line' }, h('div', { className: 'info' }, name, now), btn), seek);
  btn.onclick = () => playing && listen(playing.item);
  const paint = full => {
    const a = playing?.video; if (!a) return;
    const total = isFinite(a.duration) ? a.duration : 0, at = total ? a.currentTime / total : 0;
    now.replaceChildren(clock(a.currentTime), h('small', {}, total ? `of ${clock(total)}` : 'Live'));
    seek.hidden = !total; seek.value = at * 1000; seek.style.setProperty('--at', at * 100 + '%'); seek.setAttribute('aria-valuetext', clock(a.currentTime));
    if (full) { btn.replaceChildren(icon(a.paused ? PLAY : PAUSE)); btn.setAttribute('aria-label', a.paused ? 'Play' : 'Pause'); draw(playing.item); }
  };
  return { el, paint, show(it) { name.textContent = it.title; el.hidden = false; paint(true); }, hide() { el.hidden = true; } };
})();
function trackRow(it) {
  const on = playing?.item === it, going = on && !playing.video.paused;
  return h('article', { className: 'card track' + (on ? ' on' : '') },
    h('button', { className: 'disc', 'aria-label': `${going ? 'Pause' : 'Play'} ${it.title}`, onclick: () => listen(it) }, icon(going ? PAUSE : PLAY)),
    h('div', { className: 'info' }, h('div', { className: 'title', title: it.title }, it.title),
      it.error ? h('div', { className: 'err', role: 'alert' }, it.error) : h('div', { className: 'meta' }, it.busy ? 'Opening' : [it.by, it.ext?.toUpperCase(), bytes(it.size), it.by ? null : hostOf(it.url)].filter(Boolean).join(' · '))),
    it.duration ? h('span', { className: 'len' }, clock(it.duration)) : null,
    h('button', { className: 'btn small', onclick: () => getTrack(it) }, it.sent ? 'Started' : 'Download'));
}
function renderAudio() {
  const box = $('#audio');
  count('audio', tracks.length);
  if (helperMissing) return box.replaceChildren(h('div', { className: 'empty' }, h('strong', {}, 'The helper is not connected'), 'Run this once in Terminal from the Xtrakt folder, then open Xtrakt again.', h('code', {}, './install.sh')));
  if (!tracks.length && !scanning) return box.replaceChildren(h('div', { className: 'empty' }, h('strong', {}, 'No audio found'), note && /DRM/.test(note) ? 'This site is copy protected, so its audio cannot be downloaded.' : 'If the audio has not started, press play on the page and scan again.', h('div', {}, h('button', { className: 'btn', onclick: scan }, 'Scan again'))));
  const all = tracks.length > 1 && !scanning ? h('div', { className: 'tile all' }, h('div', { className: 'info', title: album || page.title }, album || page.title || 'All tracks'),
    h('button', { className: 'btn small', onclick: () => { const folder = album || page.title || 'Audio'; tracks.forEach((t, i) => getTrack(t, folder, i + 1)); chosen = true; show('downloads'); } }, `Download all ${tracks.length}`)) : null;
  box.replaceChildren(...[deck.el, scanning ? h('div', { className: 'busy', role: 'status' }, 'Scanning this page') : null, all, ...tracks.map(t => t.el = trackRow(t))].filter(Boolean));
}

// ---------- images ----------
const shown = () => images.filter(i => !i.dead && (!minSide || !i.w || Math.max(i.w, i.h) >= minSide));
function renderImages() {
  const list = shown(), box = $('#images');
  count('images', list.length);
  const all = list.length && list.every(i => picked.has(i.url));
  const sel = h('select', { 'aria-label': 'Smallest image to show', onchange: e => { minSide = +e.target.value; chrome.storage.local.set({ minSide }); renderImages(); } },
    [[0, 'Any size'], [200, 'Over 200 px'], [600, 'Over 600 px'], [1200, 'Over 1200 px']].map(([v, t]) => h('option', { value: v, selected: v === minSide }, t)));
  const kids = [h('div', { className: 'tools' }, sel, h('button', { className: 'link', onclick: () => { for (const i of list) all ? picked.delete(i.url) : picked.add(i.url); renderImages(); } }, all ? 'Clear selection' : 'Select all'),
    h('span', { className: 'gap' }), h('button', { className: 'btn small', disabled: deep, title: 'Asks the site for full-size originals. Works on galleries such as Instagram, Pinterest, Flickr and Reddit.', onclick: deepScan }, deep ? 'Scanning' : 'Find originals'))];
  if (deepNote) kids.push(h('div', { className: 'hint', style: 'margin:0 0 12px' }, deepNote));
  if (!list.length) kids.push(h('div', { className: 'empty' }, h('strong', {}, 'No images at this size'), 'Choose a smaller size, or scroll the page to load more and open Xtrakt again.'));
  kids.push(h('div', { className: 'grid' }, list.map(i => {
    const dim = h('span', { className: 'dim', hidden: !i.w }, `${i.w} × ${i.h}`);
    const im = h('img', { src: i.thumb || i.url, alt: '', loading: 'lazy', decoding: 'async', onerror: () => { if (i.thumb) return; i.dead = true; b.remove(); picked.delete(i.url); count('images', shown().length); renderBar(); },
      onload: e => { if (!i.w && !i.thumb) { i.w = e.target.naturalWidth; i.h = e.target.naturalHeight; if (minSide && Math.max(i.w, i.h) < minSide) { b.remove(); picked.delete(i.url); count('images', shown().length); return renderBar(); } dim.textContent = `${i.w} × ${i.h}`; dim.hidden = false; } } });
    const b = h('button', { className: /\.(svg|png|gif)$/i.test(bare(i.url)) || /^data:image\/(svg|png)/.test(i.url) ? 'pic clear' : 'pic', 'aria-pressed': String(picked.has(i.url)), 'aria-label': 'Image ' + (bare(i.url).split('/').pop().slice(0, 60) || ''), onclick: () => { picked.has(i.url) ? picked.delete(i.url) : picked.add(i.url); b.setAttribute('aria-pressed', String(picked.has(i.url))); renderBar(); } },
      im, dim, h('span', { className: 'tick' }, icon(TICK, 12)));
    return b;
  })));
  box.replaceChildren(...kids);
  renderBar();
}
function renderBar() {
  const bar = $('#bar'), list = shown(), n = list.filter(i => picked.has(i.url)).length;
  bar.hidden = open !== 'images' || !list.length;
  if (bar.hidden) return;
  const go = set => { call({ do: 'start', view: { title: page.title || 'Images', thumb: set[0].url.startsWith('data:') ? null : set[0].thumb || set[0].url, label: set.length === 1 ? '1 image' : `${set.length} images` },
    request: { op: 'images', url: tab.url, title: page.title || hostOf(tab.url), items: set.map(i => ({ url: i.url })), warp, headers: { Referer: page.referer } } }); picked.clear(); show('downloads'); renderImages(); };
  bar.replaceChildren(h('button', { className: 'btn main', onclick: () => go(n ? list.filter(i => picked.has(i.url)) : list) }, n ? `Download ${n} selected` : `Download all ${list.length}`));
}
async function deepScan() {
  deep = true; deepNote = null; renderImages();
  const r = await call({ do: 'ask', msg: { op: 'gallery', url: tab.url } });
  deep = false;
  if (r.error) deepNote = r.error;
  else {
    const have = new Set(images.map(i => i.url)), fresh = r.images.filter(i => !have.has(i.url));
    images = [...fresh, ...images]; deepNote = `Found ${r.images.length} original${r.images.length === 1 ? '' : 's'}, shown first.`;
    await Promise.all([...new Set(fresh.map(i => new URL(i.url).hostname))].map(d => allow(`https://${d}/`, page.referer)));
  }
  renderImages();
}

// ---------- downloads ----------
const rows = new Map();
// Each streak runs a little ahead of or behind the real figure, in px.
const STREAKS = [-16, 14, 2, 22, -8, -20, 10, 18, -4];
function streakBar() {
  const text = h('span', { className: 'btext' }), pct = h('span', { className: 'pct' }), lines = STREAKS.map((_, i) => h('i', { style: `animation-delay:${-i * 0.37}s` }));
  const el = h('div', { className: 'beam', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('div', { className: 'streaks' }, lines), text, pct);
  return { el, set(p, label) {
    const room = (el.clientWidth || 404) - 72, x = room * p / 100, slack = Math.min(1, p / 10, (100 - p) / 8);    // edges line up at 0 and 100
    lines.forEach((l, i) => { l.style.width = Math.max(0, x + STREAKS[i] * slack) + 'px'; });
    el.classList.toggle('past', x > 280);      // bright tips only once they are clear of the text
    text.textContent = label; pct.replaceChildren(String(Math.floor(p)), h('small', {}, '%'));
    el.setAttribute('aria-valuenow', Math.floor(p)); el.setAttribute('aria-valuetext', `${Math.floor(p)}%, ${label}`);
  } };
}
// Total download speed over the last minute, sampled once a second while Xtrakt is open.
const speed = (() => {
  const past = Array(60).fill(0), NS = 'http://www.w3.org/2000/svg';
  const now = h('div', { className: 'now' }), peak = h('span', { className: 'peak' }), dot = h('span', { className: 'dot' }), svg = document.createElementNS(NS, 'svg'), area = document.createElementNS(NS, 'path'), line = document.createElementNS(NS, 'path');
  svg.setAttribute('viewBox', '0 0 59 1'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true');
  area.setAttribute('fill', '#363636'); line.setAttribute('fill', 'none'); line.setAttribute('stroke', '#F2F2F2'); line.setAttribute('stroke-width', '2'); line.setAttribute('stroke-linejoin', 'round'); line.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(area, line);
  const paint = () => {
    const v = past[59], top = Math.max(...past, 1e5), y = n => 1 - n / top, d = 'M' + past.map((n, i) => `${i} ${y(n).toFixed(3)}`).join('L');
    now.replaceChildren((v / 1e6).toFixed(1), h('small', {}, 'MB/s'));
    peak.textContent = Math.max(...past) ? `Peak ${(top / 1e6).toFixed(1)}` : '';
    line.setAttribute('d', d); area.setAttribute('d', d + 'L59 1L0 1Z'); dot.style.top = y(v) * 100 + '%';
  };
  setInterval(() => { past.shift(); past.push(Object.values(jobs).reduce((n, j) => n + (j.state === 'running' && j.speed || 0), 0)); if (open === 'downloads') paint(); }, 1000);
  paint();
  return { paint, el: h('div', { className: 'tile speed' }, h('div', { className: 'head' }, h('span', { className: 'cap' }, 'Download speed'), h('span', {}, '60s')), h('div', { className: 'head' }, now, peak), h('div', { className: 'plot' }, svg, dot)) };
})();
function percent(j) {
  if (j.state === 'finishing') return 100;
  if (j.of) return 100 * j.count / j.of;
  const p = j.total ? Math.min(1, j.done / j.total) : 0;
  if (j.request?.audio) return 100 * p;
  return j.part > 1 ? 95 + 5 * p : 95 * p;     // picture first, then the much smaller sound file
}
function status(j) {
  if (j.state === 'running' && j.of) return `${j.count} of ${j.of}`;
  if (j.state === 'running') return [j.total ? `${bytes(j.done) || '0 KB'} of ${bytes(j.total)}` : bytes(j.done), j.speed && bytes(j.speed) + '/s', j.eta && clock(j.eta) + ' left'].filter(Boolean).join(' · ');
  if (j.state === 'done') return [j.label === 'AUDIO' && j.path ? j.path.split('.').pop().toUpperCase() : j.label, bytes(j.size), j.missed && `${j.missed} could not be saved`].filter(Boolean).join(' · ');
  return { queued: 'Waiting', starting: 'Starting', finishing: 'Joining picture and sound', retrying: 'Trying another way', cancelled: 'Cancelled', failed: j.error }[j.state] || j.state;
}
function renderJobs() {
  const list = Object.values(jobs).sort((a, b) => b.time - a.time), box = $('#downloads');
  const live = list.filter(j => !['done', 'failed', 'cancelled'].includes(j.state));
  count('downloads', live.length);
  const reveal = path => call({ do: 'ask', msg: { op: 'reveal', path } }).then(r => { if (r.error) $('#msg').textContent = r.error; });
  if (!box.firstChild) box.append(speed.el, h('div', { id: 'list' }), h('div', { id: 'msg', className: 'hint', role: 'status' }), h('div', { className: 'foot' }, h('button', { className: 'link', onclick: () => reveal() }, 'Open folder'),
    h('button', { className: 'link', onclick: async e => { const b = e.target; b.disabled = true; b.textContent = 'Updating'; const r = await call({ do: 'ask', msg: { op: 'update' } }); $('#msg').textContent = r.error || `Engine is up to date (${r.version}).`; b.disabled = false; b.textContent = 'Update engine'; }, title: 'Do this if a site suddenly stops working' }, 'Update engine'),
    h('button', { className: 'link', onclick: () => call({ do: 'clear' }) }, 'Clear finished')));
  const holder = $('#list');
  if (!list.length) { rows.clear(); return holder.replaceChildren(h('div', { className: 'empty' }, h('strong', {}, 'No downloads yet'), 'Files are saved in Downloads, in the Xtrakt folder.')); }
  for (const [id, r] of rows) if (!jobs[id]) { r.el.remove(); rows.delete(id); }
  holder.querySelector('.empty')?.remove();
  list.forEach((j, i) => {
    let r = rows.get(j.id);
    const phase = live.includes(j) ? 'live' : j.state;
    if (!r || r.state !== phase) {      // rebuild only when a job starts or ends, so progress updates stay cheap
      const meta = h('div', { className: j.state === 'failed' ? 'err' : 'meta' }), bar = phase === 'live' ? streakBar() : null;
      const act = j.state === 'done' ? h('button', { className: 'btn small', onclick: () => reveal(j.path) }, 'Show')
        : ['failed', 'cancelled'].includes(j.state) ? h('button', { className: 'btn small', onclick: () => call({ do: 'retry', job: j.id }) }, 'Retry')
        : h('button', { className: 'btn small', onclick: () => call({ do: 'cancel', job: j.id }) }, 'Cancel');
      const el = h('div', { className: 'job' }, h('div', { className: 'line' }, h('div', { className: 'info' }, h('div', { className: 'title', title: j.title }, j.title), bar ? null : meta), act), bar?.el);
      r?.el.remove(); r = { el, meta, bar, state: phase }; rows.set(j.id, r);
    }
    if (r.bar) r.bar.set(percent(j), status(j)); else r.meta.textContent = status(j);
    if (holder.children[i] !== r.el) holder.insertBefore(r.el, holder.children[i] || null);
  });
}

// ---------- shell ----------
const count = (id, n) => { $(`#t-${id} b`).textContent = n || ''; };
const TABS = ['videos', 'audio', 'images', 'downloads'];
function show(id) {
  open = id;
  for (const t of TABS) { $(`#t-${t}`).setAttribute('aria-selected', String(t === id)); $('#' + t).hidden = t !== id; }
  if (id !== 'videos' && !playing?.item.track) playing?.video.pause();
  if (id === 'downloads') speed.paint();
  $('main').scrollTop = 0; renderBar();
}
for (const t of TABS) $(`#t-${t}`).onclick = () => { chosen = true; show(t); };

async function scan() {
  $('#where').textContent = hostOf(tab?.url);
  playing?.stop();
  scanning = true; note = null; videos = []; tracks = []; album = ''; images = []; picked.clear(); renderVideos(); renderAudio();
  if (!/^https?:/.test(tab?.url || '')) { scanning = false; note = 'Chrome does not let extensions read this page. Open a website first.'; renderVideos(); renderAudio(); return renderImages(); }
  // The page itself goes to yt-dlp straight away, while the page is read locally.
  const engine = call({ do: 'ask', msg: { op: 'probe', url: tab.url } });
  const [frames, found] = await Promise.all([
    readFrames(), call({ do: 'streams', tab: tab.id })]);
  const res = frames.map(f => f.result).filter(Boolean), top = res.find(r => r.top) || res[0];
  page = { title: top?.title || tab.title || '', referer: new URL(tab.url).origin + '/', thumb: top?.thumb };
  const pics = new Map();
  for (const r of res) for (const i of r.images) { const o = pics.get(i.url); if (!o || i.w > o.w) pics.set(i.url, i); }
  images = [...pics.values()].sort((a, b) => b.w * b.h - a.w * a.h);
  await Promise.all([...new Set(images.map(i => { try { return new URL(i.thumb || i.url).hostname; } catch { return ''; } }).filter(Boolean))].slice(0, 40).map(d => allow(`https://${d}/`, page.referer)));
  renderImages();

  const local = [];
  const put = v => { if (!local.some(x => same(x.url, v.url))) local.push(v); };
  for (const r of res) for (const v of r.videos) if (v.url && !/googlevideo\.com/.test(v.url)) put(v.embed ? { url: v.url, title: v.title || 'Embedded video', referer: r.referer }
    : { url: v.url, direct: /\.mpd(\?|$)/.test(v.url) ? null : v.url, kind: /\.m3u8/.test(v.url) ? 'hls' : /\.mpd(\?|$)/.test(v.url) ? 'dash' : 'file', title: page.title, thumb: v.thumb || page.thumb, duration: v.duration, size2: v.h ? `${v.w} × ${v.h}` : '', referer: r.referer });
  for (const r of res) for (const a of r.audios || []) addTrack({ url: a.url, direct: a.embed ? null : a.url, kind: a.embed ? null : 'audio', title: a.title, duration: a.duration, referer: r.referer });
  for (const s of found || []) if (s.kind === 'audio') addTrack({ url: s.url, direct: s.url, kind: 'audio', size: s.size, referer: s.referer || page.referer, heard: true });
  for (const s of found || []) if (s.kind !== 'audio') { const o = local.find(x => same(x.url, s.url)); if (o) o.size ||= s.size; else put({ url: s.url, direct: s.kind === 'dash' ? null : s.url, kind: s.kind, size: s.size, title: page.title, thumb: page.thumb, referer: s.referer || page.referer }); }
  await dropChildren(local);
  for (const v of local) v.sound || (v.kind === 'hls' && AUDIO_SITE.test(hostOf(tab.url))) ? addTrack({ ...v, heard: true }) : addVideo(v);
  const here = tab.url.split('#')[0];
  for (const r of res) for (const l of r.links) if (!same(l.url, here)) addVideo({ ...l, title: l.title || l.url, linked: true });
  renderVideos(); renderAudio();

  const r = await engine;
  scanning = false;
  if (r.missing) helperMissing = true;
  else if (r.items) {
    const taken = new Set();
    const all = r.items.filter(i => { if (!i.urls?.length) return true; const k = i.urls.map(bare); if (k.every(u => taken.has(u))) return false; k.forEach(u => taken.add(u)); return true; }).map(i => ({ ...i, ready: !!(i.qualities || i.audioOnly), linked: !i.qualities && !i.audioOnly && !r.generic, referer: page.referer }));
    const fromEngine = all.filter(i => !isAudio(i));
    addEngineTracks(all.filter(isAudio), r);
    if (fromEngine.length === 1 && fromEngine[0].urls) fromEngine[0].title = fromEngine[0].title.replace(/ \(1\)$/, '');
    const urls = new Set(fromEngine.flatMap(i => [i.url, ...(i.urls || []), ...(i.qualities || []).map(q => q.v)]).filter(Boolean).map(bare));
    const inUse = playing?.item;
    const tails = new Set([...urls].filter(u => /\.\w{2,4}$/.test(u)).map(tail));     // same file, different server
    videos = videos.filter(v => v === inUse || !((urls.has(bare(v.url)) || (v.kind === 'file' && tails.has(tail(v.url)))) && !v.url.includes('/watch')));
    // Generic extraction repeats what the player already loaded, so only add what is new.
    videos = [...fromEngine.filter(i => !videos.some(v => v !== inUse && i.url && !i.ready && same(v.url, i.url))), ...videos];
  } else note = videos.length || tracks.length ? null : r.error;
  renderVideos(); renderAudio();
  if (!chosen && open === 'videos' && tracks.length && !videos.some(v => !v.linked)) show('audio');
  call({ do: 'badge', tab: tab.id, count: videos.filter(v => !v.linked).length + tracks.length });
}
// Slow ad frames must not hold up the scan: the main page is enough if they take too long.
async function readFrames() {
  const run = target => chrome.scripting.executeScript({ target: { tabId: tab.id, ...target }, files: ['scan.js'], injectImmediately: true }).catch(() => []);
  const top = run({}), all = run({ allFrames: true });
  const got = await Promise.race([all, new Promise(r => setTimeout(r, 1200, null))]);
  return got?.length ? got : top;
}
// A master playlist lists its own quality playlists; show only the master.
async function dropChildren(list) {
  const lists = list.filter(v => v.kind === 'hls').slice(0, 8);
  await Promise.all(lists.map(async v => {
    await allow(v.url, v.referer);
    const text = await fetch(v.url, { signal: AbortSignal.timeout(2500) }).then(r => r.text()).catch(() => '');
    const kinds = [...text.matchAll(/^#EXT-X-STREAM-INF:.*$/gm)].map(m => m[0]);
    v.sound = kinds.length ? kinds.every(k => !/RESOLUTION=/.test(k) && /CODECS="(mp4a|opus|ac-3|ec-3|flac)[^",]*"/i.test(k)) : /^(?!#)\S+\.(aac|mp3|m4a|opus)(\?\S*)?$/m.test(text);
    if (!kinds.length) return;
    v.master = true;
    const kids = [...text.matchAll(/^(?!#)(\S+)$|URI="([^"]+)"/gm)].map(m => bare(new URL(m[1] || m[2], v.url).href));
    for (const c of lists) if (c !== v && kids.includes(bare(c.url))) c.child = true;
  }));
  for (let i = list.length; i--;) if (list[i].child && !list[i].master) list.splice(i, 1);
}

const saved = await chrome.storage.local.get({ warp: true, wantRes: 1080, minSide: 200 });
({ warp, wantRes, minSide } = saved);
$('#warp').checked = warp;
const readWarp = () => { $('#warpread').textContent = warp ? 'On' : 'Off'; };
readWarp();
$('#warp').onchange = e => { warp = e.target.checked; chrome.storage.local.set({ warp }); readWarp(); };
await chrome.declarativeNetRequest.getSessionRules().then(r => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: r.map(x => x.id) })).catch(() => {});
const link = chrome.runtime.connect();
link.onMessage.addListener(m => { jobs = m.jobs; renderJobs(); });
renderJobs();
const forced = new URLSearchParams(location.search).get('tab');    // lets the popup be opened as a page for testing
tab = forced ? await chrome.tabs.get(+forced) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
scan();

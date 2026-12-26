// Runs inside every frame of the page; its last value is the result.
(() => {
  const abs = u => { try { const x = new URL(u, document.baseURI); return /^https?:$/.test(x.protocol) ? x.href : (/^data:image\//.test(u) && u.length > 400 && u.length < 700000 ? u : null); } catch { return null; } };
  const videos = [], audios = [], links = new Map(), images = new Map();
  const meta = n => document.querySelector(`meta[property="${n}"],meta[name="${n}"]`)?.content;
  const image = (u, w = 0, h = 0, thumb) => {
    u = u && abs(u);
    if (!u) return;
    const o = images.get(u);
    if (!o) images.set(u, { url: u, w, h, thumb: thumb && abs(thumb) });
    else if (w > o.w) { o.w = w; o.h = h; }
  };
  const biggest = set => {
    let best = null, top = 0;
    for (const m of (set || '').matchAll(/(\S*[^,\s])(?:\s+([\d.]+)([wx]))?\s*(?:,|$)/g)) { const v = +m[2] || 1; if (v >= top) { top = v; best = [m[1], m[3] === 'w' ? v : 0]; } }
    return best;
  };
  const WATCH = [/^https?:\/\/(www\.|m\.)?youtube\.com\/(watch\?.*v=|shorts\/)[\w-]{6,}/, /^https?:\/\/youtu\.be\/[\w-]{6,}/, /^https?:\/\/(www\.)?vimeo\.com\/\d{5,}/,
    /^https?:\/\/(www\.)?tiktok\.com\/@[^/]+\/video\/\d+/, /^https?:\/\/(www\.)?instagram\.com\/([^/]+\/)?(reel|tv)\/[\w-]+/, /^https?:\/\/(www\.|m\.|web\.)?facebook\.com\/(watch\/?\?.*v=\d+|reel\/\d+|[^/]+\/videos\/)/,
    /^https?:\/\/(www\.)?dailymotion\.com\/video\/\w+/, /^https?:\/\/(www\.)?twitch\.tv\/(videos\/\d+|[^/]+\/clip\/)/, /^https?:\/\/(www\.)?bilibili\.com\/video\//];
  const EMBED = /youtube(-nocookie)?\.com\/embed\/|player\.vimeo\.com\/video\/|dailymotion\.com\/embed|geo\.dailymotion\.com|fast\.wistia\.(net|com)\/embed|streamable\.com\/[eo]\/|players\.brightcove\.net|facebook\.com\/plugins\/video|loom\.com\/embed/;
  const IMG = /\.(jpe?g|png|webp|gif|avif|bmp|tiff?|svg)(\?|$)/i;
  const AUD = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac)(\?|$)/i;
  const words = s => (s || '').trim().replace(/\s+/g, ' ').slice(0, 199);
  // A track's name: its own label, or the heading of the card around it when the label only says "Play" or "MP3".
  const real = s => /\p{L}{2}/u.test(s) && !/^(\W|\d|download|play|listen|pause|audio|now|here|to|the|this|file|episode|links?|files|mp3|m4a|m4b|ogg|opus|wav|flac|vbr|kbps|kb|mb)*$/i.test(s);
  const named = (el, own) => {
    own = words(own);
    if (real(own)) return own;
    // In a table or list, another link in the same row usually carries the name.
    const row = [...(el.closest('tr,li')?.querySelectorAll('a') || [])].filter(a => AUD.test(a.href)).map(a => words(a.innerText)).sort((a, b) => b.length - a.length)[0];
    if (row && row.length > 7) return row;
    for (let box = el.parentElement, i = 0; box && i < 6; box = box.parentElement, i++) {
      const heads = box.querySelectorAll('h1,h2,h3,h4,h5,[class*="title" i]');
      if (heads.length > 3 || box.querySelectorAll('h1,h2,h3,h4,h5').length > 1) break;     // reached a list of several items
      const t = heads[0] && words(heads[0].textContent);
      if (t && real(t)) return t;
    }
    return '';
  };
  let seen = 0;
  const walk = root => {
    for (const el of root.querySelectorAll('*')) {
      const t = el.localName;
      if (t === 'img') {
        const big = biggest(el.srcset || el.dataset.srcset), cur = el.currentSrc || el.src, w = el.naturalWidth, h = el.naturalHeight;
        const lazy = el.dataset.original || el.dataset.src || el.dataset.lazySrc;
        const a = el.closest('a[href]')?.href;
        if (a && IMG.test(a) && !/\/wiki\/|\/File:/i.test(a)) image(a, 0, 0, cur);
        else if (big && big[1] > w && w) image(big[0], big[1], Math.round(big[1] * h / w), cur);
        else if (lazy && (!cur || cur.startsWith('data:'))) image(lazy);
        else image(cur, w || +el.getAttribute('width') || 0, w ? h : +el.getAttribute('height') || 0);
      } else if (t === 'video') {
        const src = [el.currentSrc, el.src, ...[...el.querySelectorAll('source')].map(s => s.src)].map(u => u && abs(u)).find(u => u && !u.startsWith('data:'));
        if (el.poster) image(el.poster);
        if (src && AUD.test(src)) audios.push({ url: src, title: named(el, el.title), duration: isFinite(el.duration) ? el.duration : 0 });
        else videos.push({ url: src || null, blob: !src && /^blob:/.test(el.currentSrc || el.src), thumb: el.poster && abs(el.poster), duration: isFinite(el.duration) ? el.duration : 0, w: el.videoWidth, h: el.videoHeight });
      } else if (t === 'audio') {
        const src = [el.currentSrc, el.src, ...[...el.querySelectorAll('source')].map(s => s.src)].map(u => u && abs(u)).find(u => u && !u.startsWith('data:'));
        if (src) audios.push({ url: src, title: named(el, el.title || el.getAttribute('aria-label')), duration: isFinite(el.duration) ? el.duration : 0 });
      } else if (t === 'iframe') {
        if (/w\.soundcloud\.com\/player|bandcamp\.com\/EmbeddedPlayer|mixcloud\.com\/widget|audiomack\.com\/embed/.test(el.src)) audios.push({ url: el.src, embed: true, title: words(el.title) });
        if (EMBED.test(el.src)) videos.push({ url: el.src, embed: true, title: el.title });
      } else if (t === 'a') {
        const u = el.href;
        if (typeof u === 'string' && AUD.test(u.split('#')[0]) && abs(u)) audios.push({ url: u.split('#')[0], title: named(el, el.title || el.innerText), linked: true });
        if (typeof u === 'string' && WATCH.some(r => r.test(u))) {
          let key = u.split('#')[0];
          try { const x = new URL(u); const v = x.searchParams.get('v'); key = x.origin + x.pathname + (v ? '?v=' + v : ''); } catch {}
          const o = links.get(key) || { url: key, title: '', thumb: null };
          let title = (el.title || el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 199);
          if (!/[^\d:.\s]/.test(title)) {      // a bare thumbnail link: use the heading of the card around it
            for (let box = el.parentElement, i = 0; box && i < 6 && !title.match(/[^\d:.\s]/); box = box.parentElement, i++) {
              const heads = box.querySelectorAll('h3,h4,#video-title');
              if (heads.length > 1) break;
              if (heads[0]) title = (heads[0].title || heads[0].textContent).trim().replace(/\s+/g, ' ').slice(0, 199);
            }
          }
          if (/[^\d:.\s]/.test(title) && title.length > o.title.length && title.length < 200) o.title = title;
          const im = el.querySelector('img');
          if (!o.thumb && im) o.thumb = abs(im.currentSrc || im.src);
          links.set(key, o);
        }
      } else if (t === 'image') image(el.href?.baseVal);
      else if (t === 'input' && el.type === 'image') image(el.src);
      if (seen++ < 5000) {
        const bg = getComputedStyle(el).backgroundImage;
        if (bg && bg !== 'none') for (const m of bg.matchAll(/url\("([^"]+)"\)/g)) image(m[1]);
      }
      const sr = el instanceof HTMLElement ? globalThis.chrome?.dom?.openOrClosedShadowRoot?.(el) : el.shadowRoot;   // Chrome throws on SVG here
      if (sr) walk(sr);
    }
  };
  walk(document);
  // Streams that loaded before Xtrakt was watching this tab.
  const loaded = performance.getEntriesByType('resource').map(e => e.name).filter(u => /\.(m3u8|mpd|mp4|webm|mov)(\?|$)/i.test(u) && !/googlevideo\.com|[?&]bytestart=/.test(u));
  const lists = loaded.filter(u => /\.(m3u8|mpd)(\?|$)/i.test(u));
  for (const u of new Set(lists.length ? lists : loaded.slice(0, 10))) videos.push({ url: u });
  const ogAudio = meta('og:audio') || meta('og:audio:url');
  if (ogAudio && AUD.test(ogAudio) && abs(ogAudio)) audios.push({ url: abs(ogAudio), title: '' });
  if (!lists.length) for (const e of performance.getEntriesByType('resource')) if (AUD.test(e.name) && !(e.decodedBodySize && e.decodedBodySize < 60000)) audios.push({ url: e.name, title: '' });
  const og = meta('og:image');
  if (og) image(og, +meta('og:image:width') || 0, +meta('og:image:height') || 0);
  return { top: self === top, title: meta('og:title') || document.title, thumb: og && abs(og), referer: location.origin + '/', videos, audios: audios.slice(0, 300), links: [...links.values()].filter(l => l.title || l.thumb).slice(0, 60).map(l => { const id = l.url.match(/youtube\.com\/(?:watch\?v=|shorts\/)([\w-]{11})/)?.[1]; return id ? { ...l, thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } : l; }), images: [...images.values()].slice(0, 1500) };
})();

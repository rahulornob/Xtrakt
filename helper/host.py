"""Xtrakt helper: Chrome native-messaging host around yt-dlp, gallery-dl, aria2 and ffmpeg."""
import base64, json, mimetypes, os, re, shutil, signal, struct, subprocess, sys, tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import unquote, urlparse

HOME = Path.home()
WIN = sys.platform == 'win32'

def downloads():
    if WIN:         # people move this folder to another drive, so ask Windows where it is
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') as k:
                return Path(os.path.expandvars(winreg.QueryValueEx(k, '{374DE290-123F-4565-9164-39C4925E467B}')[0]))
        except OSError:
            pass
    return HOME / 'Downloads'

BASE = Path(os.environ.get('LOCALAPPDATA') or HOME / 'AppData/Local') / 'Xtrakt' if WIN else HOME / 'Library/Application Support/Xtrakt'
OUT = Path(os.environ.get('XTRAKT_OUT') or downloads() / 'Xtrakt')
TMP = BASE / 'tmp'
PY = sys.executable
if WIN:
    import msvcrt
    os.environ['PATH'] = os.pathsep.join([str(BASE / 'bin'), str(Path(PY).parent), os.environ.get('PATH', '')])
    for fd in (0, 1):
        msvcrt.setmode(fd, os.O_BINARY)
else:
    os.environ['PATH'] = f"{BASE}/bin:{Path(PY).parent}:/opt/homebrew/bin:/usr/local/bin:{HOME}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
os.environ['PYTHONUTF8'] = '1'      # file names in any language, on any system
# Each download runs in its own group, so cancelling also stops the tools it started. No console windows on Windows.
ALONE = {'creationflags': subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP} if WIN else {'start_new_session': True}
QUIET = {'creationflags': subprocess.CREATE_NO_WINDOW} if WIN else {}

# Chrome owns the real stdout; keep any stray library print away from it.
wire = os.fdopen(os.dup(1), 'wb', buffering=0)
os.dup2(2, 1)
wire_lock = threading.Lock()

def send(msg):
    data = json.dumps(msg).encode()
    if len(data) > 1_000_000:
        data = json.dumps({'id': msg.get('id'), 'error': 'That page returned too much data.'}).encode()
    with wire_lock:
        try:
            wire.write(struct.pack('=I', len(data)) + data)
        except OSError:
            pass

def recv():
    head = sys.stdin.buffer.read(4)
    if len(head) < 4:
        return None
    return json.loads(sys.stdin.buffer.read(struct.unpack('=I', head)[0]))

# ---------- shared ----------
SESSION = None      # private temp dir for this run
probes = {}         # probe id -> info json path / cookie path
jobs = {}           # job id -> Popen or None while queued
cancelled = set()
names_lock = threading.Lock()
reserved = set()
scan_pool = ThreadPoolExecutor(6)
job_pool = ThreadPoolExecutor(3)
NEEDS_LOGIN = re.compile(r'log.?in|logged|sign in|cookies|private|age.restrict|confirm your age|not a bot|registered users|HTTP Error 40[13]|429|authenticat', re.I)

def check_url(u):
    if not isinstance(u, str) or urlparse(u).scheme not in ('http', 'https') or re.search(r'[\s\x00-\x1f]', u):
        raise ValueError('Only normal web links can be used.')
    return u

def clean_headers(h):
    ok = {'referer': 'Referer', 'origin': 'Origin', 'user-agent': 'User-Agent'}
    return {ok[k.lower()]: str(v).replace('\r', '').replace('\n', '') for k, v in (h or {}).items() if k.lower() in ok and v}

def cookie_file(cookies):
    if not cookies:
        return None
    fd, path = tempfile.mkstemp(dir=SESSION, suffix='.txt')   # mkstemp is 0600
    bad = re.compile(r'[\t\r\n]')
    with os.fdopen(fd, 'w', encoding='utf-8', newline='\n') as f:
        f.write('# Netscape HTTP Cookie File\n')
        for c in cookies:
            if any(bad.search(str(c.get(k, ''))) for k in ('domain', 'path', 'name', 'value')):
                continue
            d = c['domain']
            f.write('\t'.join([('#HttpOnly_' if c.get('httpOnly') else '') + d, 'TRUE' if d.startswith('.') else 'FALSE', c['path'],
                               'TRUE' if c.get('secure') else 'FALSE', str(int(c.get('expirationDate') or 0)), c['name'], c['value']]) + '\n')
    return path

def explain(err):
    e = re.sub(r'\x1b\[[0-9;]*m', '', str(err)).replace('ERROR: ', '')
    e = re.split(r'\. (?:Use --|See  ?http|Please report)|; please report|\(caused by', e)[0].strip()
    if re.search(r'\bDRM\b', e):
        return 'This video is DRM protected, so it cannot be downloaded.'
    if 'Unsupported URL' in e:
        return 'No downloadable video was found on this page.'
    return e[:280]

def safe_name(s, limit=140):
    s = re.sub(r'[\x00-\x1f/\\:*?"<>|]+', ' ', s or '')
    s = re.sub(r'\s+', ' ', s).strip(' .')
    while len(s.encode()) > limit:
        s = s[:-1]
    return s.strip(' .') or 'download'

def unique_stem(folder, stem):
    with names_lock:
        have = {p.stem.lower() for p in folder.iterdir()} if folder.exists() else set()
        n, name = 1, stem
        while name.lower() in have or str(folder / name).lower() in reserved:
            n += 1
            name = f'{stem} ({n})'
        reserved.add(str(folder / name).lower())
        return name

# ---------- probing ----------
class Quiet:
    def debug(self, m): pass
    info = warning = error = debug

def codec(v):
    v = (v or '').lower()
    for k, n in (('avc', 'H.264'), ('h264', 'H.264'), ('hev', 'HEVC'), ('hvc', 'HEVC'), ('h265', 'HEVC'), ('vp9', 'VP9'), ('vp09', 'VP9'), ('av01', 'AV1'), ('vp8', 'VP8')):
        if v.startswith(k):
            return n
    return ''

CODEC_RANK = {'H.264': 5, 'HEVC': 4, '': 3, 'VP9': 2, 'AV1': 1, 'VP8': 0}

def playable(f):
    p = f.get('protocol') or ''
    return p in ('http', 'https') or p.startswith('m3u8')

def size_of(f, dur):
    return f.get('filesize') or f.get('filesize_approx') or (int(f['tbr'] * 125 * dur) if f.get('tbr') and dur else 0)

AUDIO_EXT = ('mp3', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'aiff', 'wma')

def qualities(info):
    dur = info.get('duration') or 0
    for f in info.get('formats') or []:       # some sites do not say that a sound file has no picture
        if f.get('vcodec') is None and str(f.get('ext')).lower() in AUDIO_EXT:
            f['vcodec'] = 'none'
    fmts = [f for f in info.get('formats') or [] if f.get('url') and not f.get('has_drm') and f.get('protocol') != 'mhtml' and f.get('ext') != 'mhtml']
    audio = [f for f in fmts if f.get('vcodec') == 'none' and f.get('acodec') != 'none']
    video = [f for f in fmts if f.get('vcodec') != 'none']
    def akey(f):
        return (f.get('language_preference') or -1, 'drc' not in str(f.get('format_id')), (f.get('audio_channels') or 2) <= 2,
                str(f.get('acodec') or '').startswith('mp4a'), not str(f.get('protocol')).startswith('m3u8'), f.get('abr') or f.get('tbr') or 0)
    # On its own, take the site's best sound; next to a picture, prefer what fits in an MP4.
    best_a = (max(audio, key=akey) if video else audio[-1]) if audio else None
    def vkey(f):
        return (CODEC_RANK[codec(f.get('vcodec'))], f.get('ext') == 'mp4', f.get('fps') or 0, f.get('protocol') in ('http', 'https'), f.get('tbr') or 0)
    groups = {}
    for f in video:
        w, h = f.get('width') or 0, f.get('height') or 0
        groups.setdefault(min(w, h) if w and h else h, []).append(f)
    out = []
    for res, fs in sorted(groups.items(), reverse=True):
        if not res and len(groups) > 1:
            continue
        v = max(fs, key=vkey)
        need_a = v.get('acodec') == 'none' and best_a
        pv = v if playable(v) else next((f for f in fs if playable(f)), None)
        if pv and pv.get('acodec') == 'none':       # a file with sound built in previews more smoothly
            pv = next((f for f in fs if playable(f) and f.get('acodec') not in (None, 'none')), pv)
        q = {'res': res, 'label': f'{res}p' if res else 'Original', 'fps': round(v.get('fps') or 0), 'codec': codec(v.get('vcodec')),
             'size': size_of(v, dur) + (size_of(best_a, dur) if need_a else 0),
             'fmt': str(v['format_id']) + (f"+{best_a['format_id']}" if need_a else '')}
        if pv:
            q['v'] = pv['url']
            q['headers'] = clean_headers({**(info.get('http_headers') or {}), **(pv.get('http_headers') or {})})
            if pv.get('acodec') == 'none' and best_a and playable(best_a):
                q['a'] = best_a['url']
        out.append(q)
    return out[:10], bool(best_a), (not video and bool(audio)), best_a

def pack_video(ydl, info, cookies, inline=False):
    qs, has_audio, audio_only, best_a = qualities(info)
    if not qs and not audio_only:
        if info.get('_has_drm') or any(f.get('has_drm') for f in info.get('formats') or []):
            raise ValueError('This video is DRM protected, so it cannot be downloaded.')
        return None
    pid = os.urandom(8).hex()
    path = os.path.join(SESSION, pid + '.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(ydl.sanitize_info(info), f)
    probes[pid] = {'info': path, 'cookies': cookies, 'time': time.time()}
    item = {'probe': pid, 'url': info.get('webpage_url') or info.get('original_url'), 'title': info.get('title') or 'Video',
            'thumb': info.get('thumbnail'), 'duration': info.get('duration'), 'by': info.get('uploader') or info.get('channel'),
            'site': info.get('extractor_key') or '', 'live': bool(info.get('is_live')), 'qualities': qs, 'audioOnly': audio_only}
    if len(info.get('formats') or []) <= 8:      # lets the popup spot files the page already showed
        item['urls'] = [f['url'] for f in info.get('formats') or [] if f.get('url')][:30]
    if audio_only:
        item.update(fmt=str(best_a['format_id']), size=size_of(best_a, info.get('duration') or 0))
        heard = best_a if playable(best_a) else next((f for f in info['formats'] if f.get('url') and playable(f)), None)
        if heard:
            item['preview'] = heard['url']
    if inline:      # one of several on a page: the page address would fetch them all, so use the file's own
        own = best_a if audio_only else next((f for f in reversed(info['formats']) if f.get('url') and f.get('acodec') != 'none' and playable(f)), None)
        if own:
            item['url'] = own['url']
    return item

def op_probe(m):
    import yt_dlp
    url = check_url(m['url'])
    cookies = cookie_file(m.get('cookies'))
    opts = {'quiet': True, 'no_warnings': True, 'logger': Quiet(), 'noplaylist': True, 'extract_flat': 'in_playlist', 'playlistend': 60,
            'socket_timeout': 15, 'skip_download': True, 'cachedir': str(BASE / 'cache'), 'retries': 2, 'extractor_retries': 1,
            'http_headers': clean_headers(m.get('headers'))}
    if cookies:
        opts['cookiefile'] = cookies
    with yt_dlp.YoutubeDL(opts) as ydl:
        try:
            info = ydl.extract_info(url, download=False)
        except Exception as e:
            return {'error': explain(e), 'login': bool(NEEDS_LOGIN.search(str(e)))}
        items = []
        if info.get('_type') in ('playlist', 'multi_video'):
            for e in info.get('entries') or []:
                if not e:
                    continue
                if e.get('formats'):
                    it = pack_video(ydl, e, cookies, inline=True)
                    if it:
                        items.append(it)
                elif e.get('url'):
                    th = e.get('thumbnails') or []
                    items.append({'url': e['url'], 'title': e.get('title') or e['url'], 'thumb': e.get('thumbnail') or (th[-1].get('url') if th else None),
                                  'duration': e.get('duration'), 'by': e.get('uploader') or e.get('channel')})
        else:
            it = pack_video(ydl, info, cookies)
            if it:
                items.append(it)
        if not items:
            return {'error': 'No downloadable video was found on this page.'}
        return {'items': items, 'generic': (info.get('extractor_key') or '') in ('Generic', 'HTML5MediaEmbed'), 'title': info.get('title')}

def op_gallery(m):
    url = check_url(m['url'])
    cmd = [PY, '-m', 'gallery_dl', '--config-ignore', '-j', '--range', '1-300']
    c = cookie_file(m.get('cookies'))
    if c:
        cmd += ['--cookies', c]
    try:
        r = subprocess.run(cmd + ['--', url], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=60, stdin=subprocess.DEVNULL, **QUIET)
    except subprocess.TimeoutExpired:
        return {'error': 'The deep scan took too long on this page.'}
    try:
        rows = json.loads(r.stdout or '[]')
    except ValueError:
        rows = []
    images = []
    for row in rows:
        if isinstance(row, list) and len(row) >= 3 and row[0] == 3 and str(row[1]).startswith('http'):
            meta = row[2] if isinstance(row[2], dict) else {}
            if str(meta.get('extension', '')).lower() in ('mp4', 'webm', 'm3u8', 'mov'):
                continue
            images.append({'url': row[1], 'w': meta.get('width') or 0, 'h': meta.get('height') or 0})
    if images:
        return {'images': images}
    err = r.stderr + json.dumps(rows)[:2000]
    if 'Unsupported URL' in err or 'NoExtractor' in err:
        return {'error': 'Deep scan does not cover this site. The images below are everything on the page.'}
    return {'error': 'Deep scan found nothing extra here.', 'login': bool(NEEDS_LOGIN.search(err))}

# ---------- downloading ----------
UNITS = {'': 1, 'K': 1024, 'M': 1024 ** 2, 'G': 1024 ** 3}
ARIA = re.compile(r'\[#\w+ ([\d.]+)([KMG]?)i?B/([\d.]+)([KMG]?)i?B.*?(?:DL:([\d.]+)([KMG]?)i?B)?(?: ETA:(\S+?))?\]')

def num(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return 0

def video_cmd(m, work, stem, probe):
    warp = m.get('warp', True)
    res = int(m.get('res') or 0)
    cmd = [PY, '-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--newline', '--progress', '--no-quiet', '--no-mtime', '--socket-timeout', '20',
           '--retries', '5', '--cache-dir', str(BASE / 'cache'), '-P', f'home:{OUT}', '-P', f'temp:{work}',
           '-o', stem.replace('%', '%%') + '.%(ext)s',
           '--progress-template', 'download:@P|%(progress.downloaded_bytes)s|%(progress.total_bytes,progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
           '--print', 'after_move:@F|%(filepath)s']
    named = m.get('fmt') if re.fullmatch(r'[\w.+\- ]{1,120}', m.get('fmt') or '') else None
    if m.get('keep'):         # already a sound file: save it exactly as the site has it
        cmd += ['-f', (named + '/' if named and probe else '') + 'ba/b']
    elif m.get('audio'):
        cmd += ['-f', 'ba[acodec^=mp4a]/ba/b', '-x', '--audio-format', 'm4a']
    else:
        cmd += ['-f', (named + '/' if named and probe else '') + 'bv*+ba/b', '-S', f"lang,res{f':{res}' if res else ''},vcodec:h264,fps,acodec:aac",
                '--merge-output-format', 'mp4']
    if warp:
        cmd += ['-N', '16']
        host = ''
        if probe:
            with open(probe['info'], encoding='utf-8') as f:
                fs = json.load(f).get('formats') or [{}]
            host = urlparse(fs[-1].get('url') or '').hostname or ''
        host = host or urlparse(m['url']).hostname or ''
        # YouTube throttles many connections (measured ~3x slower), so it keeps the native downloader.
        if shutil.which('aria2c') and not re.search(r'(^|\.)(googlevideo|youtube|youtu)\.', host + '.'):
            cmd += ['--downloader', 'http:aria2c', '--downloader-args', 'aria2c:-x16 -s16 -k1M --file-allocation=none --summary-interval=1 --console-log-level=warn']
    return cmd

def run_video(m, jid, probe, cookies):
    work = tempfile.mkdtemp(dir=TMP, prefix='job-')
    try:
        stem = unique_stem(OUT, safe_name(m.get('title')))
        cmd = video_cmd(m, work, stem, probe)
        if cookies:
            cmd += ['--cookies', cookies]
        if probe:
            cmd += ['--load-info-json', probe['info']]
        else:
            for k, v in clean_headers(m.get('headers')).items():
                cmd += ['--add-headers', f'{k}:{v}']
            cmd += ['--', check_url(m['url'])]
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True, encoding='utf-8', errors='replace', **ALONE)
        jobs[jid] = p
        if jid in cancelled:
            stop(p)
        final, err, last, part = None, '', 0, 0
        for line in p.stdout:
            line = line.strip()
            got = None
            if line.startswith('@P|'):
                _, d, t, s, e = (line.split('|') + [''] * 5)[:5]
                got = (num(d), num(t), num(s), num(e))
            elif line.startswith('@F|'):
                final = line[3:]
            elif line.startswith('ERROR:'):
                err = line
            elif 'Destination:' in line:
                part += 1
            elif re.match(r'\[(Merger|ExtractAudio|VideoRemuxer|FixupM3u8)\]', line):
                send({'job': jid, 'state': 'finishing'})
            else:
                a = ARIA.search(line)
                if a:
                    got = (float(a[1]) * UNITS[a[2]], float(a[3]) * UNITS[a[4]], num(a[5]) * UNITS[a[6] or ''], 0)
            if got and time.time() - last > .25:
                last = time.time()
                eta = got[3] or ((got[1] - got[0]) / got[2] if got[2] and got[1] > got[0] else 0)
                send({'job': jid, 'state': 'running', 'done': got[0], 'total': got[1], 'speed': got[2], 'eta': eta, 'part': part})
        p.wait()
        return final if p.returncode == 0 and final and os.path.exists(final) else None, err
    finally:
        for _ in range(10):         # Windows frees a stopped program's files a moment later
            shutil.rmtree(work, ignore_errors=True)
            if not os.path.exists(work):
                break
            time.sleep(.3)

def job_video(m):
    jid = m['job']
    probe = probes.get(m.get('probe'))
    cookies = cookie_file(m.get('cookies')) or (probe or {}).get('cookies')
    final, err = run_video(m, jid, probe, cookies)
    if not final and probe and jid not in cancelled:     # saved links may have expired: extract again
        send({'job': jid, 'state': 'retrying'})
        final, err = run_video(m, jid, None, cookies)
    if final:
        send({'job': jid, 'state': 'done', 'path': final, 'size': os.path.getsize(final)})
    elif jid in cancelled:
        send({'job': jid, 'state': 'cancelled'})
    else:
        send({'job': jid, 'state': 'failed', 'error': explain(err) or 'The download failed.', 'login': bool(NEEDS_LOGIN.search(err)) and not cookies})

def grab_image(sess, item, folder, headers):
    url = item['url']
    if url.startswith('data:image/'):
        head, _, body = url.partition(',')
        ctype = head[5:].split(';')[0]
        data = base64.b64decode(body) if ';base64' in head else unquote(body).encode()
        name = 'image'
    else:
        r = sess.get(check_url(url), headers=headers, timeout=30, impersonate='chrome')
        if r.status_code != 200:
            raise ValueError(f'HTTP {r.status_code}')
        data, ctype = r.content, (r.headers.get('content-type') or '').split(';')[0].strip().lower()
        if ctype.startswith('text/') or not data:
            raise ValueError('not an image')
        name = unquote(Path(urlparse(url).path).name)
    ext = {'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp', 'image/avif': '.avif', 'image/svg+xml': '.svg'}.get(ctype) or \
        (mimetypes.guess_extension(ctype) if ctype.startswith('image/') else None) or Path(name).suffix or '.jpg'
    stem = Path(name).stem if Path(name).suffix else name
    path = folder / (unique_stem(folder, safe_name(stem, 90)) + ext)
    path.write_bytes(data)
    return path, len(data)

def job_images(m):
    from curl_cffi import requests
    jid, items = m['job'], m['items'][:1000]
    folder = OUT
    if len(items) > 1:
        folder = OUT / unique_stem(OUT, safe_name(m.get('title'), 80))
    folder.mkdir(parents=True, exist_ok=True)
    headers, local = clean_headers(m.get('headers')), threading.local()
    def one(it):
        if jid in cancelled:
            return None
        if not hasattr(local, 's'):
            local.s = requests.Session()
        return grab_image(local.s, it, folder, headers)
    ok, bad, size, path = 0, 0, 0, None
    with ThreadPoolExecutor(12 if m.get('warp', True) else 3) as ex:
        for f in as_completed([ex.submit(one, i) for i in items]):
            try:
                r = f.result()
                if r:
                    ok, size, path = ok + 1, size + r[1], r[0]
            except Exception:
                bad += 1
            send({'job': jid, 'state': 'running', 'count': ok + bad, 'of': len(items)})
    if jid in cancelled:
        send({'job': jid, 'state': 'cancelled'})
    elif not ok:
        send({'job': jid, 'state': 'failed', 'error': 'The site refused these images.'})
    else:
        send({'job': jid, 'state': 'done', 'path': str(path if len(items) == 1 else folder), 'size': size, 'count': ok, 'of': len(items), 'missed': bad})

def stop(p):
    if WIN:
        subprocess.run(['taskkill', '/T', '/F', '/PID', str(p.pid)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **QUIET)
        return
    try:
        os.killpg(p.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass

def run_job(m, fn):
    jid = m['job']
    try:
        if jid in cancelled:
            return send({'job': jid, 'state': 'cancelled'})
        OUT.mkdir(parents=True, exist_ok=True)
        send({'job': jid, 'state': 'starting'})
        fn(m)
    except Exception as e:
        send({'job': jid, 'state': 'failed', 'error': explain(e)})
    finally:
        jobs.pop(jid, None)

# ---------- small ops ----------
def op_reveal(m):
    p = Path(m.get('path') or OUT).resolve()
    if p != OUT.resolve() and OUT.resolve() not in p.parents:
        return {'error': 'That file is outside the Xtrakt folder.'}
    if not p.exists():
        return {'error': 'That file was moved or deleted.'}
    whole = p == OUT.resolve() or m.get('open')
    if WIN:
        os.startfile(p) if whole else subprocess.Popen(f'explorer /select,"{p}"')      # Explorer needs this exact quoting
    else:
        subprocess.run(['open', str(p)] if whole else ['open', '-R', str(p)])
    return {'ok': True}

def op_update(m):
    uv = shutil.which('uv')
    if not uv:
        return {'error': 'uv is missing. Run the installer again.'}
    # Windows cannot replace compiled files while they are in use, so there only the engines themselves are updated.
    what = ['--no-deps', 'yt-dlp', 'yt-dlp-ejs', 'gallery-dl'] if WIN else ['yt-dlp[default,curl-cffi]', 'gallery-dl']
    r = subprocess.run([uv, 'pip', 'install', '-q', '-U', '--python', PY, *what], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=180, **QUIET,
                       env={**os.environ, 'UV_PYTHON_INSTALL_DIR': str(BASE / 'python'), 'UV_NO_CACHE': '1', 'UV_NO_CONFIG': '1'})
    return {'error': 'Update failed: ' + r.stderr[-200:]} if r.returncode else {'version': version(), 'restart': True}

def version():
    from importlib.metadata import version as v
    return v('yt-dlp')

def op_ping(m):
    return {'version': version(), 'aria2': bool(shutil.which('aria2c')), 'ffmpeg': bool(shutil.which('ffmpeg'))}

OPS = {'probe': op_probe, 'gallery': op_gallery, 'reveal': op_reveal, 'update': op_update, 'ping': op_ping}

def run_op(m):
    try:
        r = OPS[m['op']](m)
    except Exception as e:
        r = {'error': explain(e)}
    send({'id': m.get('id'), **r})

def main():
    global SESSION
    TMP.mkdir(parents=True, exist_ok=True)
    for old in TMP.iterdir():       # leftovers from a crash, two days old or more
        if time.time() - old.stat().st_mtime > 172800:
            shutil.rmtree(old, ignore_errors=True)
    SESSION = tempfile.mkdtemp(dir=TMP, prefix='run-')
    threading.Thread(target=lambda: __import__('yt_dlp'), daemon=True).start()   # warm up
    try:
        while (m := recv()) is not None:
            op = m.get('op')
            if op == 'download':
                job_pool.submit(run_job, m, job_video)
            elif op == 'images':
                job_pool.submit(run_job, m, job_images)
            elif op == 'cancel':
                cancelled.add(m['job'])
                if jobs.get(m['job']):
                    stop(jobs[m['job']])
            elif op in OPS:
                scan_pool.submit(run_op, m)
    finally:
        for j, p in list(jobs.items()):
            cancelled.add(j)
            stop(p)
        time.sleep(.3)
        shutil.rmtree(SESSION, ignore_errors=True)
        os._exit(0)

if __name__ == '__main__':
    main()

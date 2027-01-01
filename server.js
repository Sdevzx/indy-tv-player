const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const TARGET_ORIGIN = 'https://indy-anime.net';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// In-memory cache for resolved episode playerlinks (watchUrl -> { playerlink, updatedAt })
const playerlinkCache = new Map();

// Server-side watch history file
const DATA_DIR = path.join(__dirname, 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

function readHistoryMap() {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return {};
    const raw = fs.readFileSync(HISTORY_FILE, 'utf8');
    return raw ? JSON.parse(raw) : {};
  } catch (err) {
    console.error('[HISTORY] Read error:', err.message);
    return {};
  }
}

function writeHistoryMap(map) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(map, null, 2), 'utf8');
  } catch (err) {
    console.error('[HISTORY] Write error:', err.message);
  }
}

// Cosmetic filters (supports uBlock-style "##selector" or plain CSS selector)
const COSMETIC_FILTERS = [
  '##.mb-no-p.bg-none.container.a_head',
  '##.a_head',
  '###head_ass',
  '##.ads_bottom',
  '###adsR',
  '##.ads_l_float',
  '##.ads_r_float',
  '##.watch-bnn',
  '##[id*="randBads"]',
];

function getCosmeticSelectors() {
  return COSMETIC_FILTERS.map((rule) => rule.replace(/^##/, '').trim()).filter(Boolean);
}

const ALLOWED_HOSTS = ['indy-anime.net', 'anime-you.com'];

function isAllowedHost(hostname) {
  return ALLOWED_HOSTS.some((h) => hostname === h || hostname.endsWith('.' + h));
}

function isAllowedTargetUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && isAllowedHost(u.hostname);
  } catch {
    return false;
  }
}

async function fetchText(url, referer = TARGET_ORIGIN + '/') {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Referer: referer,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    },
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return { html: await res.text(), finalUrl: res.url };
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#39;/g, "'");
}

function parseSeriesPage(html, pageUrl) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : 'Anime Series';
  const seriesTitle = rawTitle.replace(/\s*[-|–]\s*(?:ANIMEiNDY|ANIME-?YOU).*$/i, '').trim();
  let siteName = 'indy-anime.net';
  try {
    siteName = new URL(pageUrl).hostname.replace(/^www\./, '');
  } catch {}

  // Extract <ul id="MVP" ...>...</ul>
  const ulMatch = html.match(/<ul[^>]*\bid=["']MVP["'][^>]*>([\s\S]*?)<\/ul>/i);
  if (!ulMatch) {
    return { seriesTitle, siteName, pageUrl, episodes: [], hasMVP: false };
  }

  const ulInner = ulMatch[1];
  const episodes = [];
  const liRegex = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let liMatch;

  while ((liMatch = liRegex.exec(ulInner)) !== null) {
    const liHtml = liMatch[1];
    const aMatch = liHtml.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    if (!aMatch) continue;

    const attrs = aMatch[1];
    const aInner = aMatch[2];

    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
    if (!hrefMatch) continue;

    const url = new URL(decodeHtmlEntities(hrefMatch[1]), pageUrl).toString();
    const classMatch = attrs.match(/\bclass=["']([^"']*)["']/i);
    const classes = classMatch ? classMatch[1] : '';
    const isLasted = /\blasted\b/i.test(classes);

    const aTitleMatch = attrs.match(/\btitle=["']([^"']*)["']/i);
    const epNumMatch = aInner.match(/<span[^>]*\bep-num\b[^>]*>([\s\S]*?)<\/span>/i);
    const epNumText = epNumMatch ? epNumMatch[1].replace(/<[^>]+>/g, '').trim() : '';

    episodes.push({
      index: episodes.length,
      epNum: epNumText || String(episodes.length + 1),
      title: aTitleMatch ? decodeHtmlEntities(aTitleMatch[1].trim()) : `ตอนที่ ${epNumText || episodes.length + 1}`,
      url,
      isLasted,
    });
  }

  return {
    seriesTitle,
    siteName,
    pageUrl,
    hasMVP: episodes.length > 0,
    episodes,
  };
}

function extractMediaLink(html) {
  const plMatch = html.match(/var\s+playerlink\s*=\s*["']([^"']+)["']/);
  if (plMatch) return plMatch[1];

  const sourceMatch =
    html.match(/<source[^>]*\bsrc=["']([^"']+\.m3u8[^"']*)["']/i) ||
    html.match(/<source[^>]*\btype=["']application\/x-mpegURL["'][^>]*\bsrc=["']([^"']+)["']/i) ||
    html.match(/<source[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']application\/x-mpegURL["']/i);
  if (sourceMatch) return decodeHtmlEntities(sourceMatch[1]);

  return null;
}

async function resolvePlayerlink(watchUrl) {
  const cached = playerlinkCache.get(watchUrl);
  if (cached) {
    console.log('[RESOLVE] Cache hit:', watchUrl, '->', cached.playerlink);
    return cached.playerlink;
  }

  let refererOrigin = TARGET_ORIGIN + '/';
  try {
    refererOrigin = new URL(watchUrl).origin + '/';
  } catch {}

  console.log('[RESOLVE] Fetching watchUrl:', watchUrl);
  const { html: watchHtml } = await fetchText(watchUrl, refererOrigin);

  // 1) Check if playerlink or <source> is directly inside watchHtml
  const direct = extractMediaLink(watchHtml);
  if (direct) {
    console.log('[RESOLVE] Found direct media link:', direct);
    playerlinkCache.set(watchUrl, { playerlink: direct, updatedAt: Date.now() });
    return direct;
  }

  // 2) Otherwise extract <iframe id="indyiframe" src="..."> and fetch it
  const iframeMatch =
    watchHtml.match(/<iframe[^>]*\bid=["']indyiframe["'][^>]*\bsrc=["']([^"']+)["']/i) ||
    watchHtml.match(/<iframe[^>]*\bsrc=["']([^"']*team-indy\.net\/embed\/[^"']+)["']/i);

  if (!iframeMatch) {
    console.error('[RESOLVE] Missing indyiframe/media link on:', watchUrl);
    throw new Error('ไม่พบ indyiframe หรือลิงก์วิดีโอในหน้านี้');
  }

  const embedUrl = decodeHtmlEntities(iframeMatch[1]);
  console.log('[RESOLVE] Found indyiframe src:', embedUrl);
  const { html: embedHtml } = await fetchText(embedUrl, watchUrl);

  const playerlink = extractMediaLink(embedHtml);
  if (!playerlink) {
    console.error('[RESOLVE] Missing playerlink/<source> in embed:', embedUrl);
    throw new Error('ไม่พบ playerlink หรือ <source> ใน embed');
  }

  console.log('[RESOLVE] Extracted media link:', playerlink);
  playerlinkCache.set(watchUrl, { playerlink, updatedAt: Date.now() });
  return playerlink;
}

function buildInjectedBridgeScript(originalUrl) {
  const selectors = getCosmeticSelectors();
  return `
<script>
(function () {
  var CURRENT_URL = ${JSON.stringify(originalUrl)};
  var BLOCK_SELECTORS = ${JSON.stringify(selectors)};

  function bridgeLog(msg, data) {
    try {
      console.log('[BRIDGE]', msg, data || '');
      window.parent.postMessage({ type: 'indy-debug', source: 'BRIDGE', msg: msg, data: data || null }, '*');
    } catch (e) {}
  }

  bridgeLog('Script initialized', { CURRENT_URL: CURRENT_URL, readyState: document.readyState });

  window.addEventListener('error', function (ev) {
    bridgeLog('Window error in iframe', { message: ev.message, filename: ev.filename, lineno: ev.lineno });
  });

  function applyCosmeticFilters() {
    if (!BLOCK_SELECTORS.length) return;
    try {
      var found = document.querySelectorAll(BLOCK_SELECTORS.join(','));
      if (found.length > 0) {
        bridgeLog('Cosmetic filter removed elements', { count: found.length });
      }
      found.forEach(function (el) {
        el.remove();
      });
    } catch (e) {
      bridgeLog('Cosmetic filter error', { error: e.message });
    }
  }

  function isAllowedHostInBridge(hostname) {
    return hostname === 'indy-anime.net' || hostname.endsWith('.indy-anime.net') ||
           hostname === 'anime-you.com' || hostname.endsWith('.anime-you.com');
  }

  function reportNav() {
    applyCosmeticFilters();
    var hasMVP = !!document.getElementById('MVP');
    var lowerUrl = CURRENT_URL.toLowerCase();
    var isWatchPage = !!document.getElementById('indyiframe') || lowerUrl.indexOf('/watch/') !== -1 || lowerUrl.indexOf('/ep/') !== -1;
    var seriesLinkEl = document.querySelector('.nvs.nvsc a[href]');
    var seriesUrl = seriesLinkEl ? new URL(seriesLinkEl.getAttribute('href'), CURRENT_URL).toString() : null;
    var titleEl = document.querySelector('h1') || document.querySelector('title');
    var title = titleEl ? titleEl.textContent.trim() : document.title;
    var payload = {
      type: 'indy-nav',
      url: CURRENT_URL,
      title: title,
      hasMVP: hasMVP,
      isWatchPage: isWatchPage,
      seriesUrl: seriesUrl
    };
    bridgeLog('Sending indy-nav', payload);
    try {
      window.parent.postMessage(payload, '*');
    } catch (e) {
      bridgeLog('postMessage failed', { error: e.message });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', reportNav);
  } else {
    reportNav();
  }

  if (typeof MutationObserver !== 'undefined' && BLOCK_SELECTORS.length) {
    new MutationObserver(applyCosmeticFilters).observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  }

  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a') : null;
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    try {
      var resolved = new URL(href, CURRENT_URL);
      if (isAllowedHostInBridge(resolved.hostname)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        var nextProxyUrl = window.location.origin + '/proxy?url=' + encodeURIComponent(resolved.toString());
        bridgeLog('Intercepted link click -> /proxy', { to: resolved.toString(), nextProxyUrl: nextProxyUrl });
        window.location.href = nextProxyUrl;
      } else {
        bridgeLog('External link click (not proxied)', { to: resolved.toString() });
      }
    } catch (err) {
      bridgeLog('Link click parse error', { href: href, error: err.message });
    }
  }, true);

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.action) return;
    try {
      var resolved = new URL(form.action, CURRENT_URL);
      if (isAllowedHostInBridge(resolved.hostname)) {
        var method = (form.method || 'GET').toUpperCase();
        if (method === 'GET') {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          var data = new FormData(form);
          for (var pair of data.entries()) {
            resolved.searchParams.set(pair[0], pair[1]);
          }
          var nextFormProxyUrl = window.location.origin + '/proxy?url=' + encodeURIComponent(resolved.toString());
          bridgeLog('Intercepted form submit -> /proxy', { to: resolved.toString(), nextFormProxyUrl: nextFormProxyUrl });
          window.location.href = nextFormProxyUrl;
        }
      }
    } catch (err) {}
  }, true);
})();
</script>`;
}

async function handleProxy(reqUrl, res) {
  const target = reqUrl.searchParams.get('url') || TARGET_ORIGIN + '/';
  if (!isAllowedTargetUrl(target)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Invalid or disallowed target URL');
    return;
  }

  try {
    const targetOrigin = new URL(target).origin;
    const { html, finalUrl } = await fetchText(target, targetOrigin + '/');
    const finalOrigin = new URL(finalUrl).origin;
    const baseTag = `<base href="${finalOrigin}/">`;
    const selectors = getCosmeticSelectors();
    const filterStyle = selectors.length
      ? `<style id="indy-cosmetic-filter">${selectors.join(', ')} { display: none !important; visibility: hidden !important; }</style>`
      : '';
    const bridgeScript = buildInjectedBridgeScript(finalUrl);

    let modified = html;
    if (/<head[^>]*>/i.test(modified)) {
      modified = modified.replace(/<head[^>]*>/i, (m) => `${m}\n${baseTag}\n${filterStyle}`);
    } else {
      modified = `${baseTag}\n${filterStyle}\n${modified}`;
    }

    if (/<\/body>/i.test(modified)) {
      modified = modified.replace(/<\/body>/i, `${bridgeScript}\n</body>`);
    } else {
      modified = `${modified}\n${bridgeScript}`;
    }

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(modified);
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<h3>ไม่สามารถโหลดหน้าเว็บได้</h3><pre>${err.message}</pre>`);
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const PUBLIC_DIR = path.join(__dirname, 'public');

function serveStatic(reqPath, res) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const fullPath = path.join(PUBLIC_DIR, path.normalize(safePath));
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const mime =
      ext === '.html'
        ? 'text/html; charset=utf-8'
        : ext === '.js'
          ? 'application/javascript; charset=utf-8'
          : ext === '.css'
            ? 'text/css; charset=utf-8'
            : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  console.log(`[REQ] ${req.method} ${reqUrl.pathname}${reqUrl.search}`);

  if (reqUrl.pathname === '/proxy') {
    return handleProxy(reqUrl, res);
  }

  if (reqUrl.pathname === '/api/series' && req.method === 'GET') {
    const target = reqUrl.searchParams.get('url');
    if (!target || !isAllowedTargetUrl(target)) {
      console.warn('[API /series] Invalid URL:', target);
      return sendJson(res, 400, { error: 'Invalid series URL' });
    }
    try {
      const targetOrigin = new URL(target).origin;
      const { html, finalUrl } = await fetchText(target, targetOrigin + '/');
      const data = parseSeriesPage(html, finalUrl);
      console.log(`[API /series] Parsed ${finalUrl} -> hasMVP=${data.hasMVP}, episodes=${data.episodes.length}`);
      return sendJson(res, 200, data);
    } catch (err) {
      console.error('[API /series] Error:', err.message);
      return sendJson(res, 502, { error: err.message });
    }
  }

  if (reqUrl.pathname === '/api/resolve-batch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const urls = Array.isArray(body.urls) ? body.urls.slice(0, 10) : [];
      const results = await Promise.all(
        urls.map(async (u) => {
          if (!isAllowedTargetUrl(u)) {
            return { url: u, playerlink: null, error: 'Invalid URL' };
          }
          try {
            const playerlink = await resolvePlayerlink(u);
            return { url: u, playerlink, error: null };
          } catch (err) {
            return { url: u, playerlink: null, error: err.message };
          }
        })
      );
      return sendJson(res, 200, { results });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (reqUrl.pathname === '/api/history') {
    if (req.method === 'GET') {
      const map = readHistoryMap();
      const seriesUrl = reqUrl.searchParams.get('seriesUrl');
      if (seriesUrl) {
        return sendJson(res, 200, { item: map[seriesUrl] || null });
      }
      const items = Object.values(map).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return sendJson(res, 200, { items });
    }

    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!body.seriesUrl) {
          return sendJson(res, 400, { error: 'seriesUrl is required' });
        }
        const map = readHistoryMap();
        const prev = map[body.seriesUrl] || {};
        let derivedSite = prev.siteName || 'indy-anime.net';
        try {
          derivedSite = new URL(body.seriesUrl).hostname.replace(/^www\./, '');
        } catch {}
        map[body.seriesUrl] = {
          seriesUrl: body.seriesUrl,
          siteName: body.siteName || derivedSite,
          seriesTitle: body.seriesTitle || prev.seriesTitle || 'Anime Series',
          epIndex: typeof body.epIndex === 'number' ? body.epIndex : (prev.epIndex || 0),
          epNum: body.epNum || prev.epNum || '1',
          epUrl: body.epUrl || prev.epUrl || '',
          totalEps: typeof body.totalEps === 'number' ? body.totalEps : (prev.totalEps || 0),
          positionSec: typeof body.positionSec === 'number' ? Math.max(0, Math.floor(body.positionSec)) : (prev.positionSec || 0),
          durationSec: typeof body.durationSec === 'number' ? Math.max(0, Math.floor(body.durationSec)) : (prev.durationSec || 0),
          updatedAt: Date.now(),
        };
        writeHistoryMap(map);
        return sendJson(res, 200, { ok: true, item: map[body.seriesUrl] });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (req.method === 'DELETE') {
      const seriesUrl = reqUrl.searchParams.get('seriesUrl');
      const map = readHistoryMap();
      if (seriesUrl && map[seriesUrl]) {
        delete map[seriesUrl];
        writeHistoryMap(map);
      }
      return sendJson(res, 200, { ok: true });
    }
  }

  return serveStatic(reqUrl.pathname, res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\nIndy TV Player running!`);
  console.log(`- Local:   http://localhost:${PORT}/`);
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        console.log(`- Network (for TV): http://${net.address}:${PORT}/`);
      }
    }
  }
});

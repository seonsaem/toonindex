import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createCommunityDatabase } from './db-store.mjs';

const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'covers', 'cache');
const SYNCED_DB_FILE = path.join(ROOT, 'data', 'synced-db.json');

const PORT = Number(process.env.PORT) || 4173;
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const STRICT_YOUTH_PROTECTION = process.env.STRICT_YOUTH_PROTECTION === '1';
const ADMIN_TOKEN = String(process.env.ADMIN_TOKEN || '').trim();
const CONTACT_EMAIL = String(process.env.CONTACT_EMAIL || 'support@toonindex.kr').trim();
const ALERT_WEBHOOK_URL = String(process.env.ALERT_WEBHOOK_URL || '').trim();
const MAX_COVER_CACHE_BYTES =
  Math.max(50, Number(process.env.MAX_COVER_CACHE_MB) || 350) * 1024 * 1024;

const AFFILIATE_PARTNERS = {
  ridi: String(process.env.RIDI_PARTNER_ID || '').trim(),
  kyobo: String(process.env.KYOBO_PARTNER_ID || '').trim()
};

const PORTONE_STORE_ID = String(process.env.PORTONE_STORE_ID || '').trim();
const PORTONE_CHANNEL_KEY = String(process.env.PORTONE_CHANNEL_KEY || '').trim();
const PORTONE_API_SECRET = String(process.env.PORTONE_API_SECRET || '').trim();

const communityDb = createCommunityDatabase(ROOT);

const PUBLIC_STATIC_FILES = new Set([
  '/index.html',
  '/styles.css',
  '/analytics.js',
  '/adult-auth.js',
  '/app.js',
  '/taste-receipt.js',
  '/data.js',
  '/sw.js',
  '/manifest.json',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/og-cover.png',
  '/robots.txt',
  '/sitemap.xml',
  '/rss.xml'
]);

const ALLOWED_COVER_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.svg']);
const COMPRESSIBLE_EXTENSIONS = new Set([
  '.html',
  '.css',
  '.js',
  '.json',
  '.svg',
  '.xml',
  '.txt'
]);

const ALLOWED_UPSTREAM_HOSTS = [
  '.pstatic.net',
  '.naver.com',
  '.kakao.com',
  '.kakaocdn.net',
  '.kakaopagecdn.com',
  '.ridibooks.com',
  '.ridicdn.net',
  '.lezhin.com',
  '.bomtoon.com',
  '.balcony.studio',
  '.mrblue.com',
  '.toomics.com',
  '.toptoon.com'
];

function isAllowedUpstreamUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_UPSTREAM_HOSTS.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    );
  } catch {
    return false;
  }
}

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// SEO 및 동적 OG 미리보기용 경량 작품 인덱스
let seoCatalogMap = new Map();
let seoTagsByWebtoonId = new Map();
let seoGeneralIds = [];
let cachedIndexHtmlTemplate = '';

const SERVER_TASTE_PERSONAS = [
  { combo: [1, 2], title: '인생 2회차 만렙 설계자', rarity: '상위 2.4%' },
  { combo: [6, 7], title: '북부대공 눈물 수집가', rarity: '상위 1.9%' },
  { combo: [6, 8], title: '선결혼 후연애 계약 공증인', rarity: '상위 3.1%' },
  { combo: [3, 10], title: '심야 복선 해부학자', rarity: '상위 1.7%' },
  { combo: [2, 9], title: '노브레이크 참교육 집행관', rarity: '상위 2.6%' },
  { combo: [1, 11], title: '제국 독점 상단 대주주', rarity: '상위 2.2%' },
  { primary: 4, title: '강호 은거 천마 감식가', rarity: '상위 2.8%' },
  { primary: 5, title: 'SS급 게이트 단독 공략자', rarity: '상위 3.4%' },
  { primary: 6, title: '황실 회귀록 수석 사관', rarity: '상위 2.9%' },
  { primary: 7, title: '집착 서사 농도 측정가', rarity: '상위 2.3%' },
  { primary: 15, title: '서사 과몰입 관계성 장인', rarity: '상위 2.1%' },
  { primary: 10, title: '아포칼립스 생존 설계자', rarity: '상위 2.5%' },
  { primary: 12, title: '무해한 도파민 채집가', rarity: '상위 4.1%' },
  { primary: 13, title: '설렘 과부하 텐션 감별사', rarity: '상위 3.5%' },
  { primary: 14, title: '인생 서사 정주행 기록자', rarity: '상위 3.2%' },
  { primary: 16, title: '교실 창가 청춘 아키비스트', rarity: '상위 3.8%' }
];

const SERVER_DEFAULT_PERSONA = {
  title: '9대 플랫폼 올라운더 미식가',
  rarity: '상위 1.5%'
};

function resolveServerTastePersona(topTagIds) {
  const topSet = new Set(topTagIds.slice(0, 3));
  for (const rule of SERVER_TASTE_PERSONAS) {
    if (rule.combo && rule.combo.every((id) => topSet.has(id))) {
      return rule;
    }
  }
  const firstId = topTagIds[0];
  for (const rule of SERVER_TASTE_PERSONAS) {
    if (rule.primary && rule.primary === firstId) {
      return rule;
    }
  }
  return SERVER_DEFAULT_PERSONA;
}

async function reloadSeoCatalog() {
  try {
    if (existsSync(SYNCED_DB_FILE)) {
      const raw = await fs.readFile(SYNCED_DB_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      const nextMap = new Map();
      const nextTagMap = new Map();
      const nextGeneralIds = [];
      for (const w of parsed.webtoons || []) {
        const isAdult = Boolean(w.is_adult || w.age_rating === '19세 이용가');
        const wid = Number(w.id);
        nextMap.set(wid, {
          id: wid,
          title: w.title || '',
          author_story: w.author_story || '',
          summary: w.summary || '',
          thumbnail_url: w.thumbnail_url || '',
          is_adult: isAdult
        });
        nextTagMap.set(wid, []);
        if (!isAdult) nextGeneralIds.push(wid);
      }
      for (const wt of parsed.webtoon_tags || []) {
        const wid = Number(wt.webtoon_id);
        const tid = Number(wt.tag_id);
        const list = nextTagMap.get(wid);
        if (list && tid) list.push(tid);
      }
      seoCatalogMap = nextMap;
      seoTagsByWebtoonId = nextTagMap;
      seoGeneralIds = nextGeneralIds;
    }
    const indexPath = path.join(ROOT, 'index.html');
    if (existsSync(indexPath)) {
      cachedIndexHtmlTemplate = await fs.readFile(indexPath, 'utf8');
    }
  } catch {
    // ignore startup parse errors
  }
}

// 정적 파일 인메모리 압축 캐시 (mtimeMs 기준 자동 무효화)
const staticCompressionCache = new Map();

async function sendCompressedResponse(req, res, statusCode, contentType, rawBuffer, extraHeaders = {}) {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const headers = {
    'Content-Type': contentType,
    Vary: 'Accept-Encoding',
    ...extraHeaders
  };

  if (rawBuffer.length < 1024) {
    res.writeHead(statusCode, headers);
    res.end(rawBuffer);
    return;
  }

  if (acceptEncoding.includes('br')) {
    const brBuf = await brotliCompressAsync(rawBuffer, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
    });
    res.writeHead(statusCode, { ...headers, 'Content-Encoding': 'br' });
    res.end(brBuf);
    return;
  }

  if (acceptEncoding.includes('gzip')) {
    const gzBuf = await gzipAsync(rawBuffer, { level: 6 });
    res.writeHead(statusCode, { ...headers, 'Content-Encoding': 'gzip' });
    res.end(gzBuf);
    return;
  }

  res.writeHead(statusCode, headers);
  res.end(rawBuffer);
}

// 표지 이미지 디스크 캐시 LRU 용량 정리기
async function pruneCoverCacheIfNeeded() {
  try {
    if (!existsSync(CACHE_DIR)) return;
    const names = await fs.readdir(CACHE_DIR);
    if (names.length === 0) return;

    let totalBytes = 0;
    const entries = [];
    for (const name of names) {
      const fullPath = path.join(CACHE_DIR, name);
      try {
        const st = await fs.stat(fullPath);
        if (st.isFile()) {
          totalBytes += st.size;
          entries.push({ fullPath, size: st.size, mtimeMs: st.mtimeMs });
        }
      } catch {
        // ignore
      }
    }

    if (totalBytes <= MAX_COVER_CACHE_BYTES) return;

    const targetBytes = Math.floor(MAX_COVER_CACHE_BYTES * 0.8);
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of entries) {
      if (totalBytes <= targetBytes) break;
      await fs.unlink(item.fullPath).catch(() => {});
      totalBytes -= item.size;
    }
  } catch {
    // ignore cache sweep error
  }
}

const rateLimitMap = new Map();
const FORBIDDEN_PATTERNS = [
  /시발/i,
  /씨발/i,
  /병신/i,
  /개새끼/i,
  /미친놈/i,
  /카지노/i,
  /바카라/i,
  /토토사이트/i
];

setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [key, ts] of rateLimitMap.entries()) {
    if (ts < cutoff) rateLimitMap.delete(key);
  }
}, 5 * 60 * 1000).unref();

setInterval(() => {
  pruneCoverCacheIfNeeded();
}, 6 * 60 * 60 * 1000).unref();

function getClientIp(req) {
  if (TRUST_PROXY) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
  }
  return req.socket?.remoteAddress || 'local';
}

function getBaseOrigin(req) {
  const configured = String(process.env.SITE_ORIGIN || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = TRUST_PROXY
    ? String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim()
    : 'http';
  const host = String(req.headers.host || `localhost:${PORT}`);
  return `${proto}://${host}`;
}

function checkRateLimit(req, actionKey, cooldownMs) {
  const ip = getClientIp(req);
  const key = `${ip}:${actionKey}`;
  const now = Date.now();
  const last = rateLimitMap.get(key) || 0;
  if (now - last < cooldownMs) {
    return false;
  }
  rateLimitMap.set(key, now);
  return true;
}

function hasForbiddenText(text) {
  const str = String(text || '');
  return FORBIDDEN_PATTERNS.some((rx) => rx.test(str));
}

async function notifyAlertWebhook(message) {
  if (!ALERT_WEBHOOK_URL) return;
  try {
    await fetch(ALERT_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: message, text: message })
    });
  } catch {
    // ignore webhook errors
  }
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function cleanSynopsis(rawText) {
  if (!rawText) return '';
  return rawText
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/[—–]/g, '-')
    .trim();
}

function mapAgeRating(ageType) {
  if (ageType === 'RATE_18') return '19세 이용가';
  if (ageType === 'RATE_15') return '15세 이용가';
  if (ageType === 'RATE_12') return '12세 이용가';
  return '전체 이용가';
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e5) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, obj) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

async function handleCommunityApi(req, parsedUrl, res) {
  if (req.method === 'GET' && parsedUrl.pathname === '/api/community') {
    const snapshot = communityDb.getCommunitySnapshot();
    const buf = Buffer.from(JSON.stringify(snapshot), 'utf8');
    await sendCompressedResponse(req, res, 200, 'application/json; charset=utf-8', buf, {
      'Cache-Control': 'no-cache'
    });
    return;
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/api/reviews') {
    if (!checkRateLimit(req, 'post_review', 5000)) {
      sendJson(res, 429, { error: '도배 방지를 위해 잠시 후 다시 작성해 주세요.' });
      return;
    }

    const body = await readRequestBody(req);
    const nickname = String(body.user_nickname || '익명').trim().slice(0, 24) || '익명';
    const comment = String(body.comment || '').trim().slice(0, 300);
    const webtoon_id = Number(body.webtoon_id);

    if (!comment || !webtoon_id) {
      sendJson(res, 400, { error: '한줄평 내용을 입력해 주세요.' });
      return;
    }

    if (hasForbiddenText(nickname) || hasForbiddenText(comment)) {
      sendJson(res, 400, { error: '부적절한 표현이나 광고 키워드가 포함되어 있습니다.' });
      return;
    }

    const rating = Math.min(5.0, Math.max(1.0, Number(body.rating) || 5.0));
    const created = communityDb.createReview({
      user_nickname: nickname,
      webtoon_id,
      rating,
      comment,
      is_spoiler: Boolean(body.is_spoiler)
    });

    sendJson(res, 200, {
      ok: true,
      review: created.review,
      author_token: created.author_token
    });
    return;
  }

  if (req.method === 'DELETE' && parsedUrl.pathname === '/api/reviews') {
    const reviewId = Number(parsedUrl.searchParams.get('id'));
    const suppliedToken = String(req.headers['x-review-token'] || '').trim();
    const suppliedAdmin = String(req.headers['x-admin-token'] || '').trim();
    const isAdmin = Boolean(ADMIN_TOKEN && suppliedAdmin && suppliedAdmin === ADMIN_TOKEN);

    const outcome = communityDb.deleteReview(reviewId, suppliedToken, isAdmin);
    if (outcome.status !== 200) {
      sendJson(res, outcome.status, { error: outcome.error });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/api/reviews/report') {
    if (!checkRateLimit(req, 'report_review', 2000)) {
      sendJson(res, 429, { error: '잠시 후 다시 시도해 주세요.' });
      return;
    }
    const body = await readRequestBody(req);
    const reviewId = Number(body.review_id);
    if (!reviewId) {
      sendJson(res, 400, { error: '신고할 한줄평 정보가 올바르지 않습니다.' });
      return;
    }
    const outcome = communityDb.reportReview(reviewId, getClientIp(req), body.reason);
    if (outcome.status !== 200) {
      sendJson(res, outcome.status, { error: outcome.error });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      report_count: outcome.report_count,
      is_blinded: outcome.is_blinded
    });
    return;
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/api/reviews/like') {
    if (!checkRateLimit(req, 'like_review', 400)) {
      sendJson(res, 429, { error: '너무 빠른 요청입니다.' });
      return;
    }
    const body = await readRequestBody(req);
    const reviewId = Number(body.review_id);
    if (reviewId) {
      communityDb.toggleReviewLike(reviewId, Number(body.delta));
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/api/tags') {
    if (!checkRateLimit(req, 'vote_tag', 800)) {
      sendJson(res, 429, { error: '너무 빠른 요청입니다.' });
      return;
    }
    const body = await readRequestBody(req);
    const webtoon_id = Number(body.webtoon_id);
    const tag_id = Number(body.tag_id);
    if (webtoon_id && tag_id) {
      const added = communityDb.toggleTagVote(webtoon_id, tag_id);
      sendJson(res, 200, { ok: true, added });
      return;
    }
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/api/library-backup') {
    if (!checkRateLimit(req, 'backup_write', 1500)) {
      sendJson(res, 429, { error: '잠시 후 다시 시도해 주세요.' });
      return;
    }
    const body = await readRequestBody(req);
    const userLibrary = Array.isArray(body.user_library) ? body.user_library.slice(0, 500) : [];
    const customCode = String(body.code || '').trim().toUpperCase();
    const saved = communityDb.saveLibraryBackup(customCode, userLibrary);
    sendJson(res, 200, { ok: true, ...saved });
    return;
  }

  if (req.method === 'GET' && parsedUrl.pathname === '/api/library-backup') {
    if (!checkRateLimit(req, 'backup_read', 1200)) {
      sendJson(res, 429, { error: '요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요.' });
      return;
    }
    const code = String(parsedUrl.searchParams.get('code') || '').trim().toUpperCase();
    const entry = communityDb.getLibraryBackup(code);
    if (!entry) {
      sendJson(res, 404, { error: '해당 백업 코드를 찾을 수 없습니다.' });
      return;
    }
    sendJson(res, 200, { ok: true, ...entry });
    return;
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/api/stats/outlink') {
    const body = await readRequestBody(req);
    const webtoonId = Number(body.webtoon_id);
    const platform = String(body.platform || '').trim().slice(0, 32).toUpperCase();
    if (webtoonId && platform) {
      communityDb.trackOutlinkClick(webtoonId, platform);
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && parsedUrl.pathname === '/api/stats/outlink') {
    sendJson(res, 200, { ok: true, items: communityDb.getTopOutlinkStats() });
    return;
  }

  sendJson(res, 400, { error: 'Invalid community API call' });
}

function isGenericPlaceholderCover(url) {
  return !url || url.includes('shared/ogImage') || url.includes('default_thumb');
}

function ensureKakaoExt(rawUrl, defaultExt = '.webp') {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase().endsWith('kakaopagecdn.com')) {
      if (!/\.(jpg|jpeg|png|webp)$/i.test(parsed.pathname)) {
        parsed.pathname = `${parsed.pathname}${defaultExt}`;
        return parsed.toString();
      }
    }
  } catch {
    // ignore malformed URL
  }
  return rawUrl;
}

async function handleCoverProxy(reqUrl, res) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const rawImgUrl = reqUrl.searchParams.get('url') || '';
  const kwPageUrl = reqUrl.searchParams.get('kwUrl') || '';
  const kwIdParam = reqUrl.searchParams.get('kwId') || '';
  const fallbackUrl = reqUrl.searchParams.get('fallback') || '';
  const kwId =
    (/^\d+$/.test(kwIdParam) ? kwIdParam : '') ||
    (kwPageUrl.match(/\/(\d+)(?:$|\?)/)?.[1] || '');

  if (
    (rawImgUrl && !isAllowedUpstreamUrl(rawImgUrl)) ||
    (kwPageUrl && !isAllowedUpstreamUrl(kwPageUrl)) ||
    (fallbackUrl && !isAllowedUpstreamUrl(fallbackUrl))
  ) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Disallowed upstream host');
    return;
  }

  const seed = (kwId ? `kw:${kwId}` : '') || rawImgUrl || kwPageUrl || fallbackUrl;
  if (!seed) {
    res.writeHead(404);
    res.end('Cover URL Missing');
    return;
  }

  const cacheKey = crypto.createHash('sha1').update(seed).digest('hex');
  const cachedFile = path.join(CACHE_DIR, `${cacheKey}.jpg`);

  if (existsSync(cachedFile)) {
    const buf = await fs.readFile(cachedFile);
    if (buf.length !== 6638 && buf.length > 500) {
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'public, max-age=604800'
      });
      res.end(buf);
      return;
    }
  }

  let targetImgUrl = '';

  if (kwId && /^\d+$/.test(kwId)) {
    try {
      const decRes = await fetch(
        `https://gateway-kw.kakao.com/decorator/v2/decorator/contents/${encodeURIComponent(kwId)}`,
        {
          headers: {
            'User-Agent': USER_AGENT,
            'Accept-Language': 'ko'
          }
        }
      );
      if (decRes.ok) {
        const decJson = await decRes.json();
        const rawDecCover =
          decJson?.data?.sharingThumbnailImage || decJson?.data?.thumbnailImage || '';
        const candidate = ensureKakaoExt(rawDecCover, '.jpg');
        if (
          candidate &&
          isAllowedUpstreamUrl(candidate) &&
          !isGenericPlaceholderCover(candidate)
        ) {
          targetImgUrl = candidate;
        }
      }
    } catch {
      // fallback below
    }
  }

  if (!targetImgUrl && kwPageUrl) {
    try {
      const pageRes = await fetch(kwPageUrl, {
        headers: {
          'User-Agent': 'facebookexternalhit/1.1',
          'Accept-Language': 'ko-KR,ko;q=0.9'
        }
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const ogImg =
          html.match(/property="og:image"\s+content="([^"]+)"/)?.[1] ||
          html.match(/content="([^"]+)"\s+property="og:image"/)?.[1];
        if (ogImg) {
          const cleanedOg = ensureKakaoExt(
            ogImg.replace(/&amp;/g, '&').replace(/#.*$/, ''),
            '.jpg'
          );
          if (isAllowedUpstreamUrl(cleanedOg) && !isGenericPlaceholderCover(cleanedOg)) {
            targetImgUrl = cleanedOg;
          }
        }
      }
    } catch {
      // fallback below
    }
  }

  if (!targetImgUrl) {
    targetImgUrl = ensureKakaoExt(rawImgUrl || fallbackUrl, '.webp');
  }

  if (
    !targetImgUrl ||
    !isAllowedUpstreamUrl(targetImgUrl) ||
    isGenericPlaceholderCover(targetImgUrl)
  ) {
    res.writeHead(404);
    res.end('Cover URL Missing');
    return;
  }

  const referer = targetImgUrl.includes('pstatic.net')
    ? 'https://comic.naver.com/'
    : targetImgUrl.includes('ridicdn.net')
      ? 'https://ridibooks.com/'
      : targetImgUrl.includes('lezhin.com')
        ? 'https://www.lezhin.com/'
        : targetImgUrl.includes('balcony.studio') || targetImgUrl.includes('bomtoon.com')
          ? 'https://www.bomtoon.com/'
          : targetImgUrl.includes('mrblue.com')
            ? 'https://www.mrblue.com/'
            : targetImgUrl.includes('toomics.com')
              ? 'https://www.toomics.com/'
              : targetImgUrl.includes('toptoon.com')
                ? 'https://toptoon.com/'
                : targetImgUrl.includes('page.kakao') || targetImgUrl.includes('dn-img-page.kakao.com')
                  ? 'https://page.kakao.com/'
                  : 'https://webtoon.kakao.com/';

  const imgRes = await fetch(targetImgUrl, {
    headers: {
      'User-Agent': USER_AGENT,
      Referer: referer
    }
  });

  if (!imgRes.ok) {
    res.writeHead(404);
    res.end('Upstream Cover Fetch Failed');
    return;
  }

  const buf = Buffer.from(await imgRes.arrayBuffer());
  if ((targetImgUrl.includes('kakao') && buf.length === 6638) || buf.length <= 500) {
    res.writeHead(404);
    res.end('Invalid Placeholder Cover');
    return;
  }

  await fs.writeFile(cachedFile, buf).catch(() => {});

  res.writeHead(200, {
    'Content-Type': imgRes.headers.get('content-type') || 'image/jpeg',
    'Cache-Control': 'public, max-age=604800'
  });
  res.end(buf);
}

async function handleLiveDetail(reqUrl, res) {
  const platform = reqUrl.searchParams.get('platform') || '';
  const titleId = reqUrl.searchParams.get('titleId') || '';
  const targetUrl = reqUrl.searchParams.get('url') || '';

  if (platform === 'NAVER' && titleId && /^\d+$/.test(titleId)) {
    const [detailRes, epRes] = await Promise.all([
      fetch(`https://comic.naver.com/api/article/list/info?titleId=${encodeURIComponent(titleId)}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }
      }),
      fetch(`https://comic.naver.com/api/article/list?titleId=${encodeURIComponent(titleId)}&page=1`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }
      })
    ]);

    if (!detailRes.ok) {
      sendJson(res, 404, { error: 'Naver API error' });
      return;
    }

    const detail = await detailRes.json();
    const epList = epRes.ok ? await epRes.json() : {};
    const latestEp = epList.totalCount || epList.articleList?.[0]?.no || 1;
    const officialTags = (detail.curationTagList || []).map((t) => t.tagName);

    const storyAuthors = (detail.communityArtists || [])
      .filter((a) => (a.artistTypeList || []).includes('ARTIST_WRITER'))
      .map((a) => a.name)
      .join(', ');
    const artAuthors = (detail.communityArtists || [])
      .filter((a) => (a.artistTypeList || []).includes('ARTIST_PAINTER'))
      .map((a) => a.name)
      .join(', ');

    sendJson(res, 200, {
      summary: cleanSynopsis(detail.synopsis),
      age_rating: mapAgeRating(detail.age?.type),
      latest_episode: latestEp,
      free_episode_count: detail.finished ? Math.min(15, latestEp) : Math.max(1, latestEp - 5),
      official_tags: officialTags,
      author_story: storyAuthors || undefined,
      author_art: artAuthors || undefined
    });
    return;
  }

  if (
    [
      'KAKAO_WEBTOON',
      'KAKAO_PAGE',
      'LEZHIN',
      'BOMTOON',
      'MR_BLUE',
      'TOOMICS',
      'TOPTOON'
    ].includes(platform) &&
    targetUrl
  ) {
    if (!isAllowedUpstreamUrl(targetUrl)) {
      sendJson(res, 400, { error: 'Disallowed upstream URL' });
      return;
    }

    const host = new URL(targetUrl).hostname.toLowerCase();
    const isLezhin = host === 'lezhin.com' || host.endsWith('.lezhin.com');

    if (!isLezhin && platform === 'KAKAO_WEBTOON') {
      const kwId = targetUrl.match(/\/(\d+)(?:$|\?)/)?.[1] || '';
      if (kwId) {
        const decRes = await fetch(
          `https://gateway-kw.kakao.com/decorator/v2/decorator/contents/${encodeURIComponent(kwId)}`,
          {
            headers: {
              'User-Agent': USER_AGENT,
              'Accept-Language': 'ko'
            }
          }
        );
        if (decRes.ok) {
          const decJson = await decRes.json();
          const synopsis = cleanSynopsis(decJson?.data?.synopsis || '');
          if (synopsis) {
            sendJson(res, 200, { summary: synopsis });
            return;
          }
        }
      }
    }

    const pageRes = await fetch(targetUrl, {
      headers: isLezhin
        ? {
            'x-lz-adult': '0',
            'x-lz-allowadult': 'false',
            'x-lz-country': 'kr',
            'x-lz-locale': 'ko-KR',
            'User-Agent': 'Mozilla/5.0'
          }
        : {
            'User-Agent': 'facebookexternalhit/1.1',
            'Accept-Language': 'ko-KR,ko;q=0.9'
          }
    });
    if (!pageRes.ok) {
      sendJson(res, 404, { error: 'Detail fetch error' });
      return;
    }
    const html = await pageRes.text();
    const ogDesc =
      html.match(/property="og:description"\s+content="([^"]+)"/)?.[1] ||
      html.match(/name="description"\s+content="([^"]+)"/)?.[1] ||
      '';
    sendJson(res, 200, { summary: cleanSynopsis(ogDesc) });
    return;
  }

  sendJson(res, 400, { error: 'Unsupported parameters' });
}

function buildDynamicIndexHtml(req, parsedUrl) {
  const origin = getBaseOrigin(req);
  const webtoonId = Number(parsedUrl.searchParams.get('webtoon'));
  const target = webtoonId ? seoCatalogMap.get(webtoonId) : null;
  const rawTaste = parsedUrl.searchParams.get('taste') || '';

  let pageTitle = 'TOONINDEX - 9대 웹툰 플랫폼 통합 태그 검색 & 취향 영수증';
  let description =
    '네이버웹툰·카카오페이지·카카오웹툰·리디·레진·봄툰·미스터블루·투믹스·탑툰 통합 태그 검색 및 내 서재 정주행 관리';
  let canonicalUrl = `${origin}/`;
  let ogImage = `${origin}/og-cover.png`;

  if (target) {
    pageTitle = `${target.title} (${target.author_story}) 연재처·평점·태그 | TOONINDEX`;
    description = target.summary || `${target.title} 공식 연재처 비교 및 통합 태그 정보`;
    canonicalUrl = `${origin}/?webtoon=${target.id}`;
    // 19+ 성인 작품은 메신저 미리보기에 원본 표지가 노출되지 않도록 브랜드 로고 아이콘으로 안전 대체
    if (!target.is_adult && target.thumbnail_url) {
      ogImage = target.thumbnail_url.startsWith('http')
        ? target.thumbnail_url
        : `${origin}/${target.thumbnail_url.replace(/^\.?\//, '')}`;
    }
  } else if (rawTaste) {
    const pickedWorks = rawTaste
      .split(',')
      .map((x) => seoCatalogMap.get(Number(x.trim())))
      .filter(Boolean)
      .slice(0, 5);

    if (pickedWorks.length > 0) {
      const tagWeights = new Map();
      pickedWorks.forEach((w, idx) => {
        const weight = idx === 0 ? 4 : 3;
        for (const tid of seoTagsByWebtoonId.get(w.id) || []) {
          tagWeights.set(tid, (tagWeights.get(tid) || 0) + weight);
        }
      });
      if (tagWeights.size === 0) {
        tagWeights.set(1, 4);
        tagWeights.set(5, 3);
      }
      const topTagIds = [...tagWeights.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([tid]) => tid);
      const persona = resolveServerTastePersona(topTagIds);
      const pickedSummary =
        pickedWorks.length > 1
          ? `${pickedWorks[0].title} 외 ${pickedWorks.length - 1}편`
          : pickedWorks[0].title;

      pageTitle = `[웹툰 취향 영수증] ${persona.rarity} '${persona.title}' 유형 | TOONINDEX`;
      description = `인생작(${pickedSummary}) 태그 DNA 분석 결과와 99% 일치 숨은 명작 추천. 나도 30초 만에 진단하기`;
      canonicalUrl = `${origin}/?taste=${pickedWorks.map((w) => w.id).join(',')}`;

      const safeCoverWork = pickedWorks.find((w) => !w.is_adult && w.thumbnail_url);
      if (safeCoverWork) {
        ogImage = safeCoverWork.thumbnail_url.startsWith('http')
          ? safeCoverWork.thumbnail_url
          : `${origin}/${safeCoverWork.thumbnail_url.replace(/^\.?\//, '')}`;
      }
    }
  }

  const metaBlock = [
    `<meta name="description" content="${escapeHtmlAttr(description)}" />`,
    `<link rel="canonical" href="${escapeHtmlAttr(canonicalUrl)}" />`,
    `<meta property="og:site_name" content="TOONINDEX" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtmlAttr(pageTitle)}" />`,
    `<meta property="og:description" content="${escapeHtmlAttr(description)}" />`,
    `<meta property="og:url" content="${escapeHtmlAttr(canonicalUrl)}" />`,
    `<meta property="og:image" content="${escapeHtmlAttr(ogImage)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtmlAttr(pageTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtmlAttr(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtmlAttr(ogImage)}" />`
  ].join('\n  ');

  const replacementBlock = [
    '<!-- SEO_META_START -->',
    `<title>${escapeHtmlAttr(pageTitle)}</title>`,
    metaBlock,
    '<!-- SEO_META_END -->'
  ].join('\n  ');

  if (/<!-- SEO_META_START -->[\s\S]*?<!-- SEO_META_END -->/.test(cachedIndexHtmlTemplate)) {
    return cachedIndexHtmlTemplate.replace(
      /<!-- SEO_META_START -->[\s\S]*?<!-- SEO_META_END -->/,
      () => replacementBlock
    );
  }

  return cachedIndexHtmlTemplate.replace(
    /<title>.*?<\/title>/,
    () => `<title>${escapeHtmlAttr(pageTitle)}</title>\n  ${metaBlock}`
  );
}

let syncInProgress = false;
let lastAutoSyncAt = new Date().toISOString();

function triggerBackgroundCatalogSync() {
  if (syncInProgress) return;
  syncInProgress = true;
  const syncScript = path.join(ROOT, 'scripts', 'sync-webtoons.mjs');
  const child = spawn(process.execPath, [syncScript], {
    cwd: ROOT,
    stdio: 'ignore'
  });
  child.on('exit', async (code) => {
    syncInProgress = false;
    if (code === 0) {
      lastAutoSyncAt = new Date().toISOString();
      await reloadSeoCatalog();
    } else {
      await notifyAlertWebhook(
        `[TOONINDEX 경고] 백그라운드 카탈로그 동기화가 비정상 종료되었습니다 (exit code: ${code}).`
      );
    }
  });
  child.on('error', async (err) => {
    syncInProgress = false;
    await notifyAlertWebhook(`[TOONINDEX 오류] 동기화 프로세스 실행 실패: ${err.message}`);
  });
}

setInterval(() => {
  triggerBackgroundCatalogSync();
}, 12 * 60 * 60 * 1000).unref();

async function serveCachedStaticAsset(req, res, rawPath, resolvedPath, ext) {
  const st = await fs.stat(resolvedPath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheHeader =
    rawPath === '/data.js' || rawPath === '/sw.js'
      ? 'no-cache'
      : 'public, max-age=3600';

  if (!COMPRESSIBLE_EXTENSIONS.has(ext) || st.size < 1024) {
    const raw = await fs.readFile(resolvedPath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheHeader
    });
    res.end(raw);
    return;
  }

  let entry = staticCompressionCache.get(resolvedPath);
  if (!entry || entry.mtimeMs !== st.mtimeMs) {
    const raw = await fs.readFile(resolvedPath);
    const [br, gz] = await Promise.all([
      brotliCompressAsync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
      }),
      gzipAsync(raw, { level: 6 })
    ]);
    entry = { mtimeMs: st.mtimeMs, raw, br, gz };
    staticCompressionCache.set(resolvedPath, entry);
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const baseHeaders = {
    'Content-Type': contentType,
    'Cache-Control': cacheHeader,
    Vary: 'Accept-Encoding'
  };

  if (acceptEncoding.includes('br')) {
    res.writeHead(200, { ...baseHeaders, 'Content-Encoding': 'br' });
    res.end(entry.br);
    return;
  }
  if (acceptEncoding.includes('gzip')) {
    res.writeHead(200, { ...baseHeaders, 'Content-Encoding': 'gzip' });
    res.end(entry.gz);
    return;
  }

  res.writeHead(200, baseHeaders);
  res.end(entry.raw);
}

async function handleAgeVerificationApi(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    return;
  }
  if (!checkRateLimit(req, 'age_verify', 1500)) {
    sendJson(res, 429, { ok: false, error: '요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요.' });
    return;
  }
  if (!PORTONE_API_SECRET) {
    sendJson(res, 501, {
      ok: false,
      error: '서버에 포트원 본인확인 API 시크릿이 아직 설정되지 않았습니다.'
    });
    return;
  }

  const body = await readRequestBody(req);
  const identityVerificationId = String(body.identityVerificationId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(identityVerificationId)) {
    sendJson(res, 400, { ok: false, error: '유효하지 않은 본인확인 식별자입니다.' });
    return;
  }

  try {
    const verifyRes = await fetch(
      `https://api.portone.io/identity-verifications/${encodeURIComponent(identityVerificationId)}`,
      {
        headers: {
          Authorization: `PortOne ${PORTONE_API_SECRET}`,
          Accept: 'application/json'
        }
      }
    );
    if (!verifyRes.ok) {
      sendJson(res, 502, { ok: false, error: '본인확인 기관 조회에 실패했습니다.' });
      return;
    }

    const data = await verifyRes.json();
    if (data?.status !== 'VERIFIED') {
      sendJson(res, 400, { ok: false, error: '완료되지 않은 본인확인 요청입니다.' });
      return;
    }

    const rawBirthDate = String(data?.verifiedCustomer?.birthDate || '').trim();
    const yearMatch = rawBirthDate.match(/^(\d{4})-/);
    if (!yearMatch) {
      sendJson(res, 422, { ok: false, error: '출생연도 정보를 확인할 수 없습니다.' });
      return;
    }

    const birthYear = Number(yearMatch[1]);
    const currentYear = new Date().getFullYear();
    const isAdult = currentYear - birthYear >= 19;

    // 개인정보(이름·전화번호·CI·생년월일 원본)는 저장/로그하지 않고 성인 여부만 즉시 응답
    if (!isAdult) {
      sendJson(res, 403, {
        ok: false,
        is_adult: false,
        error: '청소년보호법 제2조에 따라 만 19세 미만은 이용할 수 없습니다.'
      });
      return;
    }

    sendJson(res, 200, {
      ok: true,
      is_adult: true,
      method: 'portone_identity'
    });
  } catch {
    sendJson(res, 502, { ok: false, error: '본인확인 검증 중 네트워크 오류가 발생했습니다.' });
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Review-Token, X-Admin-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);

    if (parsedUrl.pathname === '/api/status') {
      let syncedAt = lastAutoSyncAt;
      try {
        if (existsSync(SYNCED_DB_FILE)) {
          const stat = await fs.stat(SYNCED_DB_FILE);
          syncedAt = stat.mtime.toISOString();
        }
      } catch {
        // ignore
      }
      sendJson(res, 200, {
        ok: true,
        synced_at: syncedAt,
        auto_scheduler: '12h_interval',
        sync_in_progress: syncInProgress,
        storage_engine: 'sqlite_wal',
        strict_youth_protection: STRICT_YOUTH_PROTECTION,
        contact_email: CONTACT_EMAIL,
        affiliate_partners: AFFILIATE_PARTNERS,
        adult_auth: {
          portone_enabled: Boolean(PORTONE_STORE_ID && PORTONE_CHANNEL_KEY && PORTONE_API_SECRET),
          store_id: PORTONE_STORE_ID && PORTONE_API_SECRET ? PORTONE_STORE_ID : '',
          channel_key: PORTONE_CHANNEL_KEY && PORTONE_API_SECRET ? PORTONE_CHANNEL_KEY : ''
        }
      });
      return;
    }

    if (parsedUrl.pathname === '/robots.txt') {
      const origin = getBaseOrigin(req);
      const txt = `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`;
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=3600'
      });
      res.end(txt);
      return;
    }

    if (parsedUrl.pathname === '/sitemap.xml') {
      const origin = getBaseOrigin(req);
      const today = new Date().toISOString().slice(0, 10);
      const urls = [
        `  <url><loc>${escapeHtmlAttr(origin)}/</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>`
      ];
      for (const id of seoGeneralIds) {
        urls.push(
          `  <url><loc>${escapeHtmlAttr(origin)}/?webtoon=${id}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>`
        );
      }
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`;
      await sendCompressedResponse(
        req,
        res,
        200,
        'application/xml; charset=utf-8',
        Buffer.from(xml, 'utf8'),
        { 'Cache-Control': 'public, max-age=3600' }
      );
      return;
    }

    if (parsedUrl.pathname === '/api/cover') {
      await handleCoverProxy(parsedUrl, res);
      return;
    }

    if (parsedUrl.pathname === '/api/detail') {
      await handleLiveDetail(parsedUrl, res);
      return;
    }

    if (parsedUrl.pathname === '/api/age-verification') {
      await handleAgeVerificationApi(req, res);
      return;
    }

    if (
      parsedUrl.pathname === '/api/community' ||
      parsedUrl.pathname.startsWith('/api/reviews') ||
      parsedUrl.pathname === '/api/tags' ||
      parsedUrl.pathname === '/api/library-backup' ||
      parsedUrl.pathname === '/api/stats/outlink'
    ) {
      await handleCommunityApi(req, parsedUrl, res);
      return;
    }

    const rawPath = decodeURIComponent(
      parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname
    );

    if (rawPath === '/index.html' && cachedIndexHtmlTemplate) {
      const dynamicHtml = buildDynamicIndexHtml(req, parsedUrl);
      await sendCompressedResponse(
        req,
        res,
        200,
        'text/html; charset=utf-8',
        Buffer.from(dynamicHtml, 'utf8'),
        { 'Cache-Control': 'no-cache' }
      );
      return;
    }

    const resolvedPath = path.resolve(ROOT, `.${rawPath}`);
    if (!resolvedPath.startsWith(ROOT + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    const isAllowedCover =
      rawPath.startsWith('/covers/') && ALLOWED_COVER_EXTENSIONS.has(ext);

    if (!PUBLIC_STATIC_FILES.has(rawPath) && !isAllowedCover) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    await serveCachedStaticAsset(req, res, rawPath, resolvedPath, ext);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
});

await reloadSeoCatalog();
pruneCoverCacheIfNeeded();

server.listen(PORT, () => {
  console.log(`TOONINDEX production server (SQLite WAL + Brotli/Gzip) running at http://localhost:${PORT}`);
});

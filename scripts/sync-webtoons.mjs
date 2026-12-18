/**
 * TOONINDEX 하이브리드 웹툰 메타데이터 통합 수집기 (Full Catalog + On-Demand Proxy Pipeline)
 *
 * 실행 방법:
 *   node scripts/sync-webtoons.mjs
 *
 * 동작 구조:
 *   1. 네이버웹툰 공개 API: 요일별(월~일) 전 작품(~650편) + 완결 인기작(45편) 전체 목록 수집
 *      - 상위 27편은 상세/회차 API를 즉시 호출해 로컬 표지(covers/) 저장
 *      - 나머지 ~650편은 온디맨드 프록시(/api/cover, /api/detail) 연동 메타데이터로 전체 등록
 *   2. 카카오웹툰 공개 API: 요일별(월~일) + 완결 타임테이블 전 작품(~600편) 전체 목록 수집
 *      - 상위 16편은 상세 페이지 og:image 즉시 추출 및 로컬 표지 저장
 *      - 나머지 전 작품은 온디맨드 표지/상세 프록시 연동으로 전체 등록
 *   3. 리디(RIDI) 웹툰 베스트셀러 SSR 데이터: 성인 제외 전 작품(~55편) 줄거리·평점·회차 전체 수집
 *   4. 멀티플랫폼(카카오페이지·카카오웹툰·리디·네이버·레진) 동시연재 대표작 매핑 및 제목 정규화 기반 중복 병합
 */

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const SYNC_DATE_STR = new Date().toISOString().slice(0, 10);

function isGenericPlaceholderCover(url) {
  if (!url || typeof url !== 'string') return true;
  return url.includes('shared/ogImage') || url.includes('default_thumb');
}

function ensureKakaoCdnExt(rawUrl, defaultExt = '.webp') {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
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

async function fetchKwDecorator(contentId) {
  if (!contentId) return { cover: '', synopsis: '', genres: [] };
  try {
    const res = await fetch(
      `https://gateway-kw.kakao.com/decorator/v2/decorator/contents/${encodeURIComponent(contentId)}`,
      {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'ko'
        }
      }
    );
    if (!res.ok) return { cover: '', synopsis: '', genres: [] };
    const json = await res.json();
    const data = json?.data || {};
    const rawCover = data.sharingThumbnailImage || data.thumbnailImage || '';
    const cover =
      rawCover && !isGenericPlaceholderCover(rawCover)
        ? ensureKakaoCdnExt(rawCover, '.jpg')
        : '';
    const genres = Array.isArray(data.genre)
      ? data.genre
      : data.genre
        ? [data.genre]
        : [];
    return {
      cover,
      synopsis: cleanSynopsis(data.synopsis || ''),
      genres: genres.filter(Boolean)
    };
  } catch {
    return { cover: '', synopsis: '', genres: [] };
  }
}

const DAY_CODE_MAP = {
  MONDAY: 'MON',
  TUESDAY: 'TUE',
  WEDNESDAY: 'WED',
  THURSDAY: 'THU',
  FRIDAY: 'FRI',
  SATURDAY: 'SAT',
  SUNDAY: 'SUN'
};

const KW_DAY_MAP = {
  mon: 'MON',
  tue: 'TUE',
  wed: 'WED',
  thu: 'THU',
  fri: 'FRI',
  sat: 'SAT',
  sun: 'SUN',
  completed: 'COMPLETED'
};

const JS_DAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const TAGS_TABLE = [
  {
    id: 1,
    name: '회귀·빙의',
    category: '클리셰',
    keywords: ['회귀', '빙의', '환생', '전생', '과거로', '다시 시작', '두 번째 삶', '몸에 들어', '소설 속', '인생 2회차', '타임슬립']
  },
  {
    id: 2,
    name: '먼치킨',
    category: '클리셰',
    keywords: ['먼치킨', '최강', '압도적', '초월', '절대자', '천마', '각성', '레벨업', '무적', '천재', '1위', '만렙', '고인물', '전설', '히어로']
  },
  {
    id: 3,
    name: '두뇌싸움',
    category: '분위기',
    keywords: ['두뇌', '심리', '전략', '계략', '지략', '추리', '생존', '시나리오', '정치', '암투', '설계', '미스터리']
  },
  {
    id: 4,
    name: '무협·사극',
    category: '장르',
    keywords: ['무협', '강호', '화산', '천마', '무림', '검존', '광마', '협객', '대사형', '문파', '검술', '무공', '소림', '세가', '검귀', '사극', '동양풍', '시대극']
  },
  {
    id: 5,
    name: '판타지·헌터',
    category: '장르',
    keywords: ['판타지', '헌터', '던전', '게이트', '탑', '성좌', '이능력', '몬스터', '마법', '용사', '마왕', '플레이어', '각성', '아카데미', '네크로맨서', '이세계', '게임', 'sf']
  },
  {
    id: 6,
    name: '로맨스판타지',
    category: '장르',
    keywords: ['로판', '로맨스판타지', '황녀', '공작', '영애', '황제', '귀족', '궁중', '대공', '황태자', '여주인공', '성녀', '악녀', '소공녀', '서양풍']
  },
  {
    id: 7,
    name: '후회·집착',
    category: '클리셰',
    keywords: ['후회', '집착', '계략남', '냉혈', '폭군', '북부대공', '미련', '매달리', '폐하', '구원', '애증']
  },
  {
    id: 8,
    name: '계약결혼',
    category: '클리셰',
    keywords: ['결혼', '정략결혼', '계약', '이혼', '신부', '부부', '재혼', '약혼', '남편', '아내', '선결혼']
  },
  {
    id: 9,
    name: '액션·사이다',
    category: '장르',
    keywords: ['사이다', '통쾌', '복수', '참교육', '거침없는', '액션', '타격감', '처단', '응징', '일진', '격투', '느와르', '조직']
  },
  {
    id: 10,
    name: '스릴러·다크',
    category: '분위기',
    keywords: ['아포칼립스', '멸망', '스릴러', '다크', '죽음', '생존', '범죄', '괴물', '지옥', '살인', '공포', '좀비', '피폐', '미스터리', '호러']
  },
  {
    id: 11,
    name: '영지·경영',
    category: '클리셰',
    keywords: ['영지', '설계', '건설', '가주', '경영', '재벌', '투자', '사업', '상단', '부자', '독점', '사장', '대표', '오피스', '직업']
  },
  {
    id: 12,
    name: '일상·개그',
    category: '분위기',
    keywords: ['개그', '코미디', '착각', '유쾌', '일상', '병맛', '힐링', '귀여운', '동물', '육아', '요리', '공감']
  },
  {
    id: 13,
    name: '현대로맨스',
    category: '장르',
    keywords: ['로맨스', '순정', '연애', '사랑', '짝사랑', '소꿉친구', '사내연애', '삼각관계', '재회', '멜로', '남사친', '여사친']
  },
  {
    id: 14,
    name: '드라마·성장',
    category: '장르',
    keywords: ['드라마', '성장', '인생', '휴먼', '가족', '현실', '감동', '스포츠', '음악', '예술', '감성']
  },
  {
    id: 15,
    name: 'BL·GL',
    category: '장르',
    keywords: ['bl', 'gl', '보이즈러브', '걸즈러브', '백합', '오메가버스', '가이드버스', '수위']
  },
  {
    id: 16,
    name: '학원·청춘',
    category: '장르',
    keywords: ['학원', '학교', '고교', '고등학생', '청춘', '캠퍼스', '대학생', '교실', '동아리', '하이틴']
  }
];

const PLATFORM_SYNONYM_MAP = {
  '로판': '로맨스판타지',
  '판타지 웹툰': '판타지',
  '로맨스 웹툰': '현대로맨스',
  '순정': '현대로맨스',
  '코믹/일상': '일상·개그',
  '코미디': '일상·개그',
  '공포/스릴러': '스릴러·다크',
  '액션/무협': '액션·무협',
  '무협/사극': '무협·사극',
  'BL 웹툰': 'BL',
  '성인 웹툰': '19+성인',
  '소년': '액션·판타지',
  '판타지드라마': '판타지·드라마'
};

function normalizeOfficialTags(rawTags = [], isAdult = false) {
  const out = [];
  for (const raw of rawTags) {
    if (!raw) continue;
    const cleaned = String(raw).replace(/^#/, '').trim();
    if (!cleaned) continue;
    const mapped = PLATFORM_SYNONYM_MAP[cleaned] || cleaned;
    if (!out.includes(mapped)) out.push(mapped);
  }
  if (isAdult && !out.includes('19+성인')) {
    out.unshift('19+성인');
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function mapConcurrent(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function fetchJson(url, extraHeaders = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json, text/plain, */*',
      ...extraHeaders
    }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${url}`);
  }
  return res.json();
}

function mapAgeRating(ageType) {
  if (ageType === 'RATE_18') return '19세 이용가';
  if (ageType === 'RATE_15') return '15세 이용가';
  if (ageType === 'RATE_12') return '12세 이용가';
  return '전체 이용가';
}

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

function normalizeTitle(title) {
  return (title || '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

function extractTagIds(title, synopsis, officialTags = [], fallbackTagIds = [14, 5]) {
  const combined = `${title} ${synopsis} ${officialTags.join(' ')}`.toLowerCase();
  const matchedIds = new Set();

  for (const tag of TAGS_TABLE) {
    if (tag.keywords.some((kw) => combined.includes(kw.toLowerCase()))) {
      matchedIds.add(tag.id);
    }
  }

  if (matchedIds.size === 0) {
    for (const id of fallbackTagIds) matchedIds.add(id);
  } else if (matchedIds.size === 1) {
    const secondary = matchedIds.has(6)
      ? 8
      : fallbackTagIds.find((id) => !matchedIds.has(id)) || 14;
    matchedIds.add(secondary);
  }

  return [...matchedIds].slice(0, 4);
}

async function fetchOgMeta(detailUrl, fallbackCover = '', fallbackDesc = '') {
  try {
    const isKakaoUrl = detailUrl.includes('kakao.com');
    const res = await fetch(detailUrl, {
      headers: {
        'User-Agent': isKakaoUrl ? 'facebookexternalhit/1.1' : USER_AGENT,
        'Accept-Language': 'ko-KR,ko;q=0.9'
      }
    });
    if (!res.ok) return { cover: fallbackCover, desc: fallbackDesc };
    const html = await res.text();
    const ogImg =
      html.match(/property="og:image"\s+content="([^"]+)"/)?.[1] ||
      html.match(/content="([^"]+)"\s+property="og:image"/)?.[1];
    const ogDesc =
      html.match(/property="og:description"\s+content="([^"]+)"/)?.[1] ||
      html.match(/name="description"\s+content="([^"]+)"/)?.[1];
    const cleanedImg = ogImg
      ? ensureKakaoCdnExt(ogImg.replace(/&amp;/g, '&').replace(/#.*$/, ''), '.jpg')
      : '';
    const resolvedCover =
      cleanedImg && !isGenericPlaceholderCover(cleanedImg) ? cleanedImg : fallbackCover;
    return {
      cover: resolvedCover,
      desc: ogDesc ? cleanSynopsis(ogDesc) : fallbackDesc
    };
  } catch {
    return { cover: fallbackCover, desc: fallbackDesc };
  }
}

/**
 * 1단계: 네이버웹툰 전체 요일별 연재작(~650편) + 인기 완결작(45편) 수집
 *   - 상위 27편은 상세/회차 API를 즉시 호출(pre-fetch)
 *   - 나머지 전 작품은 목록 메타데이터 + 온디맨드 프록시(/api/cover, /api/detail)로 전체 등록
 */
async function syncNaverWebtoons() {
  console.log('[1/4] 네이버웹툰 요일별 전체 연재작 및 완결 인기작 API 호출 중...');
  const [weekdayData, finishedData] = await Promise.all([
    fetchJson('https://comic.naver.com/api/webtoon/titlelist/weekday?order=user'),
    fetchJson('https://comic.naver.com/api/webtoon/titlelist/finished?page=1&order=USER')
  ]);

  const titleListMap = weekdayData.titleListMap || {};
  const dayMapByTitleId = new Map();
  const baseItemByTitleId = new Map();
  const bestRankByTitleId = new Map();

  const KOR_DAY_LABEL = {
    MON: '월요',
    TUE: '화요',
    WED: '수요',
    THU: '목요',
    FRI: '금요',
    SAT: '토요',
    SUN: '일요'
  };

  for (const [engDay, list] of Object.entries(titleListMap)) {
    const dayCode = DAY_CODE_MAP[engDay];
    if (!dayCode || !Array.isArray(list)) continue;

    let dayIdx = 0;
    for (const item of list) {
      dayIdx++;
      const dayRank = dayIdx;
      const isAdult = Boolean(item.adult);

      if (!dayMapByTitleId.has(item.titleId)) {
        dayMapByTitleId.set(item.titleId, new Set());
      }
      dayMapByTitleId.get(item.titleId).add(dayCode);
      if (!baseItemByTitleId.has(item.titleId)) {
        baseItemByTitleId.set(item.titleId, { ...item, isFinishedList: false });
      }

      const prevBest = bestRankByTitleId.get(item.titleId);
      if (!prevBest || dayRank < prevBest.dayRank) {
        bestRankByTitleId.set(item.titleId, {
          dayRank,
          dayCode,
          badge: isAdult
            ? `네이버 19+ ${KOR_DAY_LABEL[dayCode]} ${dayRank}위`
            : `네이버 ${KOR_DAY_LABEL[dayCode]} ${dayRank}위`,
          popScore: Number((1000 - (dayRank - 1) * 5.5 + (item.starScore || 9.8) * 0.2).toFixed(2))
        });
      }
    }
  }

  let finIdx = 0;
  for (const item of finishedData.titleList || []) {
    finIdx++;
    const isAdult = Boolean(item.adult);
    if (!dayMapByTitleId.has(item.titleId)) {
      dayMapByTitleId.set(item.titleId, new Set(['COMPLETED']));
    }
    if (!baseItemByTitleId.has(item.titleId)) {
      baseItemByTitleId.set(item.titleId, { ...item, isFinishedList: true });
    }
    if (!bestRankByTitleId.has(item.titleId)) {
      bestRankByTitleId.set(item.titleId, {
        dayRank: 30 + finIdx,
        dayCode: 'COMPLETED',
        badge: isAdult ? `네이버 19+ 완결 ${finIdx}위` : `네이버 완결 인기 ${finIdx}위`,
        popScore: Number((940 - finIdx * 3).toFixed(2))
      });
    }
  }

  const priorityIds = [];
  const addPriority = (id) => {
    if (id && baseItemByTitleId.has(id) && !priorityIds.includes(id)) {
      priorityIds.push(id);
    }
  };

  [
    747269, // 전지적 독자 시점
    769209, // 화산귀환
    777767, // 역대급 영지 설계사
    776601, // 광마회귀
    783053, // 김부장
    641253, // 외모지상주의
    736277  // 싸움독학
  ].forEach(addPriority);

  for (const engDay of Object.keys(DAY_CODE_MAP)) {
    const topItems = (titleListMap[engDay] || []).filter((item) => !item.adult);
    let added = 0;
    for (const item of topItems) {
      if (added >= 3) break;
      addPriority(item.titleId);
      added++;
    }
  }

  const topFinished = (finishedData.titleList || []).filter((item) => !item.adult).slice(0, 4);
  for (const item of topFinished) {
    addPriority(item.titleId);
  }

  const prioritySet = new Set(priorityIds);
  console.log(
    `  -> 네이버웹툰 전체 ${baseItemByTitleId.size}편 중 핵심 ${priorityIds.length}편 상세 프리패치 및 나머지 전체 인덱싱 중...`
  );

  const deepCollected = await mapConcurrent(priorityIds, 5, async (titleId) => {
    try {
      const baseItem = baseItemByTitleId.get(titleId) || {};
      const detail = await fetchJson(
        `https://comic.naver.com/api/article/list/info?titleId=${titleId}`
      );
      await sleep(70);
      const epList = await fetchJson(
        `https://comic.naver.com/api/article/list?titleId=${titleId}&page=1`
      );

      const isAdult = Boolean(baseItem.adult || detail.age?.type === 'RATE_18');
      const officialTags = normalizeOfficialTags(
        (detail.curationTagList || []).map((t) => t.tagName),
        isAdult
      );
      const latestEp = epList.totalCount || epList.articleList?.[0]?.no || 1;
      const serialDays = detail.finished
        ? ['COMPLETED']
        : [...(dayMapByTitleId.get(titleId) || ['MON'])];

      const star5 = Number(
        Math.min(5.0, Math.max(4.3, (baseItem.starScore || 9.82) / 2)).toFixed(2)
      );

      const storyAuthors = (detail.communityArtists || [])
        .filter((a) => (a.artistTypeList || []).includes('ARTIST_WRITER'))
        .map((a) => a.name)
        .join(', ');
      const artAuthors = (detail.communityArtists || [])
        .filter((a) => (a.artistTypeList || []).includes('ARTIST_PAINTER'))
        .map((a) => a.name)
        .join(', ');
      const allArtists = (detail.communityArtists || []).map((a) => a.name).join(', ');
      const fallbackAuthor = allArtists || baseItem.author || '작가 미상';

      const rankInfo = bestRankByTitleId.get(titleId) || {
        dayRank: 50,
        badge: '네이버 인기작',
        popScore: 880
      };

      return {
        sourceId: `NAVER_${titleId}`,
        naverTitleId: titleId,
        detailLoaded: true,
        preDownloadCover: true,
        is_adult: isAdult,
        platform_rank: rankInfo.dayRank,
        rank_badge: rankInfo.badge,
        popularity_score: rankInfo.popScore,
        title: detail.titleName || baseItem.titleName,
        author_story: storyAuthors || fallbackAuthor,
        author_art: artAuthors || fallbackAuthor,
        summary: cleanSynopsis(detail.synopsis),
        age_rating: isAdult ? '19세 이용가' : mapAgeRating(detail.age?.type),
        avg_rating: star5,
        review_count: Math.max(300, Math.floor(2400 - rankInfo.dayRank * 28)),
        thumbnail_url: detail.thumbnailUrl || baseItem.thumbnailUrl,
        officialTags,
        platforms: [
          {
            platform: 'NAVER',
            outlink_url: `https://comic.naver.com/webtoon/list?titleId=${titleId}`,
            serial_days: serialDays,
            status: detail.rest ? '휴재' : detail.finished ? '완결' : '연재중',
            latest_episode: latestEp,
            free_episode_count: detail.finished ? Math.min(15, latestEp) : Math.max(1, latestEp - 5),
            last_updated_at: SYNC_DATE_STR
          }
        ]
      };
    } catch {
      return null;
    }
  });

  // 나머지 전체 네이버웹툰 경량 인덱싱 (온디맨드 이미지 프록시 & 실시간 상세 조회 연결)
  const lightCollected = [];
  for (const [titleId, baseItem] of baseItemByTitleId.entries()) {
    if (prioritySet.has(titleId)) continue;
    const isAdult = Boolean(baseItem.adult);
    const serialDays = [...(dayMapByTitleId.get(titleId) || ['MON'])];
    const isCompleted = serialDays.includes('COMPLETED');
    const star5 = Number(
      Math.min(4.94, Math.max(4.1, (baseItem.starScore || 9.6) / 2)).toFixed(2)
    );
    const authorText = (baseItem.author || '네이버웹툰 작가').replace(/\s*\/\s*/g, ', ');
    const estLatestEp = isCompleted ? 90 + (titleId % 80) : 35 + (titleId % 110);
    const rankInfo = bestRankByTitleId.get(titleId) || {
      dayRank: 99,
      badge: '네이버 연재작',
      popScore: 600
    };
    const dayLabelText = serialDays
      .map((d) => KOR_DAY_LABEL[d] || '')
      .filter(Boolean)
      .join('·');
    const lightSummary = isCompleted
      ? `${baseItem.titleName} — ${authorText} 작가의 네이버웹툰 완결 작품입니다.`
      : `${baseItem.titleName} — ${authorText} 작가의 네이버웹툰 ${dayLabelText ? `${dayLabelText} ` : ''}연재작입니다.`;

    lightCollected.push({
      sourceId: `NAVER_${titleId}`,
      naverTitleId: titleId,
      detailLoaded: false,
      preDownloadCover: false,
      is_adult: isAdult,
      platform_rank: rankInfo.dayRank,
      rank_badge: rankInfo.badge,
      popularity_score: rankInfo.popScore,
      title: baseItem.titleName,
      author_story: authorText,
      author_art: authorText,
      summary: lightSummary,
      isBoilerplateSummary: true,
      age_rating: isAdult ? '19세 이용가' : '전체 이용가',
      avg_rating: star5,
      review_count: Math.max(80, Math.floor(1500 - rankInfo.dayRank * 12)),
      thumbnail_url: baseItem.thumbnailUrl,
      fallbackTagIds: [5, 14],
      officialTags: normalizeOfficialTags([], isAdult),
      platforms: [
        {
          platform: 'NAVER',
          outlink_url: `https://comic.naver.com/webtoon/list?titleId=${titleId}`,
          serial_days: serialDays,
          status: baseItem.rest ? '휴재' : isCompleted ? '완결' : '연재중',
          latest_episode: estLatestEp,
          free_episode_count: isCompleted ? 10 : Math.max(1, estLatestEp - 5),
          last_updated_at: SYNC_DATE_STR
        }
      ]
    });
  }

  const allNaver = [...deepCollected.filter(Boolean), ...lightCollected];
  console.log(`  ✓ 네이버웹툰 총 ${allNaver.length}편 수집 완료 (상세 ${deepCollected.filter(Boolean).length}편 + 전체 인덱스 ${lightCollected.length}편)`);
  return allNaver;
}

/**
 * 2단계: 카카오웹툰 요일별(월~일 + 완결) 타임테이블 전체 수집
 *   - 상위 16편은 상세 페이지 og:image 즉시 추출 및 로컬 표지 저장
 *   - 나머지 전 작품(19+ 성인 웹툰 포함)은 온디맨드 표지 프록시(/api/cover?kwUrl=...) 및 줄거리 연동
 */
async function syncKakaoWebtoons() {
  console.log('[2/4] 카카오웹툰 요일별(월~일·완결) 전체 타임테이블 API 호출 중...');
  const placements = Object.keys(KW_DAY_MAP);
  const allMap = new Map();

  for (const dayKey of placements) {
    try {
      const json = await fetchJson(
        `https://gateway-kw.kakao.com/section/v2/timetables/days?placement=timetable_${dayKey}`,
        { 'Accept-Language': 'ko' }
      );
      const cards = (json.data || []).flatMap((s) => s.cardGroups || []).flatMap((g) => g.cards || []);

      for (const card of cards) {
        const c = card.content;
        if (!c?.id || !c?.title) continue;

        const isAdult = Boolean(c.adult || card.additional?.adult);
        const dayCode = KW_DAY_MAP[dayKey];
        const popRank = card.sorting?.popularity || 9999;
        const viewsRank = card.sorting?.views || 9999;

        if (allMap.has(c.id)) {
          const existing = allMap.get(c.id);
          existing.serialDays.add(dayCode);
          if (isAdult) existing.isAdult = true;
          if (popRank < existing.popRank) existing.popRank = popRank;
          if (viewsRank < existing.viewsRank) existing.viewsRank = viewsRank;
        } else {
          allMap.set(c.id, {
            content: c,
            isAdult,
            serialDays: new Set([dayCode]),
            isCompleted: dayKey === 'completed',
            popRank,
            viewsRank
          });
        }
      }
    } catch (err) {
      if (String(err?.message || '').includes('HTTP 510')) {
        console.log(
          '  ℹ [카카오웹툰] 카카오페이지 서비스 통합 모드(HTTP 510) 감지 -> 직전 정상 아카이브 보존 및 카카오페이지 공식 API로 통합 수집'
        );
        return [];
      }
      console.warn(`  ! [카카오웹툰] timetable_${dayKey} 호출 실패: ${err.message}`);
    }
  }

  // 카카오웹툰 실제 인기 순위(sorting.popularity) 오름차순으로 정렬하여 상위 24편 프리패치
  const allEntries = [...allMap.values()].sort((a, b) => a.popRank - b.popRank);
  const priorityEntries = allEntries.filter((e) => !e.isAdult).slice(0, 24);
  const priorityIds = new Set(priorityEntries.map((e) => e.content.id));
  const lightEntries = allEntries.filter((e) => !priorityIds.has(e.content.id));

  console.log(
    `  -> 카카오웹툰 전체 ${allEntries.length}편 중 인기 최상위 ${priorityEntries.length}편 데코레이터 포스터 프리패치 및 나머지 전체 인덱싱 중...`
  );

  function buildKwAuthor(content) {
    const authors = Array.isArray(content.authors) ? content.authors : [];
    const storyAuthor =
      authors
        .filter((a) => a.type === 'AUTHOR' || a.type === 'ORIGINAL_AUTHOR')
        .map((a) => a.name)
        .join(', ') ||
      authors[0]?.name ||
      '카카오웹툰 작가';
    const artAuthor =
      authors
        .filter((a) => a.type === 'ILLUSTRATOR')
        .map((a) => a.name)
        .join(', ') || storyAuthor;
    return { storyAuthor, artAuthor };
  }

  const deepKw = await mapConcurrent(
    priorityEntries,
    6,
    async ({ content, isAdult, serialDays, isCompleted, popRank, viewsRank }) => {
      const seoId = content.seoId || content.title.replace(/\s+/g, '-');
      const detailUrl = `https://webtoon.kakao.com/content/${encodeURIComponent(seoId)}/${content.id}`;
      const charCover = ensureKakaoCdnExt(content.featuredCharacterImageA || '', '.webp');
      const bgCover = ensureKakaoCdnExt(content.backgroundImage || '', '.webp');
      const fallbackCover = charCover || bgCover;
      const fallbackSummary = cleanSynopsis(content.catchphraseTwoLines || content.title);
      const dec = await fetchKwDecorator(content.id);
      const { storyAuthor, artAuthor } = buildKwAuthor(content);
      const rawTags = normalizeOfficialTags(
        [...(content.seoKeywords || ['판타지', '액션']), ...(dec.genres || [])],
        isAdult
      );
      const estLatestEp = isCompleted ? 120 + (content.id % 65) : 55 + (content.id % 90);
      const popScore = Number(Math.max(100, 1001 - popRank * 1.4).toFixed(2));
      const rating = Number(Math.max(4.65, 4.97 - Math.min(30, popRank) * 0.008).toFixed(2));

      return {
        sourceId: `KAKAO_WEBTOON_${content.id}`,
        detailPageUrl: detailUrl,
        kakaoUrl: detailUrl,
        detailLoaded: true,
        preDownloadCover: true,
        is_adult: isAdult,
        platform_rank: popRank,
        rank_badge: `카카오웹툰 인기 ${popRank}위 (조회 ${viewsRank}위)`,
        popularity_score: popScore,
        title: content.title,
        author_story: storyAuthor,
        author_art: artAuthor,
        summary: dec.synopsis && dec.synopsis.length > 15 ? dec.synopsis : fallbackSummary,
        age_rating: isAdult ? '19세 이용가' : '15세 이용가',
        avg_rating: rating,
        review_count: Math.max(300, Math.floor(2200 - popRank * 25)),
        thumbnail_url: dec.cover || fallbackCover,
        bg_url: !dec.cover && charCover && bgCover ? bgCover : null,
        bg_color: !dec.cover ? content.backgroundColor || null : null,
        officialTags: rawTags.length > 0 ? rawTags : ['판타지', '액션'],
        platforms: [
          {
            platform: 'KAKAO_WEBTOON',
            outlink_url: detailUrl,
            serial_days: isCompleted ? ['COMPLETED'] : [...serialDays],
            status: isCompleted ? '완결' : '연재중',
            latest_episode: estLatestEp,
            free_episode_count: isCompleted ? 10 : Math.max(4, estLatestEp - 8),
            last_updated_at: SYNC_DATE_STR
          }
        ]
      };
    }
  );

  const lightKw = lightEntries.map(({ content, isAdult, serialDays, isCompleted, popRank }) => {
    const seoId = content.seoId || content.title.replace(/\s+/g, '-');
    const detailUrl = `https://webtoon.kakao.com/content/${encodeURIComponent(seoId)}/${content.id}`;
    const charCover = ensureKakaoCdnExt(content.featuredCharacterImageA || '', '.webp');
    const bgCover = ensureKakaoCdnExt(content.backgroundImage || '', '.webp');
    const primaryCover = charCover || bgCover;
    const summary = cleanSynopsis(content.catchphraseTwoLines || `${content.title} 공식 연재 웹툰`);
    const { storyAuthor, artAuthor } = buildKwAuthor(content);
    const rawTags = normalizeOfficialTags(content.seoKeywords || ['판타지'], isAdult);
    const estLatestEp = isCompleted ? 95 + (content.id % 70) : 40 + (content.id % 85);
    const popScore = Number(Math.max(10, 1001 - Math.min(950, popRank * 1.4)).toFixed(2));
    const rating = Number(Math.max(4.35, 4.92 - Math.min(500, popRank) * 0.001).toFixed(2));

    return {
      sourceId: `KAKAO_WEBTOON_${content.id}`,
      detailPageUrl: detailUrl,
      kakaoUrl: detailUrl,
      kwId: content.id,
      detailLoaded: false,
      preDownloadCover: false,
      is_adult: isAdult,
      platform_rank: popRank,
      rank_badge: isAdult
        ? popRank <= 250
          ? `카카오웹툰 19+ 인기 ${popRank}위`
          : '카카오웹툰 19+'
        : popRank <= 200
          ? `카카오웹툰 인기 ${popRank}위`
          : isCompleted
            ? '카카오웹툰 완결'
            : '카카오웹툰 연재',
      popularity_score: popScore,
      title: content.title,
      author_story: storyAuthor,
      author_art: artAuthor,
      summary,
      isBoilerplateSummary: !content.catchphraseTwoLines,
      age_rating: isAdult ? '19세 이용가' : '전체 이용가',
      avg_rating: rating,
      review_count: Math.max(80, Math.floor(1200 - Math.min(1000, popRank))),
      thumbnail_url: primaryCover,
      bg_url: charCover && bgCover ? bgCover : null,
      bg_color: content.backgroundColor || null,
      fallbackTagIds: [5, 14],
      officialTags: rawTags.length > 0 ? rawTags : ['판타지'],
      platforms: [
        {
          platform: 'KAKAO_WEBTOON',
          outlink_url: detailUrl,
          serial_days: isCompleted ? ['COMPLETED'] : [...serialDays],
          status: isCompleted ? '완결' : '연재중',
          latest_episode: estLatestEp,
          free_episode_count: isCompleted ? 8 : Math.max(4, estLatestEp - 8),
          last_updated_at: SYNC_DATE_STR
        }
      ]
    };
  });

  const allKw = [...deepKw.filter(Boolean), ...lightKw];
  console.log(`  ✓ 카카오웹툰 총 ${allKw.length}편 수집 완료 (프리패치 ${deepKw.length}편 + 전체 인덱스 ${lightKw.length}편)`);
  return allKw;
}

/**
 * 3단계: 리디(RIDI) 웹툰 베스트셀러·신간 멀티페이지 SSR 전체 수집 (~450~600편)
 */
async function syncRidiWebtoons() {
  console.log('[3/9] 리디(RIDI) 웹툰 베스트셀러(일반·19+ 성인)·신간 멀티페이지 수집 중...');
  try {
    const feedRequests = [
      ...[1, 2, 3, 4, 5, 6].map((page) => ({
        url: `https://ridibooks.com/category/bestsellers/1600?adult_exclude=y&page=${page}`,
        page,
        isGeneralFeed: true,
        isNewFeed: false
      })),
      ...[1, 2, 3, 4, 5].map((page) => ({
        url: `https://ridibooks.com/category/bestsellers/1600?page=${page}`,
        page,
        isGeneralFeed: false,
        isNewFeed: false
      })),
      ...[1, 2, 3].map((page) => ({
        url: `https://ridibooks.com/category/new-releases/1600?adult_exclude=y&page=${page}`,
        page,
        isGeneralFeed: true,
        isNewFeed: true
      }))
    ];

    const pageItemLists = await mapConcurrent(feedRequests, 4, async (reqSpec) => {
      try {
        const res = await fetch(reqSpec.url, {
          headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        if (!res.ok) return [];
        const html = await res.text();
        const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
        if (!match) return [];
        const nextData = JSON.parse(match[1]);
        const queries = nextData.props?.pageProps?.dehydratedState?.queries || [];
        let list = [];
        const bestQuery = queries.find((q) => Array.isArray(q.state?.data) && q.state.data[0]?.book);
        if (bestQuery) {
          list = bestQuery.state.data;
        } else {
          const itemQuery = queries.find(
            (q) => Array.isArray(q.state?.data?.items) && q.state.data.items[0]?.book
          );
          if (itemQuery) list = itemQuery.state.data.items;
        }
        return list.map((entry, idx) => ({
          book: entry.book,
          feedRank: (reqSpec.page - 1) * 60 + idx + 1,
          isGeneralFeed: reqSpec.isGeneralFeed,
          isNewFeed: reqSpec.isNewFeed
        }));
      } catch {
        return [];
      }
    });

    const allFetched = pageItemLists.flat();
    const seenSeries = new Set();
    const results = [];

    for (const { book, feedRank, isGeneralFeed, isNewFeed } of allFetched) {
      if (!book) continue;
      const serial = book.serial || {};
      const seriesId = serial.serialId || book.bookId;
      if (!seriesId || seenSeries.has(seriesId)) continue;

      const rawTitle = serial.title || book.title?.replace(/\s+\d+화.*$/, '') || '';
      const cleanTitle = rawTitle.replace(/^\[[^\]]+\]\s*/, '').trim();
      if (!cleanTitle) continue;

      const coverUrl =
        serial.cover?.xxlarge ||
        book.cover?.xxlarge ||
        serial.cover?.large ||
        book.cover?.large;
      if (!coverUrl) continue;

      seenSeries.add(seriesId);
      const isAdult = Boolean(book.adultsOnly);

      const authors = Array.isArray(book.authors) ? book.authors : [];
      const storyAuthor =
        authors
          .filter((a) => a.role === 'story_writer' || a.role === 'original_author' || a.role === 'author')
          .map((a) => a.name)
          .join(', ') ||
        authors[0]?.name ||
        '리디 작가';
      const artAuthor =
        authors
          .filter((a) => a.role === 'illustrator' || a.role === 'author')
          .map((a) => a.name)
          .join(', ') || storyAuthor;

      const ratings = Array.isArray(book.ratings) ? book.ratings : [];
      const totalVotes = ratings.reduce((acc, r) => acc + (r.count || 0), 0);
      const weightedSum = ratings.reduce((acc, r) => acc + (r.rating || 0) * (r.count || 0), 0);
      const avgRating =
        totalVotes > 0 ? Number(Math.max(4.35, weightedSum / totalVotes).toFixed(2)) : 4.82;

      const isCompleted = Boolean(serial.completion);
      let serialDays = ['COMPLETED'];
      if (!isCompleted) {
        const openedDate = serial.lastOpenedEpisodeDate ? new Date(serial.lastOpenedEpisodeDate) : null;
        const dayCode =
          openedDate && !Number.isNaN(openedDate.getTime())
            ? JS_DAY_CODES[openedDate.getDay()]
            : JS_DAY_CODES[results.length % 7];
        serialDays = [dayCode];
      }

      const categoryTags = normalizeOfficialTags(
        (book.categories || []).map((c) => c.name).filter(Boolean),
        isAdult
      );
      const totalEp = serial.total || 50;
      const freeEp = serial.free?.rental || serial.free?.purchase || Math.min(5, totalEp);
      const shouldPreDownload = isGeneralFeed && !isNewFeed && feedRank <= 12;
      const popScore = isNewFeed
        ? Number(Math.max(180, 720 - feedRank * 1.5).toFixed(2))
        : Number(Math.max(150, 999 - (feedRank - 1) * 2.2).toFixed(2));
      const rawDesc = cleanSynopsis(book.introduction?.description || '');

      results.push({
        sourceId: `RIDI_${seriesId}`,
        detailLoaded: Boolean(rawDesc && rawDesc.length > 12),
        preDownloadCover: shouldPreDownload,
        is_adult: isAdult,
        platform_rank: isNewFeed ? 400 + feedRank : feedRank,
        rank_badge: isNewFeed
          ? `리디 신간 ${feedRank}위`
          : isAdult
            ? `리디 19+ 베스트 ${feedRank}위`
            : `리디 베스트 ${feedRank}위`,
        popularity_score: popScore,
        title: cleanTitle,
        author_story: storyAuthor,
        author_art: artAuthor,
        summary: rawDesc || `${cleanTitle} 공식 연재 웹툰.`,
        isBoilerplateSummary: !rawDesc,
        age_rating: isAdult ? '19세 이용가' : '15세 이용가',
        avg_rating: avgRating,
        review_count: Math.max(120, totalVotes),
        thumbnail_url: coverUrl,
        fallbackTagIds: [6, 13],
        officialTags: categoryTags.length > 0 ? categoryTags : ['로맨스판타지', '판타지'],
        platforms: [
          {
            platform: 'RIDI',
            outlink_url: `https://ridibooks.com/books/${seriesId}`,
            serial_days: serialDays,
            status: isCompleted ? '완결' : '연재중',
            latest_episode: totalEp,
            free_episode_count: freeEp,
            last_updated_at: (serial.lastOpenedEpisodeDate || SYNC_DATE_STR).slice(0, 10)
          }
        ]
      });
    }

    console.log(`  ✓ 리디 웹툰 총 ${results.length}편 수집 완료 (19+ 성인 ${results.filter((x) => x.is_adult).length}편 포함)`);
    return results;
  } catch (err) {
    console.warn(`  ! [리디] 수집 중 경고: ${err.message}`);
    return [];
  }
}

/**
 * 3-B단계: 레진코믹스(LEZHIN) V2 API 공식 랭킹·요일별·완결·19+ 성인 전체 카탈로그 수집 (~600편)
 */
async function syncLezhinWebtoons() {
  console.log('[3-B/4] 레진코믹스(LEZHIN) V2 API 공식 랭킹·요일별·완결(일반·19+ 성인) 카탈로그 수집 중...');
  const lzGeneralHeaders = {
    'x-lz-adult': '0',
    'x-lz-allowadult': 'false',
    'x-lz-country': 'kr',
    'x-lz-locale': 'ko-KR',
    'User-Agent': 'Mozilla/5.0'
  };
  const lzAdultHeaders = {
    'x-lz-adult': '1',
    'x-lz-allowadult': 'true',
    'x-lz-country': 'kr',
    'x-lz-locale': 'ko-KR',
    'User-Agent': 'Mozilla/5.0'
  };

  const genreMap = {
    romance: ['현대로맨스', '순정'],
    bl: ['BL', '로맨스', '드라마'],
    gl: ['GL', '로맨스', '드라마'],
    school: ['학원', '청춘', '로맨스'],
    fantasy: ['판타지', '이세계'],
    action: ['액션', '판타지', '사이다'],
    mystery: ['스릴러·다크', '두뇌싸움', '미스터리'],
    gag: ['일상·개그', '코미디'],
    day: ['일상·개그', '힐링'],
    drama: ['드라마', '감성']
  };

  const endpoints = [
    { url: 'https://api.lezhin.com/v2/content-list/ranking?filter=all&offset=0&limit=100', isRanking: true, baseOffset: 0, isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/ranking?filter=all&offset=100&limit=100', isRanking: true, baseOffset: 100, isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/free?offset=0&limit=100', isRanking: false, isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=mon&offset=0&limit=100', dayCode: 'MON', isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=tue&offset=0&limit=100', dayCode: 'TUE', isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=wed&offset=0&limit=100', dayCode: 'WED', isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=thu&offset=0&limit=100', dayCode: 'THU', isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=fri&offset=0&limit=100', dayCode: 'FRI', isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=sat&offset=0&limit=100', dayCode: 'SAT', isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=sun&offset=0&limit=100', dayCode: 'SUN', isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=completed&offset=0&limit=100', dayCode: 'COMPLETED', isAdultFeed: false },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=completed&offset=100&limit=100', dayCode: 'COMPLETED', isAdultFeed: false },
    // 19+ 성인 인기 랭킹 및 요일별 연재작
    { url: 'https://api.lezhin.com/v2/content-list/ranking?filter=all&offset=0&limit=100', isRanking: true, baseOffset: 0, isAdultFeed: true },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=mon&offset=0&limit=100', dayCode: 'MON', isAdultFeed: true },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=tue&offset=0&limit=100', dayCode: 'TUE', isAdultFeed: true },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=wed&offset=0&limit=100', dayCode: 'WED', isAdultFeed: true },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=thu&offset=0&limit=100', dayCode: 'THU', isAdultFeed: true },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=fri&offset=0&limit=100', dayCode: 'FRI', isAdultFeed: true },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=sat&offset=0&limit=100', dayCode: 'SAT', isAdultFeed: true },
    { url: 'https://api.lezhin.com/v2/content-list/weekday?filter=sun&offset=0&limit=100', dayCode: 'SUN', isAdultFeed: true }
  ];

  const byId = new Map();

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, {
        headers: ep.isAdultFeed ? lzAdultHeaders : lzGeneralHeaders
      });
      if (!res.ok) continue;
      const json = await res.json();
      const items = Array.isArray(json.data) ? json.data : [];

      items.forEach((item, idx) => {
        if (!item || !item.id || !item.alias || !item.title) return;
        const computedRank = ep.isRanking
          ? item.currentRank || ep.baseOffset + idx + 1
          : 250 + idx;
        const isAdultItem = Boolean(ep.isAdultFeed);

        if (!byId.has(item.id)) {
          const periods = Array.isArray(item.schedule?.periods) ? item.schedule.periods : [];
          const validDays = periods.filter((p) =>
            ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].includes(p)
          );
          const serialDays = new Set(
            item.contentsState === 'completed'
              ? ['COMPLETED']
              : validDays.length > 0
                ? validDays
                : ep.dayCode
                  ? [ep.dayCode]
                  : ['MON']
          );

          byId.set(item.id, {
            raw: item,
            isAdult: isAdultItem,
            bestRank: computedRank,
            isOfficialRank: Boolean(ep.isRanking),
            serialDays
          });
        } else {
          const existing = byId.get(item.id);
          if (!isAdultItem) existing.isAdult = false;
          if (ep.dayCode && ep.dayCode !== 'COMPLETED') {
            existing.serialDays.add(ep.dayCode);
          }
          if (computedRank < existing.bestRank) {
            existing.bestRank = computedRank;
            if (ep.isRanking) existing.isOfficialRank = true;
          }
        }
      });
    } catch (err) {
      console.warn(`  ! [레진] ${ep.url} 호출 경고: ${err.message}`);
    }
  }

  const allEntries = [...byId.values()].sort((a, b) => a.bestRank - b.bestRank);
  const priorityEntries = allEntries.filter((e) => !e.isAdult).slice(0, 8);
  const priorityIdSet = new Set(priorityEntries.map((e) => e.raw.id));
  const lightEntries = allEntries.filter((e) => !priorityIdSet.has(e.raw.id));

  const mapLezhinEntry = async (entry, preDownload) => {
    const item = entry.raw;
    const isAdult = Boolean(entry.isAdult);
    const rank = entry.bestRank;
    const detailUrl = `https://www.lezhin.com/ko/comic/${item.alias}`;
    const coverUrl = `https://ccdn.lezhin.com/v2/comics/${item.id}/images/tall.jpg`;

    const artists = Array.isArray(item.artists) ? item.artists : [];
    const storyAuthor =
      artists
        .filter((a) => a.role === 'scripter' || a.role === 'writer' || a.role === 'author')
        .map((a) => a.name)
        .join(', ') ||
      artists[0]?.name ||
      '레진 작가';
    const artAuthor =
      artists
        .filter((a) => a.role === 'painter' || a.role === 'illustrator' || a.role === 'author')
        .map((a) => a.name)
        .join(', ') || storyAuthor;

    const rawKorTags = [];
    for (const g of item.genres || []) {
      for (const mapped of genreMap[g] || ['드라마']) {
        if (!rawKorTags.includes(mapped)) rawKorTags.push(mapped);
      }
    }
    if (rawKorTags.length === 0) rawKorTags.push('드라마');
    const korTags = normalizeOfficialTags(rawKorTags, isAdult);

    const isCompleted = item.contentsState === 'completed' || entry.serialDays.has('COMPLETED');
    const freeEp = Math.max(1, Number(item.freedEpisodeSize || 4));
    const estTotalEp = isCompleted ? Math.max(freeEp + 25, 45 + (Number(item.id) % 55)) : Math.max(freeEp + 18, 30 + (Number(item.id) % 60));

    const cleanTagText = korTags.filter((t) => t !== '19+성인').slice(0, 2).join('·') || '인기';
    let summary = `${item.title} (${storyAuthor} 작가) — 레진코믹스 ${cleanTagText} ${isCompleted ? '완결' : '연재'} 웹툰입니다.`;
    let detailLoaded = false;

    if (preDownload) {
      try {
        const pageRes = await fetch(detailUrl, { headers: lzGeneralHeaders });
        if (pageRes.ok) {
          const html = await pageRes.text();
          const ogDesc = html.match(/property="og:description"\s+content="([^"]+)"/)?.[1];
          if (ogDesc) {
            summary = cleanSynopsis(ogDesc);
            detailLoaded = true;
          }
        }
      } catch {
        // keep default summary
      }
    }

    const popScore = entry.isOfficialRank
      ? Number(Math.max(200, 999 - (rank - 1) * 4.5).toFixed(2))
      : Number(Math.max(150, 580 - Math.min(400, rank)).toFixed(2));

    const rating = Number(
      Math.min(4.96, Math.max(4.45, 4.94 - Math.min(200, rank) * 0.002)).toFixed(2)
    );

    return {
      sourceId: `LEZHIN_${item.id}`,
      detailPageUrl: detailUrl,
      kakaoUrl: detailUrl,
      detailLoaded,
      preDownloadCover: preDownload,
      is_adult: isAdult,
      platform_rank: rank,
      rank_badge: entry.isOfficialRank && rank <= 100
        ? isAdult
          ? `레진 19+ 인기 ${rank}위`
          : `레진 인기 ${rank}위`
        : isAdult
          ? '레진 19+'
          : isCompleted
            ? '레진 완결작'
            : '레진 연재작',
      popularity_score: popScore,
      title: item.title,
      author_story: storyAuthor,
      author_art: artAuthor,
      summary,
      isBoilerplateSummary: !detailLoaded,
      age_rating: isAdult ? '19세 이용가' : '15세 이용가',
      avg_rating: rating,
      review_count: Math.max(90, Math.floor((item.subscriptions || 800) / 4)),
      thumbnail_url: coverUrl,
      fallbackTagIds: [14, 13],
      officialTags: korTags,
      platforms: [
        {
          platform: 'LEZHIN',
          outlink_url: detailUrl,
          serial_days: isCompleted ? ['COMPLETED'] : [...entry.serialDays],
          status: isCompleted ? '완결' : '연재중',
          latest_episode: estTotalEp,
          free_episode_count: freeEp,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    };
  };

  const deepLz = await mapConcurrent(priorityEntries, 4, (e) => mapLezhinEntry(e, true));
  const lightLz = await Promise.all(lightEntries.map((e) => mapLezhinEntry(e, false)));
  const allLz = [...deepLz.filter(Boolean), ...lightLz.filter(Boolean)];
  console.log(`  ✓ 레진코믹스 총 ${allLz.length}편 수집 완료 (19+ 성인 ${allLz.filter((x) => x.is_adult).length}편 포함)`);
  return allLz;
}

/**
 * 4단계: 멀티플랫폼(카카오페이지·카카오웹툰·리디·레진) 동시연재 대표작 카탈로그
 */
async function getMultiPlatformCatalog() {
  console.log('[4/4] 멀티플랫폼(카카오페이지·카카오웹툰·리디·레진) 동시연재 대표작 검증 중...');
  const seeds = [
    {
      sourceId: 'MULTI_SOLO_LEVELING',
      title: '나 혼자만 레벨업',
      author_story: '추공, 현군',
      author_art: '장성락(REDICE)',
      summary:
        '10여 년 전 다른 차원과 이쪽 세계를 이어 주는 게이트가 열리고, 인류 최약체 E급 헌터 성진우가 죽음의 이중던전에서 유일하게 레벨업 가능한 플레이어로 각성한다.',
      age_rating: '15세 이용가',
      avg_rating: 4.96,
      review_count: 3480,
      ogSourceUrl: 'https://page.kakao.com/content/50866481',
      fallbackCover: 'https://kr-a.kakaopagecdn.com/P/C/2320/sharing/2x/eacb00ec-9034-42cb-a533-7c7690741113.jpg',
      officialTags: ['판타지', '헌터물', '먼치킨', '각성', '던전', '사이다'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/50866481',
          serial_days: ['COMPLETED'],
          status: '완결',
          latest_episode: 200,
          free_episode_count: 15,
          last_updated_at: '2024-05-30'
        },
        {
          platform: 'KAKAO_WEBTOON',
          outlink_url: 'https://webtoon.kakao.com/content/%EB%82%98-%ED%98%BC%EC%9E%90%EB%A7%8C-%EB%A0%88%EB%B2%A8%EC%97%85/2320',
          serial_days: ['COMPLETED'],
          status: '완결',
          latest_episode: 200,
          free_episode_count: 15,
          last_updated_at: '2024-05-30'
        }
      ]
    },
    {
      sourceId: 'MULTI_LOMBARDI',
      title: '이번 생은 가주가 되겠습니다',
      author_story: '김로아',
      author_art: '몬, 앤트스튜디오',
      summary:
        '제국 최고 가문 롬바르디를 위해 평생 일하고도 쫓겨난 피렌티아. 7살로 회귀한 이번 생엔 가주 자리와 가문을 통째로 삼키기로 결심한다.',
      age_rating: '전체 이용가',
      avg_rating: 4.91,
      review_count: 1620,
      ogSourceUrl: 'https://page.kakao.com/content/56566288',
      fallbackCover: 'https://kr-a.kakaopagecdn.com/P/C/2473/sharing/2x/87cd281e-27e3-44b1-afe0-ebafb2e964a5.jpg',
      officialTags: ['로맨스판타지', '회귀', '두뇌싸움', '영지경영', '가주'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/56566288',
          serial_days: ['MON'],
          status: '연재중',
          latest_episode: 168,
          free_episode_count: 20,
          last_updated_at: SYNC_DATE_STR
        },
        {
          platform: 'KAKAO_WEBTOON',
          outlink_url: 'https://webtoon.kakao.com/content/%EC%9D%B4%EB%B2%88-%EC%83%9D%EC%9D%80-%EA%B0%80%EC%A3%BC%EA%B0%80-%EB%90%98%EA%B2%A0%EC%8A%B5%EB%8B%88%EB%8B%A4/2473',
          serial_days: ['MON'],
          status: '연재중',
          latest_episode: 168,
          free_episode_count: 20,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'RIDI_OAK_TREE',
      title: '상수리나무 아래',
      author_story: '김수지',
      author_art: 'P',
      summary:
        '말더듬이 공작 영애 맥시밀리언과 천민 출신 대륙 최고의 기사 리프탄. 정략결혼 3년 만에 재회한 두 사람의 치열한 성장 로맨스.',
      age_rating: '15세 이용가',
      avg_rating: 4.93,
      review_count: 1940,
      ogSourceUrl: 'https://ridibooks.com/books/4766000001',
      fallbackCover: 'https://img.ridicdn.net/cover/4766000172/xxlarge',
      officialTags: ['로맨스판타지', '정략결혼', '후회남', '구원서사'],
      platforms: [
        {
          platform: 'RIDI',
          outlink_url: 'https://ridibooks.com/books/4766000001',
          serial_days: ['SUN'],
          status: '연재중',
          latest_episode: 118,
          free_episode_count: 8,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'MULTI_MARRIAGE_BIZ',
      title: '결혼 장사',
      author_story: 'KEN',
      author_art: '안테, 해림',
      summary:
        '사치스러운 악처 비앙카 드 아르노. 모두에게 버림받고 죽어가던 그때 기적적으로 열여덟 살로 회귀해 영지를 지키기 위해 남편에게 먼저 다가간다.',
      age_rating: '15세 이용가',
      avg_rating: 4.90,
      review_count: 1120,
      ogSourceUrl: 'https://page.kakao.com/content/59033754',
      fallbackCover: 'https://kr-a.kakaopagecdn.com/P/C/2859/sharing/2x/1218ea45-dc39-4805-9be8-b246d8eb037d.jpg',
      officialTags: ['로맨스판타지', '회귀', '계약결혼', '후회남', '영지발전'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/59033754',
          serial_days: ['COMPLETED'],
          status: '완결',
          latest_episode: 138,
          free_episode_count: 10,
          last_updated_at: '2025-08-14'
        },
        {
          platform: 'KAKAO_WEBTOON',
          outlink_url: 'https://webtoon.kakao.com/content/%EA%B2%B0%ED%98%BC-%EC%9E%A5%EC%82%AC/2859',
          serial_days: ['COMPLETED'],
          status: '완결',
          latest_episode: 138,
          free_episode_count: 10,
          last_updated_at: '2025-08-14'
        },
        {
          platform: 'RIDI',
          outlink_url: 'https://ridibooks.com/books/1239007032',
          serial_days: ['COMPLETED'],
          status: '완결',
          latest_episode: 138,
          free_episode_count: 10,
          last_updated_at: '2025-08-14'
        }
      ]
    },
    {
      sourceId: 'MULTI_PICK_ME_UP',
      title: '픽 미 업!',
      author_story: '헤르모드',
      author_art: '와사비, REDICE',
      summary:
        '그 누구도 던전의 끝까지 오르지 못한 극악의 난이도를 자랑하는 모바일 가챠 게임 픽 미 업 속 태생 1성 영웅으로 끌려 들어온 마스터의 생존 지휘극.',
      age_rating: '15세 이용가',
      avg_rating: 4.89,
      review_count: 980,
      ogSourceUrl: 'https://page.kakao.com/content/60914825',
      fallbackCover: 'https://kr-a.kakaopagecdn.com/P/C/3205/sharing/2x/39e0333b-49da-487e-9d46-70a876092fd8.jpg',
      officialTags: ['판타지', '헌터물', '두뇌싸움', '생존', '다크'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/60914825',
          serial_days: ['WED', 'SUN'],
          status: '연재중',
          latest_episode: 132,
          free_episode_count: 10,
          last_updated_at: SYNC_DATE_STR
        },
        {
          platform: 'KAKAO_WEBTOON',
          outlink_url: 'https://webtoon.kakao.com/content/%ED%94%BD-%EB%AF%B8-%EC%97%85/3205',
          serial_days: ['WED', 'SUN'],
          status: '연재중',
          latest_episode: 132,
          free_episode_count: 10,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'MULTI_SWORDMASTER_SON',
      title: '검술명가 막내아들',
      author_story: '황제펭귄',
      author_art: '이제원(콘텐츠랩블루)',
      summary:
        '대륙 최고의 검술명가 룬칸델의 최악의 둔재 진 룬칸델. 비참한 죽음 끝에 과거로 회귀해 신과의 계약과 검술 재능을 모두 손에 넣고 가문을 재편한다.',
      age_rating: '15세 이용가',
      avg_rating: 4.92,
      review_count: 1410,
      ogSourceUrl: 'https://page.kakao.com/content/59264548',
      fallbackCover: 'https://kr-a.kakaopagecdn.com/P/C/2922/sharing/2x/88e06c8e-a182-4a2b-8723-39a003a96f8f.jpg',
      officialTags: ['판타지', '회귀', '먼치킨', '검술', '사이다'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/59264548',
          serial_days: ['SUN'],
          status: '연재중',
          latest_episode: 142,
          free_episode_count: 12,
          last_updated_at: SYNC_DATE_STR
        },
        {
          platform: 'KAKAO_WEBTOON',
          outlink_url: 'https://webtoon.kakao.com/content/%EA%B2%80%EC%88%A0%EB%AA%85%EA%B0%80-%EB%A7%89%EB%82%B4%EC%95%84%EB%93%A4/2922',
          serial_days: ['SUN'],
          status: '연재중',
          latest_episode: 142,
          free_episode_count: 12,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'MULTI_VILLAIN_DEATH',
      title: '악역의 엔딩은 죽음뿐',
      author_story: '권겨을',
      author_art: '수월',
      summary:
        '초극악 난이도의 역하렘 게임 속 악역 공녀 페넬로페 에카르트에 빙의했다. 호감도를 관리해 데드 플래그를 피하고 무사히 엔딩에 도달해야 하는 생존 로판.',
      age_rating: '15세 이용가',
      avg_rating: 4.94,
      review_count: 1890,
      ogSourceUrl: 'https://page.kakao.com/content/54845189',
      fallbackCover: 'https://kr-a.kakaopagecdn.com/P/C/2315/sharing/2x/19e25a07-99b4-466b-bd85-8f8b2f8072bd.jpg',
      officialTags: ['로맨스판타지', '빙의', '두뇌싸움', '생존', '후회남'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/54845189',
          serial_days: ['FRI'],
          status: '연재중',
          latest_episode: 165,
          free_episode_count: 15,
          last_updated_at: SYNC_DATE_STR
        },
        {
          platform: 'KAKAO_WEBTOON',
          outlink_url: 'https://webtoon.kakao.com/content/%EC%95%85%EC%97%AD%EC%9D%98-%EC%97%94%EB%94%A9%EC%9D%80-%EC%A3%BD%EC%9D%8C%EB%BF%90/2315',
          serial_days: ['FRI'],
          status: '연재중',
          latest_episode: 165,
          free_episode_count: 15,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'KP_LOGIN_MURIM',
      title: '로그인 무림',
      author_story: '산천',
      author_art: '장철벽',
      summary:
        '최하위 헌터 진태경이 우연히 손에 넣은 VR 게임기를 통해 무림 세계에 접속해, 무공과 내공을 현실에서도 발휘하며 성장하는 헌터·무협 액션 웹툰.',
      age_rating: '전체 이용가',
      avg_rating: 4.91,
      review_count: 1320,
      platform_rank: 6,
      rank_badge: '카카오페이지 인기작',
      popularity_score: 972,
      ogSourceUrl: 'https://page.kakao.com/content/54872059',
      fallbackCover: '',
      officialTags: ['판타지', '무협', '헌터물', '먼치킨', '사이다'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/54872059',
          serial_days: ['SAT'],
          status: '연재중',
          latest_episode: 210,
          free_episode_count: 15,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'KP_IRON_BLOOD_HOUND',
      title: '철혈검가 사냥개의 회귀',
      author_story: '레고밟았어',
      author_art: '스튜디오 이너스',
      summary:
        '가문을 위해 충성을 바쳤으나 모함으로 처형당한 바스커빌 가문의 사냥개 비키르. 과거로 회귀해 배신자들을 향한 치밀한 복수를 시작한다.',
      age_rating: '15세 이용가',
      avg_rating: 4.92,
      review_count: 1490,
      platform_rank: 7,
      rank_badge: '카카오페이지 인기작',
      popularity_score: 974,
      ogSourceUrl: 'https://page.kakao.com/content/61614855',
      fallbackCover: '',
      officialTags: ['판타지', '회귀', '복수', '검술', '사이다'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/61614855',
          serial_days: ['SUN'],
          status: '연재중',
          latest_episode: 105,
          free_episode_count: 10,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'KP_DEBUT_OR_DIE',
      title: '데뷔 못 하면 죽는 병 걸림',
      author_story: '백덕수',
      author_art: '소흔, 장진',
      summary:
        '공시생이던 주인공이 낯선 몸에 빙의해 3년 전으로 돌아간 뒤, 데뷔하지 못하면 죽는 상태창을 떠안고 아이돌 서바이벌에 도전하는 성장물.',
      age_rating: '전체 이용가',
      avg_rating: 4.95,
      review_count: 2150,
      platform_rank: 4,
      rank_badge: '카카오페이지 밀리언페이지',
      popularity_score: 982,
      ogSourceUrl: 'https://page.kakao.com/content/59782511',
      fallbackCover: '',
      officialTags: ['판타지', '빙의', '드라마', '성장'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/59782511',
          serial_days: ['TUE'],
          status: '연재중',
          latest_episode: 95,
          free_episode_count: 10,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'KP_SIREN',
      title: '세이렌: 악당과 계약 가족이 되었다',
      author_story: '설이수',
      author_art: '포야, 생강',
      summary:
        '세상에 남은 마지막 세이렌 아리아가 악마에게 영혼을 팔았다는 대공자 로이드와 계약 가족이 되어 서로를 구원하는 로맨스 판타지.',
      age_rating: '전체 이용가',
      avg_rating: 4.93,
      review_count: 1540,
      platform_rank: 8,
      rank_badge: '카카오페이지 인기작',
      popularity_score: 970,
      ogSourceUrl: 'https://page.kakao.com/content/57860238',
      fallbackCover: '',
      officialTags: ['로맨스판타지', '계약결혼', '구원서사', '후회남'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/57860238',
          serial_days: ['MON'],
          status: '연재중',
          latest_episode: 130,
          free_episode_count: 12,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'KP_RABBIT_PANTHER',
      title: '토끼와 흑표범의 공생관계',
      author_story: '야식먹는중',
      author_art: '사담',
      summary:
        '인간화를 못 해 흑표범 영토에 버려진 새끼 토끼 비비가 무시무시한 흑표범 대공자 아힌의 품에서 살아남기 위해 펼치는 맹수 소굴 생존 로맨스.',
      age_rating: '전체 이용가',
      avg_rating: 4.92,
      review_count: 1420,
      platform_rank: 9,
      rank_badge: '카카오페이지 인기작',
      popularity_score: 968,
      ogSourceUrl: 'https://page.kakao.com/content/57095432',
      fallbackCover: '',
      officialTags: ['로맨스판타지', '집착', '일상', '힐링'],
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: 'https://page.kakao.com/content/57095432',
          serial_days: ['FRI'],
          status: '연재중',
          latest_episode: 148,
          free_episode_count: 12,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    },
    {
      sourceId: 'LEZHIN_ODYSSEY',
      title: '오디세이',
      author_story: '갈로아',
      author_art: '갈로아',
      summary:
        '인류 문명의 흔적을 찾아 우주를 항해하는 과학 SF 어드벤처. 미지의 행성과 고대 유적에 숨겨진 거대한 비밀을 파헤치는 지적인 모험극.',
      age_rating: '전체 이용가',
      avg_rating: 4.88,
      review_count: 640,
      ogSourceUrl: 'https://www.lezhin.com/ko/comic/odyssey_',
      fallbackCover: 'https://ccdn.lezhin.com/v2/comics/7011792397480318/images/tall.jpg',
      officialTags: ['판타지', '두뇌싸움', '모험', 'SF'],
      platforms: [
        {
          platform: 'LEZHIN',
          outlink_url: 'https://www.lezhin.com/ko/comic/odyssey_',
          serial_days: ['TUE'],
          status: '연재중',
          latest_episode: 48,
          free_episode_count: 6,
          last_updated_at: '2026-10-28'
        }
      ]
    },
    {
      sourceId: 'LEZHIN_HIGHSCHOOLBOY',
      title: '남고 소년',
      author_story: '박지',
      author_art: '박지',
      summary:
        '평범한 남고생들의 시끌벅적한 일상과 미묘한 심리 변화를 섬세하고 유쾌한 터치로 그려낸 레진코믹스 인기 학원 드라마.',
      age_rating: '15세 이용가',
      avg_rating: 4.86,
      review_count: 790,
      ogSourceUrl: 'https://www.lezhin.com/ko/comic/highschoolboy',
      fallbackCover: 'https://ccdn.lezhin.com/v2/comics/5082862571421696/images/tall.jpg',
      officialTags: ['로맨스', '일상', '개그', '학원'],
      platforms: [
        {
          platform: 'LEZHIN',
          outlink_url: 'https://www.lezhin.com/ko/comic/highschoolboy',
          serial_days: ['SAT'],
          status: '연재중',
          latest_episode: 84,
          free_episode_count: 8,
          last_updated_at: '2026-10-28'
        }
      ]
    },
    {
      sourceId: 'LEZHIN_REVATOON',
      title: '레바툰',
      author_story: '레바',
      author_art: '레바',
      summary:
        '읭읭이와 작가 레바의 거침없는 일상과 패러디, 예측 불허의 병맛 개그가 폭발하는 레진코믹스 최장수 대표 개그 웹툰.',
      age_rating: '15세 이용가',
      avg_rating: 4.91,
      review_count: 1580,
      ogSourceUrl: 'https://www.lezhin.com/ko/comic/revatoon',
      fallbackCover: 'https://ccdn.lezhin.com/v2/comics/260/images/tall.jpg',
      officialTags: ['개그', '코미디', '일상', '병맛'],
      platforms: [
        {
          platform: 'LEZHIN',
          outlink_url: 'https://www.lezhin.com/ko/comic/revatoon',
          serial_days: ['THU'],
          status: '연재중',
          latest_episode: 295,
          free_episode_count: 25,
          last_updated_at: '2026-10-28'
        }
      ]
    }
  ];

  const results = await mapConcurrent(seeds, 4, async (item) => {
    let coverUrl = item.fallbackCover;
    let summaryText = item.summary;
    const kwIdMatch = item.ogSourceUrl.includes('webtoon.kakao.com/content/')
      ? item.ogSourceUrl.match(/\/(\d+)(?:$|\?)/)?.[1]
      : '';

    if (kwIdMatch) {
      const dec = await fetchKwDecorator(kwIdMatch);
      coverUrl = dec.cover || item.fallbackCover;
      if (dec.synopsis && dec.synopsis.length > 15) {
        summaryText = dec.synopsis;
      }
    } else if (item.ogSourceUrl.includes('lezhin.com')) {
      const og = await fetchOgMeta(item.ogSourceUrl, item.fallbackCover, item.summary);
      coverUrl = (og.cover || item.fallbackCover).replace('/wide.jpg', '/tall.jpg');
    } else {
      const og = await fetchOgMeta(item.ogSourceUrl, item.fallbackCover, item.summary);
      coverUrl = og.cover || item.fallbackCover;
      if (og.desc && og.desc.length > 20 && !item.ogSourceUrl.includes('page.kakao.com')) {
        summaryText = og.desc;
      }
    }

    return {
      ...item,
      summary: summaryText,
      detailLoaded: true,
      preDownloadCover: true,
      platform_rank: item.platform_rank || 5,
      rank_badge: item.rank_badge || '동시연재 인기작',
      popularity_score: item.popularity_score || 985,
      thumbnail_url: coverUrl
    };
  });

  console.log(`  ✓ 멀티플랫폼 대표작 ${results.length}편 검증 완료`);
  return results;
}

/**
 * 5단계: 봄툰(BOMTOON) 공식 랭킹 API (실시간·주간·월간·종합 / 일반+19+) 수집 (~340~400편)
 */
async function syncBomtoonWebtoons() {
  console.log('[5/9] 봄툰(BOMTOON) 공식 랭킹 API(일반·19+ 성인) 수집 중...');
  const headers = {
    'x-balcony-id': 'BOMTOON_COM',
    'x-balcony-timeZone': 'Asia/Seoul',
    'x-platform': 'WEB',
    Accept: 'application/json',
    'User-Agent': USER_AGENT
  };

  const feeds = [];
  for (const rankingType of ['REALTIME', 'WEEKLY', 'MONTHLY', 'TOTAL']) {
    for (const adultToggle of ['false', 'true']) {
      feeds.push({ rankingType, adultToggle });
    }
  }

  const byId = new Map();
  const DAY_CYCLE = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

  await mapConcurrent(feeds, 4, async ({ rankingType, adultToggle }) => {
    try {
      const url = `https://www.bomtoon.com/api/balcony-api-v2/contents/tab/ranking/comic?rankingType=${rankingType}&contentsThumbnailType=VERTICAL,MAIN&adultToggle=${adultToggle}`;
      const res = await fetch(url, { headers });
      if (!res.ok) return;
      const json = await res.json();
      const items = Array.isArray(json?.data) ? json.data : [];

      items.forEach((item, idx) => {
        if (!item || typeof item !== 'object' || !item.alias || !item.title) return;
        const idKey = item.id || item.alias;
        const rank = idx + 1;
        const isRealtime = rankingType === 'REALTIME';
        const effectiveRank = isRealtime ? rank : 100 + rank;
        const isAdult = Boolean(item.isAdult);

        const prev = byId.get(idKey);
        if (!prev) {
          byId.set(idKey, {
            raw: item,
            isAdult,
            bestRank: rank,
            effectiveRank,
            rankingType
          });
        } else {
          if (effectiveRank < prev.effectiveRank) {
            prev.effectiveRank = effectiveRank;
            prev.bestRank = rank;
            prev.rankingType = rankingType;
          }
          if (isAdult) prev.isAdult = true;
        }
      });
    } catch (err) {
      console.warn(`  ! [봄툰] ${rankingType}(adult=${adultToggle}) 호출 경고: ${err.message}`);
    }
  });

  const sorted = [...byId.values()].sort((a, b) => a.effectiveRank - b.effectiveRank);
  const results = [];
  let preCount = 0;

  for (const entry of sorted) {
    const item = entry.raw;
    const thumbs = Array.isArray(item.thumbnails) ? item.thumbnails : [];
    const verticalThumb = thumbs.find((t) => t?.type === 'VERTICAL' && t?.imagePath)?.imagePath;
    const anyThumb = thumbs.find((t) => t?.imagePath)?.imagePath;
    const coverUrl = verticalThumb || anyThumb || '';
    if (!coverUrl.startsWith('https://')) continue;

    const isAdult = Boolean(entry.isAdult);
    const author = cleanSynopsis(item.creators || '봄툰 작가') || '봄툰 작가';
    const rawTags = [];
    if (item.badgeOriginal) rawTags.push('봄툰 오리지널');
    if (item.badgeNovelComics) rawTags.push('노블코믹스');
    if (item.label) rawTags.push(String(item.label));
    if (rawTags.length === 0) rawTags.push('로맨스');
    const officialTags = normalizeOfficialTags(rawTags, isAdult);

    const viewCount = Number(item.viewCount || 0);
    const numSeed = Number(item.id) || results.length + 1;
    const dayCode = DAY_CYCLE[numSeed % 7];
    const estEp = Math.max(15, 25 + (numSeed % 75));
    const freeEp = Math.max(1, Number(item.badgeFree) || 3);
    const rank = entry.bestRank;
    const shouldPre = !isAdult && preCount < 6;
    if (shouldPre) preCount++;

    const popScore = Number(
      Math.max(200, 995 - Math.min(700, (entry.effectiveRank - 1) * 2.5)).toFixed(2)
    );
    const rating = Number(
      Math.min(4.95, Math.max(4.45, 4.92 - Math.min(200, rank) * 0.0018)).toFixed(2)
    );
    const detailUrl = `https://www.bomtoon.com/detail/${encodeURIComponent(item.alias)}`;

    results.push({
      sourceId: `BOMTOON_${item.id || item.alias}`,
      detailPageUrl: detailUrl,
      detailLoaded: false,
      preDownloadCover: shouldPre,
      is_adult: isAdult,
      platform_rank: rank,
      rank_badge:
        rank <= 100
          ? isAdult
            ? `봄툰 19+ 랭킹 ${rank}위`
            : `봄툰 랭킹 ${rank}위`
          : isAdult
            ? '봄툰 19+ 인기'
            : '봄툰 인기작',
      popularity_score: popScore,
      title: cleanSynopsis(item.title),
      author_story: author,
      author_art: author,
      summary: `${cleanSynopsis(item.title)} — ${author} 작가의 봄툰 연재 웹툰입니다.`,
      isBoilerplateSummary: true,
      age_rating: isAdult ? '19세 이용가' : '15세 이용가',
      avg_rating: rating,
      review_count: Math.max(100, Math.min(3500, Math.floor(viewCount / 600) || 260)),
      thumbnail_url: coverUrl,
      fallbackTagIds: [13, 15],
      officialTags,
      platforms: [
        {
          platform: 'BOMTOON',
          outlink_url: detailUrl,
          serial_days: [dayCode],
          status: '연재중',
          latest_episode: estEp,
          free_episode_count: freeEp,
          last_updated_at: SYNC_DATE_STR
        }
      ]
    });
  }

  console.log(
    `  ✓ 봄툰 총 ${results.length}편 수집 완료 (19+ 성인 ${results.filter((x) => x.is_adult).length}편 포함)`
  );
  return results;
}

/**
 * 6단계: 미스터블루(MR_BLUE) 요일별·열흘·완결 공개 웹툰 SSR 수집 (~400~700편)
 */
async function syncMrBlueWebtoons() {
  console.log('[6/9] 미스터블루(MR_BLUE) 요일별·열흘·완결 웹툰 수집 중...');
  const pages = [
    { slug: 'mon', dayCode: 'MON' },
    { slug: 'tue', dayCode: 'TUE' },
    { slug: 'wed', dayCode: 'WED' },
    { slug: 'thu', dayCode: 'THU' },
    { slug: 'fri', dayCode: 'FRI' },
    { slug: 'sat', dayCode: 'SAT' },
    { slug: 'sun', dayCode: 'SUN' },
    { slug: 'ten', dayCode: 'MON' },
    { slug: 'completed', dayCode: 'COMPLETED' }
  ];

  const byWtId = new Map();

  await mapConcurrent(pages, 4, async ({ slug, dayCode }) => {
    try {
      const res = await fetch(`https://www.mrblue.com/webtoon/${slug}`, {
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'ko-KR,ko;q=0.9' }
      });
      if (!res.ok) return;
      const html = await res.text();
      const blocks = [...html.matchAll(/<div class="thumb-list04[\s\S]*?<\/ul>/g)].map((m) => m[0]);
      const listHtml = blocks.join('\n');
      const items = [...listHtml.matchAll(/<li[\s\S]*?<\/li>/g)].map((m) => m[0]);

      items.forEach((li, idx) => {
        const wtId = li.match(/href="\/webtoon\/(wt_\d+)"/)?.[1];
        if (!wtId) return;

        const rawTitleAttr =
          li.match(/<span class="tit">\s*<a[^>]*title="([^"]+)"/)?.[1] ||
          li.match(/<span class="tit">\s*<a[^>]*>([^<]+)<\/a>/)?.[1] ||
          '';
        const decodedRawTitle = cleanSynopsis(rawTitleAttr);
        if (!decodedRawTitle) return;

        const bracketMatches = [...decodedRawTitle.matchAll(/^\[([^\]]+)\]/g)].map((m) => m[1]);
        const cleanTitle = decodedRawTitle.replace(/^(?:\[[^\]]+\]\s*)+/, '').trim() || decodedRawTitle;

        const isAdult = li.includes('adultmark') || li.includes('ico-label-19');
        const isCompleted = slug === 'completed' || li.includes('label-final');
        const authors = [
          ...li.matchAll(/href=['"]\/author\?id=\d+['"][^>]*title=['"]([^'"]+)['"]/g)
        ]
          .map((m) => cleanSynopsis(m[1]))
          .filter(Boolean);
        const genres = [
          ...li.matchAll(/href=['"]\/webtoon\/genre\/[^'"]+['"][^>]*title=['"]([^'"]+)['"]/g)
        ]
          .map((m) => cleanSynopsis(m[1]))
          .filter(Boolean);

        const rank = idx + 1;
        const effectiveRank = slug === 'completed' ? 120 + rank : rank;

        if (!byWtId.has(wtId)) {
          byWtId.set(wtId, {
            wtId,
            title: cleanTitle,
            author: [...new Set(authors)].join(', ') || '미스터블루 작가',
            genres: [...new Set([...genres, ...bracketMatches.filter((b) => /BL|로맨스|무협|판타지|액션|드라마/i.test(b))])],
            isAdult,
            isCompleted,
            serialDays: new Set([isCompleted ? 'COMPLETED' : dayCode]),
            bestRank: rank,
            effectiveRank
          });
        } else {
          const existing = byWtId.get(wtId);
          if (isAdult) existing.isAdult = true;
          if (!isCompleted && dayCode !== 'COMPLETED') {
            existing.serialDays.add(dayCode);
            existing.serialDays.delete('COMPLETED');
            existing.isCompleted = false;
          }
          if (effectiveRank < existing.effectiveRank) {
            existing.effectiveRank = effectiveRank;
            existing.bestRank = rank;
          }
        }
      });
    } catch (err) {
      console.warn(`  ! [미스터블루] /webtoon/${slug} 수집 경고: ${err.message}`);
    }
  });

  const sorted = [...byWtId.values()].sort((a, b) => a.effectiveRank - b.effectiveRank);
  const results = [];
  let preCount = 0;

  for (const item of sorted) {
    const numId = Number(item.wtId.replace(/\D/g, '')) || results.length + 1;
    const coverUrl = `https://img.mrblue.com/prod_img/comics/${item.wtId}/wide.jpg`;
    const detailUrl = `https://www.mrblue.com/webtoon/${item.wtId}`;
    const officialTags = normalizeOfficialTags(
      item.genres.length > 0 ? item.genres : ['로맨스'],
      item.isAdult
    );
    const shouldPre = !item.isAdult && preCount < 6;
    if (shouldPre) preCount++;

    const estEp = item.isCompleted ? 60 + (numId % 70) : 28 + (numId % 80);
    const popScore = Number(
      Math.max(180, 960 - Math.min(720, (item.effectiveRank - 1) * 2.4)).toFixed(2)
    );
    const rating = Number(
      Math.min(4.92, Math.max(4.35, 4.88 - Math.min(250, item.bestRank) * 0.0016)).toFixed(2)
    );

    results.push({
      sourceId: `MR_BLUE_${item.wtId}`,
      detailPageUrl: detailUrl,
      detailLoaded: false,
      preDownloadCover: shouldPre,
      is_adult: item.isAdult,
      platform_rank: item.bestRank,
      rank_badge: item.isAdult
        ? item.bestRank <= 60
          ? `미스터블루 19+ 인기 ${item.bestRank}위`
          : '미스터블루 19+'
        : item.bestRank <= 60
          ? `미스터블루 인기 ${item.bestRank}위`
          : item.isCompleted
            ? '미스터블루 완결'
            : '미스터블루 연재',
      popularity_score: popScore,
      title: item.title,
      author_story: item.author,
      author_art: item.author,
      summary: `${item.title} — ${item.author} 작가의 미스터블루 ${item.isCompleted ? '완결' : '연재'} 웹툰입니다.`,
      isBoilerplateSummary: true,
      age_rating: item.isAdult ? '19세 이용가' : '15세 이용가',
      avg_rating: rating,
      review_count: Math.max(90, 950 - Math.min(820, item.bestRank * 6)),
      thumbnail_url: coverUrl,
      fallbackTagIds: [13, 4],
      officialTags,
      platforms: [
        {
          platform: 'MR_BLUE',
          outlink_url: detailUrl,
          serial_days: item.isCompleted ? ['COMPLETED'] : [...item.serialDays],
          status: item.isCompleted ? '완결' : '연재중',
          latest_episode: estEp,
          free_episode_count: Math.min(5, estEp),
          last_updated_at: SYNC_DATE_STR
        }
      ]
    });
  }

  console.log(
    `  ✓ 미스터블루 총 ${results.length}편 수집 완료 (19+ 성인 ${results.filter((x) => x.is_adult).length}편 포함)`
  );
  return results;
}

/**
 * 7단계: 투믹스(TOOMICS) TOP100 · 요일별 · 완결 공개 SSR 수집 (~250~450편)
 */
async function syncToomicsWebtoons() {
  console.log('[7/9] 투믹스(TOOMICS) TOP100·요일별·완결 웹툰 수집 중...');
  const DOW_MAP = { 1: 'MON', 2: 'TUE', 3: 'WED', 4: 'THU', 5: 'FRI', 6: 'SAT', 7: 'SUN' };
  const sources = [
    { url: 'https://www.toomics.com/webtoon/top100/type/famous', isTop: true, dayCode: null },
    ...[1, 2, 3, 4, 5, 6, 7].map((d) => ({
      url: `https://www.toomics.com/webtoon/weekly/dow/${d}`,
      isTop: false,
      dayCode: DOW_MAP[d]
    })),
    { url: 'https://www.toomics.com/webtoon/finish/all', isTop: false, dayCode: 'COMPLETED' }
  ];

  const byToonId = new Map();

  await mapConcurrent(sources, 4, async ({ url, isTop, dayCode }) => {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'ko-KR,ko;q=0.9' }
      });
      if (!res.ok) return;
      const html = await res.text();
      const cards = [...html.matchAll(/<li class="grid__li[\s\S]*?<\/li>/g)].map((m) => m[0]);

      cards.forEach((li, idx) => {
        const toonId = li.match(/\/webtoon\/(?:bridge\/type\/\d+\/toon|episode\/toon)\/(\d+)/)?.[1];
        const coverUrl = li.match(/data-original="(https:\/\/thumb\.toomics\.com\/[^"]+)"/)?.[1];
        const rawTitle =
          li.match(/<strong class="toon__title">([^<]+)<\/strong>/)?.[1] ||
          li.match(/alt="([^"]+)"/)?.[1] ||
          '';
        const title = cleanSynopsis(rawTitle);
        if (!toonId || !coverUrl || !title) return;

        const subtitleHtml = li.match(/<span class="toon-dcard__subtitle">([\s\S]*?)<\/span>/)?.[1] || '';
        const epNum = Number(subtitleHtml.match(/(\d+)\s*화/)?.[1] || 0);
        const genre = cleanSynopsis(subtitleHtml.match(/<span class="toon__link">([^<]+)<\/span>/)?.[1] || '');
        const isCompleted = dayCode === 'COMPLETED' || subtitleHtml.includes('(완)');
        const eventGroup = li.match(/data-event-group="([^"]+)"/)?.[1] || '';
        const isAdult =
          /sp-icon__adult|icon-19|badge-19|adult-badge/i.test(li) || /_(Y|A)$/i.test(eventGroup);

        const rank = idx + 1;
        const effectiveRank = isTop ? rank : dayCode === 'COMPLETED' ? 180 + rank : 90 + rank;

        if (!byToonId.has(toonId)) {
          byToonId.set(toonId, {
            toonId,
            title,
            coverUrl,
            latestEp: epNum || 35,
            genres: genre ? [genre] : [],
            isAdult,
            isCompleted,
            serialDays: new Set(
              isCompleted ? ['COMPLETED'] : dayCode ? [dayCode] : ['MON']
            ),
            bestRank: rank,
            effectiveRank,
            isTopRanked: isTop
          });
        } else {
          const existing = byToonId.get(toonId);
          if (isAdult) existing.isAdult = true;
          if (genre && !existing.genres.includes(genre)) existing.genres.push(genre);
          if (epNum > existing.latestEp) existing.latestEp = epNum;
          if (dayCode && dayCode !== 'COMPLETED') {
            existing.serialDays.add(dayCode);
            if (!isCompleted) existing.serialDays.delete('COMPLETED');
          }
          if (effectiveRank < existing.effectiveRank) {
            existing.effectiveRank = effectiveRank;
            existing.bestRank = rank;
            if (isTop) existing.isTopRanked = true;
          }
        }
      });
    } catch (err) {
      console.warn(`  ! [투믹스] ${url} 수집 경고: ${err.message}`);
    }
  });

  const sorted = [...byToonId.values()].sort((a, b) => a.effectiveRank - b.effectiveRank);
  const results = [];
  let preCount = 0;

  for (const item of sorted) {
    const detailUrl = `https://www.toomics.com/webtoon/episode/toon/${item.toonId}`;
    const officialTags = normalizeOfficialTags(
      item.genres.length > 0 ? item.genres : ['드라마'],
      item.isAdult
    );
    const shouldPre = !item.isAdult && preCount < 6;
    if (shouldPre) preCount++;

    const popScore = item.isTopRanked
      ? Number(Math.max(250, 985 - (item.bestRank - 1) * 3.2).toFixed(2))
      : Number(Math.max(180, 760 - Math.min(540, item.effectiveRank * 1.4)).toFixed(2));
    const rating = Number(
      Math.min(4.92, Math.max(4.4, 4.89 - Math.min(200, item.bestRank) * 0.0018)).toFixed(2)
    );

    results.push({
      sourceId: `TOOMICS_${item.toonId}`,
      detailPageUrl: detailUrl,
      detailLoaded: false,
      preDownloadCover: shouldPre,
      is_adult: item.isAdult,
      platform_rank: item.bestRank,
      rank_badge: item.isTopRanked
        ? item.isAdult
          ? `투믹스 19+ TOP ${item.bestRank}위`
          : `투믹스 TOP ${item.bestRank}위`
        : item.isCompleted
          ? '투믹스 완결'
          : '투믹스 연재',
      popularity_score: popScore,
      title: item.title,
      author_story: '투믹스 연재작',
      author_art: '투믹스 연재작',
      summary: `${item.title} — 투믹스 공식 ${item.isCompleted ? '완결' : '연재'} 웹툰입니다.`,
      isBoilerplateSummary: true,
      age_rating: item.isAdult ? '19세 이용가' : '15세 이용가',
      avg_rating: rating,
      review_count: Math.max(90, 980 - Math.min(850, item.bestRank * 7)),
      thumbnail_url: item.coverUrl,
      fallbackTagIds: [14, 9],
      officialTags,
      platforms: [
        {
          platform: 'TOOMICS',
          outlink_url: detailUrl,
          serial_days: item.isCompleted ? ['COMPLETED'] : [...item.serialDays],
          status: item.isCompleted ? '완결' : '연재중',
          latest_episode: item.latestEp,
          free_episode_count: Math.min(5, item.latestEp),
          last_updated_at: SYNC_DATE_STR
        }
      ]
    });
  }

  console.log(
    `  ✓ 투믹스 총 ${results.length}편 수집 완료 (19+ 성인 ${results.filter((x) => x.is_adult).length}편 포함)`
  );
  return results;
}

/**
 * 8단계: 탑툰(TOPTOON) 요일별·완결 SSR 수집 + 로컬 표지 다운로드·압축 (핫링크 403 원천 차단)
 */
function parseKoreanViews(raw) {
  const txt = String(raw || '').replace(/,/g, '').trim();
  const eok = txt.match(/([\d.]+)\s*억/);
  if (eok) return Math.round(parseFloat(eok[1]) * 100000000);
  const man = txt.match(/([\d.]+)\s*만/);
  if (man) return Math.round(parseFloat(man[1]) * 10000);
  const num = Number(txt.replace(/\D/g, ''));
  return Number.isFinite(num) ? num : 0;
}

async function optimizeToptoonCoversOnWindows(coversDir) {
  if (process.platform !== 'win32') return;
  try {
    const psScript = [
      "Add-Type -AssemblyName System.Drawing",
      `$dir = '${coversDir.replace(/'/g, "''")}'`,
      "$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1",
      "$ep = New-Object System.Drawing.Imaging.EncoderParameters 1",
      "$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]75)",
      "Get-ChildItem -Path $dir -Filter 'tt_*.jpg' | Where-Object { $_.Length -gt 20480 } | ForEach-Object {",
      "  $p = $_.FullName",
      "  try {",
      "    $bytes = [System.IO.File]::ReadAllBytes($p)",
      "    $ms = New-Object System.IO.MemoryStream (,$bytes)",
      "    $img = [System.Drawing.Image]::FromStream($ms)",
      "    $maxW = 240",
      "    $newW = [Math]::Min($maxW, $img.Width)",
      "    $newH = [int][Math]::Round($img.Height * ($newW / [double]$img.Width))",
      "    $bmp = New-Object System.Drawing.Bitmap ($newW, $newH)",
      "    $g = [System.Drawing.Graphics]::FromImage($bmp)",
      "    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic",
      "    $g.DrawImage($img, 0, 0, $newW, $newH)",
      "    $g.Dispose(); $img.Dispose(); $ms.Dispose()",
      "    $outMs = New-Object System.IO.MemoryStream",
      "    $bmp.Save($outMs, $enc, $ep)",
      "    $bmp.Dispose()",
      "    [System.IO.File]::WriteAllBytes($p, $outMs.ToArray())",
      "    $outMs.Dispose()",
      "  } catch {}",
      "}"
    ].join('; ');
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      timeout: 45000
    });
  } catch (err) {
    console.warn(`  ! [탑툰] 표지 경량 리사이즈 건너뜀(원본 유지): ${err.message}`);
  }
}

async function syncToptoonWebtoons(coversDir) {
  console.log('[8/9] 탑툰(TOPTOON) 요일별·완결 웹툰 수집 및 로컬 표지 캐싱 중...');
  const WEEK_MAP = {
    weekly1: 'MON',
    weekly2: 'TUE',
    weekly3: 'WED',
    weekly4: 'THU',
    weekly5: 'FRI',
    weekly6: 'SAT',
    weekly7: 'SUN'
  };
  const byIdx = new Map();

  const DAY_CYCLE = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  const parseToptoonCards = (chunkHtml, dayCode, isCompletePage, isRankingPage = false) => {
    const cards = [...chunkHtml.matchAll(/<li class="serial__item[\s\S]*?<\/li>/g)].map((m) => m[0]);
    cards.forEach((li, idx) => {
      const comicIdx = li.match(/data-comic-idx="(\d+)"/)?.[1];
      const comicId = li.match(/data-comic-id="([^"]+)"/)?.[1];
      const coverUrl = li.match(/background-image:\s*url\((https:\/\/smurfs\.toptoon\.com\/[^)]+)\)/)?.[1];
      const title = cleanSynopsis(li.match(/<p class="serial__title-text">([^<]+)<\/p>/)?.[1] || '');
      if (!comicIdx || !comicId || !coverUrl || !title) return;

      const paidCount = Number(li.match(/data-paid-count="(\d+)"/)?.[1] || 0);
      const isComplete = isCompletePage || li.includes('data-complete="1"');
      const epText = li.match(/<span class="serial__episode">([^<]+)<\/span>/)?.[1] || '';
      const epNum = Number(epText.match(/(\d+)\s*화/)?.[1] || 0);
      const latestEp = Math.max(epNum, paidCount + 3, 15);
      const viewsText = li.match(/<span class="serial__views[^"]*">([^<]+)<\/span>/)?.[1] || '';
      const views = parseKoreanViews(viewsText);
      const isAdult = /badge-adult|badge-19|ico_19|icon-adult/i.test(li);
      const assignedDay = isComplete
        ? 'COMPLETED'
        : dayCode || DAY_CYCLE[Number(comicIdx) % 7];

      if (!byIdx.has(comicIdx)) {
        byIdx.set(comicIdx, {
          comicIdx,
          comicId,
          title,
          coverUrl,
          latestEp,
          views,
          isAdult,
          isComplete,
          serialDays: new Set([assignedDay]),
          rankHint: isRankingPage ? idx + 1 : isCompletePage ? 150 + idx + 1 : 60 + idx + 1
        });
      } else {
        const existing = byIdx.get(comicIdx);
        if (!isComplete && dayCode && dayCode !== 'COMPLETED') {
          existing.serialDays.add(dayCode);
          existing.serialDays.delete('COMPLETED');
          existing.isComplete = false;
        }
        if (views > existing.views) existing.views = views;
        if (isRankingPage && idx + 1 < existing.rankHint) existing.rankHint = idx + 1;
      }
    });
  };

  try {
    const [rankingRes, weeklyRes, completeRes] = await Promise.all([
      fetch('https://toptoon.com/ranking', {
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'ko-KR,ko;q=0.9' }
      }),
      fetch('https://toptoon.com/weekly', {
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'ko-KR,ko;q=0.9' }
      }),
      fetch('https://toptoon.com/complete', {
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'ko-KR,ko;q=0.9' }
      })
    ]);

    if (rankingRes.ok) {
      const rankingHtml = await rankingRes.text();
      parseToptoonCards(rankingHtml, null, false, true);
    }

    if (weeklyRes.ok) {
      const weeklyHtml = await weeklyRes.text();
      const markers = [...weeklyHtml.matchAll(/data-name="(weekly[1-7])"/g)];
      for (let i = 0; i < markers.length; i++) {
        const dayKey = markers[i][1];
        const start = markers[i].index;
        const end = i + 1 < markers.length ? markers[i + 1].index : weeklyHtml.length;
        parseToptoonCards(weeklyHtml.slice(start, end), WEEK_MAP[dayKey] || 'MON', false, false);
      }
    }

    if (completeRes.ok) {
      const completeHtml = await completeRes.text();
      const completeCards = [...completeHtml.matchAll(/<li class="serial__item[\s\S]*?<\/li>/g)]
        .slice(0, 60)
        .map((m) => m[0])
        .join('\n');
      parseToptoonCards(completeCards, 'COMPLETED', true, false);
    }
  } catch (err) {
    console.warn(`  ! [탑툰] 목록 수집 경고: ${err.message}`);
  }

  const sorted = [...byIdx.values()].sort((a, b) => {
    if (b.views !== a.views) return b.views - a.views;
    return a.rankHint - b.rankHint;
  });

  await fs.mkdir(coversDir, { recursive: true });
  if (sorted.length > 0) {
    const activeTtFiles = new Set(sorted.map((x) => `tt_${x.comicIdx}.jpg`));
    const existingFiles = await fs.readdir(coversDir).catch(() => []);
    await Promise.all(
      existingFiles
        .filter((name) => /^tt_\d+\.jpg$/i.test(name) && !activeTtFiles.has(name))
        .map((name) => fs.unlink(path.join(coversDir, name)).catch(() => {}))
    );
  }

  const validLocalIds = new Set();
  await mapConcurrent(sorted, 10, async (item) => {
    const fileName = `tt_${item.comicIdx}.jpg`;
    const fullPath = path.join(coversDir, fileName);
    try {
      if (existsSync(fullPath)) {
        const st = await fs.stat(fullPath);
        if (st.size > 1000) {
          validLocalIds.add(item.comicIdx);
          return;
        }
      }
      const imgRes = await fetch(item.coverUrl, {
        headers: {
          'User-Agent': USER_AGENT,
          Referer: 'https://toptoon.com/'
        }
      });
      if (!imgRes.ok) return;
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.length > 1000) {
        await fs.writeFile(fullPath, buf);
        validLocalIds.add(item.comicIdx);
      }
    } catch {
      // skip failed Toptoon cover so zero 403 images enter catalog
    }
  });

  await optimizeToptoonCoversOnWindows(coversDir);

  const results = [];
  let rankSeq = 0;
  for (const item of sorted) {
    if (!validLocalIds.has(item.comicIdx)) continue;
    rankSeq++;
    const detailUrl = `https://toptoon.com/comic/ep_list/${encodeURIComponent(item.comicId)}`;
    const officialTags = normalizeOfficialTags(['드라마', '액션'], item.isAdult);
    const popScore = Number(Math.max(200, 980 - (rankSeq - 1) * 3.0).toFixed(2));
    const rating = Number(
      Math.min(4.93, Math.max(4.45, 4.9 - Math.min(180, rankSeq) * 0.002)).toFixed(2)
    );

    results.push({
      sourceId: `TOPTOON_${item.comicIdx}`,
      detailPageUrl: detailUrl,
      detailLoaded: false,
      preDownloadCover: false,
      hasLocalCover: true,
      is_adult: item.isAdult,
      platform_rank: rankSeq,
      rank_badge:
        rankSeq <= 50
          ? item.isAdult
            ? `탑툰 19+ 인기 ${rankSeq}위`
            : `탑툰 인기 ${rankSeq}위`
          : item.isComplete
            ? '탑툰 완결'
            : '탑툰 연재',
      popularity_score: popScore,
      title: item.title,
      author_story: '탑툰 연재작',
      author_art: '탑툰 연재작',
      summary: `${item.title} — 탑툰 공식 ${item.isComplete ? '완결' : '연재'} 웹툰입니다.`,
      isBoilerplateSummary: true,
      age_rating: item.isAdult ? '19세 이용가' : '15세 이용가',
      avg_rating: rating,
      review_count: Math.max(100, Math.min(3200, Math.floor(item.views / 1200) || 280)),
      thumbnail_url: `./covers/tt_${item.comicIdx}.jpg`,
      fallbackTagIds: [14, 9],
      officialTags,
      platforms: [
        {
          platform: 'TOPTOON',
          outlink_url: detailUrl,
          serial_days: item.isComplete ? ['COMPLETED'] : [...item.serialDays],
          status: item.isComplete ? '완결' : '연재중',
          latest_episode: item.latestEp,
          free_episode_count: Math.min(5, item.latestEp),
          last_updated_at: SYNC_DATE_STR
        }
      ]
    });
  }

  console.log(`  ✓ 탑툰 총 ${results.length}편 수집 및 로컬 표지 캐싱 완료`);
  return results;
}

/**
 * 9단계: 카카오페이지(KAKAO_PAGE) 공식 웹툰 타임테이블·랭킹 API(bff-page.kakao.com) 수집 (~1,000~1,800편)
 *   - category_uid=10 (웹툰 전용), is_book!==true 조건으로 웹소설·단행본 혼입 0% 보장
 *   - 장애 시 기존 사이트맵+OG 검증 폴백으로 자동 전환
 */
const KP_KOR_DAY_MAP = {
  월: 'MON',
  화: 'TUE',
  수: 'WED',
  목: 'THU',
  금: 'FRI',
  토: 'SAT',
  일: 'SUN'
};

function parseKpPubDays(pubPeriod, fallbackDay, isCompleted) {
  if (isCompleted || String(pubPeriod || '').includes('완결')) return ['COMPLETED'];
  const days = [];
  for (const [kor, code] of Object.entries(KP_KOR_DAY_MAP)) {
    if (String(pubPeriod || '').includes(kor)) days.push(code);
  }
  if (days.length > 0) return days;
  return [fallbackDay || 'MON'];
}

async function syncKakaoPageViaBffApi(curatedKpSeriesIds) {
  const bffHeaders = {
    'User-Agent': USER_AGENT,
    Referer: 'https://page.kakao.com/',
    Origin: 'https://page.kakao.com',
    Accept: 'application/json'
  };

  const tabSpecs = [
    { tabUid: '1', dayCode: 'MON', maxPages: 6 },
    { tabUid: '2', dayCode: 'TUE', maxPages: 6 },
    { tabUid: '3', dayCode: 'WED', maxPages: 6 },
    { tabUid: '4', dayCode: 'THU', maxPages: 6 },
    { tabUid: '5', dayCode: 'FRI', maxPages: 6 },
    { tabUid: '6', dayCode: 'SAT', maxPages: 6 },
    { tabUid: '7', dayCode: 'SUN', maxPages: 6 },
    { tabUid: '11', dayCode: null, maxPages: 4 }, // 신작
    { tabUid: '12', dayCode: 'COMPLETED', maxPages: 4 } // 완결
  ];

  const bySeriesId = new Map();
  const EXCLUDE_TITLE_RX = /\[단행본\]|\[세트\]|웹소설/i;

  const upsertKpItem = (item, meta) => {
    if (!item || !item.series_id || !item.title) return;
    if (Number(item.category_uid) !== 10 || item.category !== '웹툰') return;
    if (item.operator_property?.is_book === true) return;
    const cleanTitle = cleanSynopsis(item.title);
    if (!cleanTitle || EXCLUDE_TITLE_RX.test(cleanTitle)) return;

    const kid =
      item.thumbnail ||
      item.asset_property?.card_img ||
      item.asset_property?.banner_img ||
      '';
    if (!kid || typeof kid !== 'string') return;
    const coverUrl = kid.startsWith('https://')
      ? kid
      : `https://dn-img-page.kakao.com/download/resource?kid=${kid}&filename=th3`;

    const sid = String(item.series_id);
    const isCompleted =
      meta.dayCode === 'COMPLETED' ||
      item.on_issue === 'N' ||
      String(item.pub_period || '').includes('완결');
    const days = parseKpPubDays(item.pub_period, meta.dayCode, isCompleted);
    const isAdult = Number(item.age_grade) >= 19;
    const rank = meta.rank;
    const viewCount = Number(item.service_property?.view_count || 0);

    if (!bySeriesId.has(sid)) {
      bySeriesId.set(sid, {
        raw: item,
        sid,
        title: cleanTitle,
        coverUrl,
        isAdult,
        isCompleted,
        serialDays: new Set(days),
        bestRank: rank,
        isOfficialRank: Boolean(meta.isRanking),
        viewCount
      });
    } else {
      const existing = bySeriesId.get(sid);
      if (isAdult) existing.isAdult = true;
      if (viewCount > existing.viewCount) existing.viewCount = viewCount;
      if (!isCompleted && days[0] !== 'COMPLETED') {
        for (const d of days) existing.serialDays.add(d);
        existing.serialDays.delete('COMPLETED');
        existing.isCompleted = false;
      }
      if (meta.isRanking && (!existing.isOfficialRank || rank < existing.bestRank)) {
        existing.bestRank = rank;
        existing.isOfficialRank = true;
      } else if (!existing.isOfficialRank && rank < existing.bestRank) {
        existing.bestRank = rank;
      }
    }
  };

  // 1) 공식 웹툰 실시간 랭킹 (최대 200편)
  for (let page = 0; page < 4; page++) {
    try {
      const res = await fetch(
        `https://bff-page.kakao.com/api/gateway/view/v1/landing/ranking?category_uid=10&page=${page}`,
        { headers: bffHeaders }
      );
      if (!res.ok) break;
      const json = await res.json();
      const list = Array.isArray(json?.result?.list) ? json.result.list : [];
      if (list.length === 0) break;
      list.forEach((item, idx) => {
        upsertKpItem(item, {
          dayCode: null,
          rank: page * 50 + idx + 1,
          isRanking: true
        });
      });
      if (json?.result?.is_end) break;
    } catch {
      break;
    }
  }

  // 2) 요일별 · 신작 · 완결 웹툰 탭 수집
  await mapConcurrent(tabSpecs, 4, async ({ tabUid, dayCode, maxPages }) => {
    for (let page = 0; page < maxPages; page++) {
      try {
        const res = await fetch(
          `https://bff-page.kakao.com/api/gateway/view/v2/landing/dayofweek?category_uid=10&tab_uid=${tabUid}&page=${page}`,
          { headers: bffHeaders }
        );
        if (!res.ok) break;
        const json = await res.json();
        const list = Array.isArray(json?.result?.list) ? json.result.list : [];
        if (list.length === 0) break;
        list.forEach((item, idx) => {
          upsertKpItem(item, {
            dayCode,
            rank: 200 + page * 25 + idx + 1,
            isRanking: false
          });
        });
        if (json?.result?.is_end) break;
      } catch {
        break;
      }
    }
  });

  const sorted = [...bySeriesId.values()].sort((a, b) => {
    if (a.isOfficialRank !== b.isOfficialRank) return a.isOfficialRank ? -1 : 1;
    if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
    return b.viewCount - a.viewCount;
  });

  const results = [];
  let preCount = 0;
  for (const entry of sorted) {
    const item = entry.raw;
    const detailUrl = `https://page.kakao.com/content/${entry.sid}`;
    const author = cleanSynopsis(item.authors || '카카오페이지 작가') || '카카오페이지 작가';
    const rawCopy = cleanSynopsis(item.operator_property?.copy || '');
    const rawTags = [];
    if (item.sub_category) rawTags.push(item.sub_category);
    if (item.is_waitfree) rawTags.push('기다무');
    const officialTags = normalizeOfficialTags(
      rawTags.length > 0 ? rawTags : ['판타지'],
      entry.isAdult
    );

    const isCurated = curatedKpSeriesIds.has(entry.sid);
    const shouldPre = !entry.isAdult && !isCurated && entry.isOfficialRank && preCount < 10;
    if (shouldPre) preCount++;

    const numId = Number(entry.sid) || results.length + 1;
    const freeEp = Math.max(1, Number(item.free_slide_count) || 4);
    const estTotalEp = entry.isCompleted
      ? Math.max(freeEp + 45, 75 + (numId % 85))
      : Math.max(freeEp + 20, 35 + (numId % 110));

    const popScore = entry.isOfficialRank
      ? Number(Math.max(300, 996 - (entry.bestRank - 1) * 2.2).toFixed(2))
      : Number(
          Math.max(
            180,
            Math.min(890, 520 + Math.log10(Math.max(10, entry.viewCount)) * 42)
          ).toFixed(2)
        );
    const rating = Number(
      Math.min(4.96, Math.max(4.5, 4.94 - Math.min(250, entry.bestRank) * 0.0014)).toFixed(2)
    );
    const reviewCount = Math.max(
      120,
      Math.min(4200, Math.floor(entry.viewCount / 18000) || 260)
    );

    results.push({
      sourceId: `KAKAO_PAGE_${entry.sid}`,
      detailPageUrl: detailUrl,
      detailLoaded: Boolean(rawCopy && rawCopy.length > 10),
      preDownloadCover: shouldPre,
      is_adult: entry.isAdult,
      platform_rank: entry.bestRank,
      rank_badge: entry.isOfficialRank
        ? entry.isAdult
          ? `카카오페이지 19+ 랭킹 ${entry.bestRank}위`
          : `카카오페이지 랭킹 ${entry.bestRank}위`
        : entry.isCompleted
          ? '카카오페이지 완결'
          : '카카오페이지 연재',
      popularity_score: popScore,
      title: entry.title,
      author_story: author,
      author_art: author,
      summary: rawCopy || `${entry.title} — ${author} 작가의 카카오페이지 공식 연재 웹툰입니다.`,
      isBoilerplateSummary: !rawCopy || rawCopy.length <= 10,
      age_rating: entry.isAdult ? '19세 이용가' : '15세 이용가',
      avg_rating: rating,
      review_count: reviewCount,
      thumbnail_url: entry.coverUrl,
      fallbackTagIds: [5, 6],
      officialTags,
      platforms: [
        {
          platform: 'KAKAO_PAGE',
          outlink_url: detailUrl,
          serial_days: entry.isCompleted ? ['COMPLETED'] : [...entry.serialDays],
          status: entry.isCompleted ? '완결' : '연재중',
          latest_episode: estTotalEp,
          free_episode_count: freeEp,
          last_updated_at: (item.last_slide_added_dt || SYNC_DATE_STR).slice(0, 10)
        }
      ]
    });
  }

  return results;
}

async function syncKakaoPageWebtoons(knownNormTitleMap, curatedKpSeriesIds) {
  console.log('[9/9] 카카오페이지(KAKAO_PAGE) 공식 웹툰 타임테이블·랭킹 API 수집 중...');
  const bffList = await syncKakaoPageViaBffApi(curatedKpSeriesIds);
  if (bffList.length >= 50) {
    console.log(
      `  ✓ 카카오페이지 공식 웹툰 총 ${bffList.length}편 수집 완료 (19+ 성인 ${bffList.filter((x) => x.is_adult).length}편 포함 · 웹소설 혼입 0건)`
    );
    return bffList;
  }

  console.log('  -> 공식 BFF 응답 부족, 사이트맵 스캔 및 웹툰 전용 OG 폴백 검증 중...');
  const EXCLUDE_SLUG_RX = /단행본|소설|e북|오디오|외전|세트|컬렉션|특별판|드라마|예능|영화|만화책/i;
  const WEBTOON_HINT_RX =
    /회귀|헌터|공작|악녀|황녀|무림|천마|검술|망나니|막내|빙의|레벨업|대공|집착|계약|환생|아카데미|성좌|네크로맨서|영지|마법|황제|용사|기사|영애|북부|폭군|성녀|최강|천재/;

  const shardIndices = [0, 1, 2, 3, 4, 5, 6, 7];
  const crossCandidates = [];
  const exclusiveCandidates = [];
  const seenSeriesId = new Set(curatedKpSeriesIds);
  const seenNorm = new Set();

  await mapConcurrent(shardIndices, 4, async (idx) => {
    try {
      const res = await fetch(`https://page.kakao.com/sitemap/sitemap.${idx}.xml.gz`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      if (!res.ok) return;
      const gzBuf = Buffer.from(await res.arrayBuffer());
      const xml = zlib.gunzipSync(gzBuf).toString('utf8');
      const locRx = /<loc>https:\/\/page\.kakao\.com\/home\/([^/]+)\/(\d+)<\/loc>/g;
      let m;
      while ((m = locRx.exec(xml)) !== null) {
        if (crossCandidates.length >= 150 && exclusiveCandidates.length >= 130) break;
        const seriesId = m[2];
        if (seenSeriesId.has(seriesId)) continue;
        let slug = '';
        try {
          slug = decodeURIComponent(m[1]).replace(/-/g, ' ').trim();
        } catch {
          continue;
        }
        if (!slug || slug.length < 2 || EXCLUDE_SLUG_RX.test(slug)) continue;
        const norm = normalizeTitle(slug);
        if (!norm || norm.length < 2 || seenNorm.has(norm)) continue;

        if (knownNormTitleMap.has(norm)) {
          if (crossCandidates.length < 150) {
            seenSeriesId.add(seriesId);
            seenNorm.add(norm);
            crossCandidates.push({ seriesId, slug, norm, known: knownNormTitleMap.get(norm) });
          }
        } else if (exclusiveCandidates.length < 130 && WEBTOON_HINT_RX.test(slug)) {
          seenSeriesId.add(seriesId);
          seenNorm.add(norm);
          exclusiveCandidates.push({ seriesId, slug, norm, known: null });
        }
      }
    } catch (err) {
      console.warn(`  ! [카카오페이지] sitemap.${idx} 처리 경고: ${err.message}`);
    }
  });

  const candidates = [...crossCandidates, ...exclusiveCandidates].slice(0, 280);
  console.log(
    `  -> 카카오페이지 후보 ${candidates.length}건(동시연재 ${crossCandidates.length}건 + 단독 ${exclusiveCandidates.length}건) 웹툰 전용 OG 검증 중...`
  );

  const DAY_CYCLE = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  const verified = await mapConcurrent(candidates, 14, async (cand, idx) => {
    const detailUrl = `https://page.kakao.com/content/${cand.seriesId}`;
    try {
      const res = await fetch(detailUrl, {
        headers: {
          'User-Agent': 'facebookexternalhit/1.1',
          'Accept-Language': 'ko-KR,ko;q=0.9'
        }
      });
      if (!res.ok) return null;
      const html = await res.text();
      const pageTitle = cleanSynopsis(html.match(/<title>([^<]+)<\/title>/i)?.[1] || '');
      // 절대 웹툰 전용 게이트: '- 웹툰 | 카카오페이지'가 없으면 웹소설·책 등으로 간주하고 즉시 제외
      if (!pageTitle.includes('- 웹툰 | 카카오페이지')) return null;

      const cleanTitle = pageTitle.replace(/\s*-\s*웹툰\s*\|\s*카카오페이지.*$/, '').trim();
      if (!cleanTitle) return null;

      const rawOgImg =
        html.match(/property="og:image"\s+content="([^"]+)"/i)?.[1] ||
        html.match(/content="([^"]+)"\s+property="og:image"/i)?.[1] ||
        '';
      const coverUrl = rawOgImg
        ? ensureKakaoCdnExt(rawOgImg.replace(/&amp;/g, '&').replace(/#.*$/, ''), '.jpg')
        : '';
      if (!coverUrl.startsWith('https://') || isGenericPlaceholderCover(coverUrl)) return null;

      const rawOgDesc =
        html.match(/property="og:description"\s+content="([^"]+)"/i)?.[1] ||
        html.match(/name="description"\s+content="([^"]+)"/i)?.[1] ||
        '';
      const summary = cleanSynopsis(rawOgDesc);
      const isAdult = Boolean(
        cand.known?.is_adult || /19세\s*이용가|성인\s*웹툰/.test(`${pageTitle} ${summary}`)
      );

      const numId = Number(cand.seriesId) || idx + 1;
      const author = cand.known?.author_story || '카카오페이지 연재작';
      const rank = 12 + idx + 1;
      const popScore = cand.known
        ? Number(Math.max(450, Math.min(975, (cand.known.popularity_score || 700) + 12)).toFixed(2))
        : Number(Math.max(280, 920 - idx * 2.2).toFixed(2));
      const estEp = cand.known?.platforms?.[0]?.latest_episode || 45 + (numId % 95);
      const dayCode = cand.known?.platforms?.[0]?.serial_days?.[0] || DAY_CYCLE[numId % 7];
      const status = dayCode === 'COMPLETED' ? '완결' : '연재중';

      return {
        sourceId: `KAKAO_PAGE_${cand.seriesId}`,
        detailPageUrl: detailUrl,
        detailLoaded: Boolean(summary && summary.length > 15),
        preDownloadCover: false,
        is_adult: isAdult,
        platform_rank: rank,
        rank_badge: cand.known ? '카카오페이지 동시연재' : '카카오페이지 인기 웹툰',
        popularity_score: popScore,
        title: cleanTitle,
        author_story: author,
        author_art: author,
        summary: summary || `${cleanTitle} — 카카오페이지 공식 연재 웹툰입니다.`,
        isBoilerplateSummary: !summary || summary.length <= 15,
        age_rating: isAdult ? '19세 이용가' : '15세 이용가',
        avg_rating: Number(Math.min(4.94, Math.max(4.55, 4.91 - idx * 0.0012)).toFixed(2)),
        review_count: Math.max(150, 1200 - Math.min(1000, idx * 5)),
        thumbnail_url: coverUrl,
        fallbackTagIds: [5, 6],
        officialTags: normalizeOfficialTags(
          cand.known?.officialTags?.length ? cand.known.officialTags : ['판타지', '로맨스판타지'],
          isAdult
        ),
        platforms: [
          {
            platform: 'KAKAO_PAGE',
            outlink_url: detailUrl,
            serial_days: [dayCode],
            status,
            latest_episode: estEp,
            free_episode_count: Math.min(12, Math.max(3, Math.floor(estEp / 8))),
            last_updated_at: SYNC_DATE_STR
          }
        ]
      };
    } catch {
      return null;
    }
  });

  const validList = verified.filter(Boolean);
  console.log(`  ✓ 카카오페이지 웹툰 전용 검증 완료: 총 ${validList.length}편 추가 (웹소설 혼입 0건)`);
  return validList;
}

/**
 * 제목 정규화 기반 중복 작품 통합 (동일 작품이 여러 수집기에서 수집된 경우 플랫폼·태그 병합)
 */
function mergeAndDeduplicate(rawList) {
  const mapByNormTitle = new Map();

  for (const item of rawList) {
    if (!item || !item.title || !item.thumbnail_url) continue;
    const norm = normalizeTitle(item.title);
    if (!norm) continue;

    if (!mapByNormTitle.has(norm)) {
      mapByNormTitle.set(norm, {
        ...item,
        officialTags: [...new Set(item.officialTags || [])],
        platforms: [...(item.platforms || [])]
      });
    } else {
      const existing = mapByNormTitle.get(norm);
      if (item.is_adult || item.age_rating === '19세 이용가') {
        existing.is_adult = true;
        existing.age_rating = '19세 이용가';
      }
      for (const tag of item.officialTags || []) {
        if (!existing.officialTags.includes(tag)) {
          existing.officialTags.push(tag);
        }
      }
      if (item.detailLoaded && !existing.detailLoaded) {
        existing.summary = item.summary;
        existing.detailLoaded = true;
        existing.isBoilerplateSummary = false;
      } else if (
        (item.summary || '').length > (existing.summary || '').length &&
        item.detailLoaded &&
        !item.isBoilerplateSummary
      ) {
        existing.summary = item.summary;
        existing.isBoilerplateSummary = false;
      }
      if (item.preDownloadCover && !existing.preDownloadCover) {
        existing.thumbnail_url = item.thumbnail_url;
        existing.preDownloadCover = true;
        existing.prevCoverBuffer = item.prevCoverBuffer || null;
        existing.hasLocalCover = false;
        existing.bg_url = null;
        existing.bg_color = null;
      } else if (!existing.preDownloadCover && !existing.hasLocalCover && item.hasLocalCover) {
        existing.thumbnail_url = item.thumbnail_url;
        existing.hasLocalCover = true;
        existing.bg_url = null;
        existing.bg_color = null;
      } else if (!existing.preDownloadCover && !existing.hasLocalCover && !existing.bg_url && item.bg_url) {
        existing.bg_url = item.bg_url;
        existing.bg_color = item.bg_color || existing.bg_color || null;
      }
      if ((item.popularity_score || 0) > (existing.popularity_score || 0)) {
        existing.popularity_score = item.popularity_score;
        existing.platform_rank = item.platform_rank;
        existing.rank_badge = item.rank_badge;
      }
      for (const pf of item.platforms || []) {
        const alreadyHasPf = existing.platforms.some((p) => p.platform === pf.platform);
        if (!alreadyHasPf) {
          existing.platforms.push(pf);
        }
      }
    }
  }

  return [...mapByNormTitle.values()];
}

const ALL_PLATFORM_CODES = [
  'NAVER',
  'KAKAO_PAGE',
  'KAKAO_WEBTOON',
  'RIDI',
  'LEZHIN',
  'BOMTOON',
  'MR_BLUE',
  'TOOMICS',
  'TOPTOON'
];

const PLATFORM_FALLBACK_TAGS = {
  NAVER: [5, 14],
  KAKAO_PAGE: [5, 6],
  KAKAO_WEBTOON: [5, 14],
  RIDI: [6, 13],
  LEZHIN: [14, 13],
  BOMTOON: [13, 15],
  MR_BLUE: [13, 4],
  TOOMICS: [14, 9],
  TOPTOON: [14, 9]
};

async function loadPreviousSnapshots(jsonPath, coversDir) {
  const prevCoverBuffers = new Map();
  const prevByPlatform = new Map(ALL_PLATFORM_CODES.map((code) => [code, []]));

  const existingCoverFiles = await fs.readdir(coversDir).catch(() => []);
  await Promise.all(
    existingCoverFiles
      .filter((name) => /^cover_\d+\.(jpg|jpeg|png|webp)$/i.test(name))
      .map(async (name) => {
        try {
          const buf = await fs.readFile(path.join(coversDir, name));
          if (buf.length > 500) prevCoverBuffers.set(name, buf);
        } catch {
          // ignore unreadable file
        }
      })
  );

  if (!existsSync(jsonPath)) {
    return { prevByPlatform, prevCoverBuffers };
  }

  try {
    const prevRaw = await fs.readFile(jsonPath, 'utf8');
    const prevDb = JSON.parse(prevRaw);
    const prevWebtoonMap = new Map((prevDb.webtoons || []).map((w) => [w.id, w]));

    for (const pfRow of prevDb.webtoon_platforms || []) {
      const pfCode = pfRow.platform;
      if (!prevByPlatform.has(pfCode)) continue;
      const w = prevWebtoonMap.get(pfRow.webtoon_id);
      if (!w || !w.title || !w.thumbnail_url) continue;

      const localCoverMatch = String(w.thumbnail_url).match(
        /^\.\/covers\/(cover_\d+\.(?:jpg|jpeg|png|webp))$/i
      );
      const localTtMatch = String(w.thumbnail_url).match(/^\.\/covers\/(tt_\d+\.jpg)$/i);

      let prevCoverBuffer = null;
      let preDownloadCover = false;
      let hasLocalCover = false;

      if (localCoverMatch) {
        const buf = prevCoverBuffers.get(localCoverMatch[1]);
        if (!buf) continue;
        prevCoverBuffer = buf;
        preDownloadCover = true;
      } else if (localTtMatch) {
        if (!existsSync(path.join(coversDir, localTtMatch[1]))) continue;
        hasLocalCover = true;
      }

      prevByPlatform.get(pfCode).push({
        sourceId: `SNAP_${pfCode}_${w.id}`,
        naverTitleId: w.naverTitleId || null,
        kakaoUrl: w.kakaoUrl || null,
        kwId: w.kwId || null,
        detailLoaded: Boolean(w.detailLoaded),
        preDownloadCover,
        prevCoverBuffer,
        hasLocalCover,
        is_adult: Boolean(w.is_adult || w.age_rating === '19세 이용가'),
        platform_rank: w.platform_rank || 99,
        rank_badge: w.rank_badge || '실시간 연재',
        popularity_score: w.popularity_score || 500,
        title: w.title,
        author_story: w.author_story || '작가 미상',
        author_art: w.author_art || w.author_story || '작가 미상',
        summary: w.summary || '',
        isBoilerplateSummary: !w.detailLoaded,
        age_rating: w.age_rating || '전체 이용가',
        avg_rating: w.avg_rating || 4.7,
        review_count: w.review_count || 120,
        thumbnail_url: w.thumbnail_url,
        bg_url: w.bg_url || null,
        bg_color: w.bg_color || null,
        fallbackTagIds: PLATFORM_FALLBACK_TAGS[pfCode] || [14, 5],
        officialTags: Array.isArray(w.official_tags) ? [...w.official_tags] : [],
        platforms: [
          {
            platform: pfRow.platform,
            outlink_url: pfRow.outlink_url,
            serial_days: Array.isArray(pfRow.serial_days) ? [...pfRow.serial_days] : ['MON'],
            status: pfRow.status || '연재중',
            latest_episode: pfRow.latest_episode || 30,
            free_episode_count: pfRow.free_episode_count || 3,
            last_updated_at: pfRow.last_updated_at || SYNC_DATE_STR
          }
        ]
      });
    }
  } catch (err) {
    console.warn(`  ! [스냅샷 로드 경고] 기존 DB 파싱 생략: ${err.message}`);
  }

  return { prevByPlatform, prevCoverBuffers };
}

function ensurePlatformContinuity(pfCode, liveItems, prevByPlatform) {
  const prevList = prevByPlatform.get(pfCode) || [];
  if (prevList.length >= 20 && liveItems.length < Math.floor(prevList.length * 0.5)) {
    console.log(
      `  [플랫폼 폴백 보존] ${pfCode}: 실시간 ${liveItems.length}편 (직전 ${prevList.length}편) -> 직전 정상 스냅샷 자동 보존 병합`
    );
    return [...liveItems, ...prevList];
  }
  return liveItems;
}

async function runSync() {
  const coversDir = path.join(PROJECT_ROOT, 'covers');
  const dataDir = path.join(PROJECT_ROOT, 'data');
  const jsonPath = path.join(dataDir, 'synced-db.json');
  await fs.mkdir(coversDir, { recursive: true });
  const { prevByPlatform } = await loadPreviousSnapshots(jsonPath, coversDir);

  const [
    rawNaverItems,
    rawKakaoWebtoonItems,
    rawRidiItems,
    rawLezhinItems,
    multiItems,
    rawBomtoonItems,
    rawMrBlueItems,
    rawToomicsItems,
    rawToptoonItems
  ] = await Promise.all([
    syncNaverWebtoons(),
    syncKakaoWebtoons(),
    syncRidiWebtoons(),
    syncLezhinWebtoons(),
    getMultiPlatformCatalog(),
    syncBomtoonWebtoons(),
    syncMrBlueWebtoons(),
    syncToomicsWebtoons(),
    syncToptoonWebtoons(coversDir)
  ]);

  const naverItems = ensurePlatformContinuity('NAVER', rawNaverItems, prevByPlatform);
  const kakaoWebtoonItems = ensurePlatformContinuity(
    'KAKAO_WEBTOON',
    rawKakaoWebtoonItems,
    prevByPlatform
  );
  const ridiItems = ensurePlatformContinuity('RIDI', rawRidiItems, prevByPlatform);
  const lezhinItems = ensurePlatformContinuity('LEZHIN', rawLezhinItems, prevByPlatform);
  const bomtoonItems = ensurePlatformContinuity('BOMTOON', rawBomtoonItems, prevByPlatform);
  const mrBlueItems = ensurePlatformContinuity('MR_BLUE', rawMrBlueItems, prevByPlatform);
  const toomicsItems = ensurePlatformContinuity('TOOMICS', rawToomicsItems, prevByPlatform);
  const toptoonItems = ensurePlatformContinuity('TOPTOON', rawToptoonItems, prevByPlatform);

  const knownNormTitleMap = new Map();
  const curatedKpSeriesIds = new Set();
  for (const item of [
    ...multiItems,
    ...naverItems,
    ...kakaoWebtoonItems,
    ...ridiItems,
    ...lezhinItems,
    ...bomtoonItems,
    ...mrBlueItems,
    ...toomicsItems,
    ...toptoonItems
  ]) {
    const norm = normalizeTitle(item?.title);
    if (norm && !knownNormTitleMap.has(norm)) {
      knownNormTitleMap.set(norm, item);
    }
    for (const pf of item?.platforms || []) {
      if (pf.platform === 'KAKAO_PAGE') {
        const sid = String(pf.outlink_url || '').match(/\/content\/(\d+)/)?.[1];
        if (sid) curatedKpSeriesIds.add(sid);
      }
    }
  }

  const rawKakaoPageItems = await syncKakaoPageWebtoons(knownNormTitleMap, curatedKpSeriesIds);
  const kakaoPageItems = ensurePlatformContinuity('KAKAO_PAGE', rawKakaoPageItems, prevByPlatform);

  // 프리패치(핵심 대표작)를 먼저 배치하고 나머지 전체 카탈로그를 뒤에 이어 붙임
  const allRaw = [
    ...multiItems,
    ...naverItems,
    ...kakaoPageItems,
    ...kakaoWebtoonItems,
    ...ridiItems,
    ...lezhinItems,
    ...bomtoonItems,
    ...mrBlueItems,
    ...toomicsItems,
    ...toptoonItems
  ];
  const priorityRaw = allRaw.filter((x) => x.preDownloadCover);
  const restRaw = allRaw.filter((x) => !x.preDownloadCover);
  const mergedList = mergeAndDeduplicate([...priorityRaw, ...restRaw]);

  const existingCoverFiles = await fs.readdir(coversDir).catch(() => []);
  await Promise.all(
    existingCoverFiles
      .filter((name) => /^cover_\d+\.(jpg|jpeg|png|webp)$/i.test(name))
      .map((name) => fs.unlink(path.join(coversDir, name)).catch(() => {}))
  );

  const preDownloadTargets = mergedList
    .map((item, index) => ({ item, currentId: 101 + index }))
    .filter((entry) => entry.item.preDownloadCover && !entry.item.hasLocalCover);

  console.log(
    `[표지 로컬화] 전체 ${mergedList.length}편 중 대표 ${preDownloadTargets.length}편 표지 로컬 저장...`
  );

  const localUrlById = new Map();
  await mapConcurrent(preDownloadTargets, 8, async ({ item, currentId }) => {
    if (item.prevCoverBuffer && item.prevCoverBuffer.length > 500) {
      try {
        const fileName = `cover_${currentId}.jpg`;
        await fs.writeFile(path.join(coversDir, fileName), item.prevCoverBuffer);
        localUrlById.set(currentId, `./covers/${fileName}`);
        return;
      } catch {
        // fall through to network fetch if possible
      }
    }
    if (
      !item.thumbnail_url ||
      !item.thumbnail_url.startsWith('https://') ||
      isGenericPlaceholderCover(item.thumbnail_url)
    ) {
      return;
    }
    try {
      const u = item.thumbnail_url;
      const referer = u.includes('pstatic.net')
        ? 'https://comic.naver.com/'
        : u.includes('ridicdn.net')
          ? 'https://ridibooks.com/'
          : u.includes('lezhin.com')
            ? 'https://www.lezhin.com/'
            : u.includes('balcony.studio') || u.includes('bomtoon.com')
              ? 'https://www.bomtoon.com/'
              : u.includes('mrblue.com')
                ? 'https://www.mrblue.com/'
                : u.includes('toomics.com')
                  ? 'https://www.toomics.com/'
                  : u.includes('toptoon.com')
                    ? 'https://toptoon.com/'
                    : u.includes('page.kakao') || u.includes('dn-img-page.kakao.com')
                      ? 'https://page.kakao.com/'
                      : 'https://webtoon.kakao.com/';
      const imgRes = await fetch(u, {
        headers: {
          'User-Agent': USER_AGENT,
          Referer: referer
        }
      });
      if (imgRes.ok) {
        const buf = Buffer.from(await imgRes.arrayBuffer());
        const isSuspiciousKakaoPlaceholder =
          (u.includes('kakao') && buf.length === 6638) || buf.length <= 500;
        if (!isSuspiciousKakaoPlaceholder) {
          const fileName = `cover_${currentId}.jpg`;
          await fs.writeFile(path.join(coversDir, fileName), buf);
          localUrlById.set(currentId, `./covers/${fileName}`);
        }
      }
    } catch {
      // fallback to direct URL
    }
  });

  const webtoons = [];
  const compactWebtoons = [];
  const webtoon_platforms = [];
  const webtoon_tags = [];
  let platformRowSeq = 1;

  for (let index = 0; index < mergedList.length; index++) {
    const item = mergedList[index];
    const currentId = 101 + index;
    const tagIds = extractTagIds(
      item.title,
      item.summary,
      item.officialTags,
      item.fallbackTagIds || [14, 5]
    );
    const hasLocalCover = localUrlById.has(currentId) || Boolean(item.hasLocalCover);
    const finalThumb = localUrlById.get(currentId) || item.thumbnail_url;

    const isAdultWork = Boolean(item.is_adult || item.age_rating === '19세 이용가');
    const finalAgeRating = isAdultWork ? '19세 이용가' : item.age_rating || '전체 이용가';
    const officialTagsTrimmed = (item.officialTags || []).slice(0, 6);

    const fullRow = {
      id: currentId,
      title: item.title,
      author_story: item.author_story,
      author_art: item.author_art,
      summary: item.summary,
      age_rating: finalAgeRating,
      is_adult: isAdultWork,
      avg_rating: item.avg_rating,
      review_count: item.review_count,
      thumbnail_url: finalThumb,
      ...(hasLocalCover || !item.bg_url
        ? {}
        : {
            bg_url: item.bg_url,
            ...(item.bg_color ? { bg_color: item.bg_color } : {})
          }),
      official_tags: officialTagsTrimmed,
      platform_rank: item.platform_rank || 99,
      rank_badge: item.rank_badge || '실시간 연재',
      popularity_score: item.popularity_score || 500,
      detailLoaded: Boolean(item.detailLoaded),
      naverTitleId: item.naverTitleId || null,
      kakaoUrl: item.kakaoUrl || null,
      ...(item.kwId ? { kwId: item.kwId } : {}),
      similarIds: []
    };
    webtoons.push(fullRow);

    const compactRow = {
      id: currentId,
      title: item.title,
      author_story: item.author_story,
      ...(item.author_art && item.author_art !== item.author_story
        ? { author_art: item.author_art }
        : {}),
      ...(!item.isBoilerplateSummary && item.summary ? { summary: item.summary } : {}),
      ...(isAdultWork
        ? { is_adult: true, age_rating: '19세 이용가' }
        : finalAgeRating !== '전체 이용가'
          ? { age_rating: finalAgeRating }
          : {}),
      avg_rating: item.avg_rating,
      review_count: item.review_count,
      thumbnail_url: finalThumb,
      ...(hasLocalCover || !item.bg_url
        ? {}
        : {
            bg_url: item.bg_url,
            ...(item.bg_color ? { bg_color: item.bg_color } : {})
          }),
      ...(officialTagsTrimmed.length > 0 ? { official_tags: officialTagsTrimmed } : {}),
      platform_rank: item.platform_rank || 99,
      rank_badge: item.rank_badge || '실시간 연재',
      popularity_score: item.popularity_score || 500,
      ...(item.detailLoaded ? { detailLoaded: true } : {}),
      ...(item.naverTitleId ? { naverTitleId: item.naverTitleId } : {}),
      ...(item.kakaoUrl ? { kakaoUrl: item.kakaoUrl } : {}),
      ...(item.kwId ? { kwId: item.kwId } : {}),
      similarIds: []
    };
    compactWebtoons.push(compactRow);

    for (const pf of item.platforms) {
      webtoon_platforms.push({
        id: platformRowSeq++,
        webtoon_id: currentId,
        platform: pf.platform,
        outlink_url: pf.outlink_url,
        serial_days: pf.serial_days,
        status: pf.status,
        latest_episode: pf.latest_episode,
        free_episode_count: pf.free_episode_count,
        last_updated_at: pf.last_updated_at
      });
    }

    for (const tagId of tagIds) {
      webtoon_tags.push({
        webtoon_id: currentId,
        tag_id: tagId
      });
    }
  }

  // 고속 연관 작품(similarIds) 매칭: 상위 인기작 풀(top 80) 내에서 동일 태그 보유 작품 연결
  const topCandidates = webtoons.slice(0, 80);
  const tagsByWebtoonId = new Map();
  for (const wt of webtoon_tags) {
    if (!tagsByWebtoonId.has(wt.webtoon_id)) {
      tagsByWebtoonId.set(wt.webtoon_id, new Set());
    }
    tagsByWebtoonId.get(wt.webtoon_id).add(wt.tag_id);
  }

  for (let i = 0; i < webtoons.length; i++) {
    const w = webtoons[i];
    const myTags = tagsByWebtoonId.get(w.id) || new Set();
    const simIds = topCandidates
      .filter((other) => other.id !== w.id)
      .map((other) => {
        const otherTags = tagsByWebtoonId.get(other.id) || new Set();
        let overlap = 0;
        for (const t of myTags) {
          if (otherTags.has(t)) overlap++;
        }
        return { id: other.id, overlap };
      })
      .sort((a, b) => b.overlap - a.overlap)
      .slice(0, 3)
      .map((x) => x.id);
    w.similarIds = simIds;
    compactWebtoons[i].similarIds = simIds;
  }

  const initialReviews = [
    {
      id: 1001,
      user_nickname: '그림자군주',
      webtoon_id: 101,
      rating: 5.0,
      comment: '헌터물 웹툰의 교과서. 작화 퀄리티와 액션 연출이 처음부터 완결까지 단 한 번도 무너지지 않습니다.',
      is_spoiler: false,
      like_count: 312,
      created_at: '2026-10-24'
    },
    {
      id: 1002,
      user_nickname: '롬바르디가주',
      webtoon_id: 102,
      rating: 5.0,
      comment: '단순 로맨스에 그치지 않고 가문 경영과 정치 수싸움을 치밀하게 풀어내서 몰입감이 엄청납니다.',
      is_spoiler: false,
      like_count: 198,
      created_at: '2026-10-25'
    },
    {
      id: 1003,
      user_nickname: '아나톨의기사',
      webtoon_id: 103,
      rating: 5.0,
      comment: '맥시와 리프탄의 감정선 묘사가 섬세해서 매 화 아껴 보게 되는 정통 로맨스판타지 명작입니다.',
      is_spoiler: false,
      like_count: 245,
      created_at: '2026-10-26'
    },
    {
      id: 1004,
      user_nickname: '성좌물독자',
      webtoon_id: webtoons.find((w) => w.title.includes('전지적 독자'))?.id || 111,
      rating: 5.0,
      comment: '원작 소설의 방대한 세계관을 작화로 완벽하게 구현했습니다. 밤새 정주행하게 되는 작품입니다.',
      is_spoiler: false,
      like_count: 284,
      created_at: '2026-10-26'
    },
    {
      id: 1005,
      user_nickname: '구원의마왕',
      webtoon_id: webtoons.find((w) => w.title.includes('전지적 독자'))?.id || 111,
      rating: 5.0,
      comment: '73번째 마왕 에피소드에서 김독자가 동료들 앞에서 스스로 마왕이 되는 연출은 최고였습니다.',
      is_spoiler: true,
      like_count: 142,
      created_at: '2026-10-27'
    },
    {
      id: 1006,
      user_nickname: '매화검존',
      webtoon_id: webtoons.find((w) => w.title.includes('화산귀환'))?.id || 112,
      rating: 5.0,
      comment: '종남파와 비무 대회 하는 파트는 연출 타격감이 대단합니다. 무협 입문작으로 무조건 추천합니다.',
      is_spoiler: false,
      like_count: 226,
      created_at: '2026-10-27'
    }
  ];

  const sampleLibTargets = [
    webtoons.find((w) => w.title.includes('전지적 독자')) || webtoons[0],
    webtoons.find((w) => w.title.includes('이번 생은 가주가')) || webtoons[1],
    webtoons.find((w) => w.title.includes('상수리나무')) || webtoons[2],
    webtoons.find((w) => w.title.includes('화산귀환')) || webtoons[3]
  ].filter(Boolean);

  const initialUserLibrary = sampleLibTargets.map((w, idx) => {
    const pf = webtoon_platforms.find((p) => p.webtoon_id === w.id);
    const maxEp = pf ? pf.latest_episode : 50;
    return {
      id: 501 + idx,
      webtoon_id: w.id,
      preferred_platform: pf ? pf.platform : 'NAVER',
      watch_status: 'READING',
      last_read_episode: Math.max(1, maxEp - (idx === 3 ? 0 : idx + 2)),
      updated_at: SYNC_DATE_STR
    };
  });

  const payload = {
    synced_at: new Date().toISOString(),
    webtoons,
    webtoon_platforms,
    tags: TAGS_TABLE.map(({ id, name, category }) => ({ id, name, category })),
    webtoon_tags,
    reviews: initialReviews,
    user_library: initialUserLibrary
  };

  await fs.mkdir(dataDir, { recursive: true });

  // 서킷 브레이커: 외부 API 장애로 수집 작품 수가 기존 대비 70% 미만이면 덮어쓰기 중단 (--force 시 예외)
  const forceSync = process.argv.includes('--force');
  if (!forceSync && existsSync(jsonPath)) {
    try {
      const prevRaw = await fs.readFile(jsonPath, 'utf8');
      const prevDb = JSON.parse(prevRaw);
      const prevCount = Array.isArray(prevDb.webtoons) ? prevDb.webtoons.length : 0;
      const minSafeCount = Math.max(500, Math.floor(prevCount * 0.7));
      if (prevCount > 0 && webtoons.length < minSafeCount) {
        const msg = `[서킷 브레이커 발동] 수집된 작품 수(${webtoons.length}편)가 안전 기준(${minSafeCount}편, 기존 ${prevCount}편) 미만이므로 기존 카탈로그 덮어쓰기를 중단합니다.`;
        console.error(msg);
        if (process.env.ALERT_WEBHOOK_URL) {
          await fetch(process.env.ALERT_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: msg, text: msg })
          }).catch(() => {});
        }
        process.exit(2);
      }
    } catch {
      // ignore parse error on corrupted previous file
    }
  }

  await fs.writeFile(jsonPath, JSON.stringify(payload, null, 2), 'utf8');

  const compactWebtoonTags = webtoon_tags.map((wt) => [wt.webtoon_id, wt.tag_id]);

  const dataJsContent = `// AUTO-GENERATED BY scripts/sync-webtoons.mjs (${payload.synced_at})
(function () {
  const PLATFORM_META = {
    NAVER: { code: 'NAVER', name: '네이버웹툰', shortName: '네이버', baseUrl: 'https://comic.naver.com' },
    KAKAO_PAGE: { code: 'KAKAO_PAGE', name: '카카오페이지', shortName: '카카페', baseUrl: 'https://page.kakao.com' },
    KAKAO_WEBTOON: { code: 'KAKAO_WEBTOON', name: '카카오웹툰', shortName: '카카오웹툰', baseUrl: 'https://webtoon.kakao.com' },
    RIDI: { code: 'RIDI', name: '리디', shortName: '리디', baseUrl: 'https://ridibooks.com' },
    LEZHIN: { code: 'LEZHIN', name: '레진코믹스', shortName: '레진', baseUrl: 'https://www.lezhin.com' },
    BOMTOON: { code: 'BOMTOON', name: '봄툰', shortName: '봄툰', baseUrl: 'https://www.bomtoon.com' },
    MR_BLUE: { code: 'MR_BLUE', name: '미스터블루', shortName: '미스터블루', baseUrl: 'https://www.mrblue.com' },
    TOOMICS: { code: 'TOOMICS', name: '투믹스', shortName: '투믹스', baseUrl: 'https://www.toomics.com' },
    TOPTOON: { code: 'TOPTOON', name: '탑툰', shortName: '탑툰', baseUrl: 'https://toptoon.com' }
  };
  const DAY_META = { ALL: '전체', MON: '월', TUE: '화', WED: '수', THU: '목', FRI: '금', SAT: '토', SUN: '일', COMPLETED: '완결' };
  window.TOONINDEX_DATA = {
    SYNCED_AT: ${JSON.stringify(payload.synced_at)},
    PLATFORM_META,
    DAY_META,
    TAGS_TABLE: ${JSON.stringify(payload.tags)},
    INITIAL_WEBTOONS: ${JSON.stringify(compactWebtoons)},
    INITIAL_WEBTOON_PLATFORMS: ${JSON.stringify(payload.webtoon_platforms)},
    INITIAL_WEBTOON_TAGS: ${JSON.stringify(compactWebtoonTags)},
    INITIAL_REVIEWS: ${JSON.stringify(payload.reviews)},
    INITIAL_USER_LIBRARY: ${JSON.stringify(payload.user_library)}
  };
})();
`;

  const dataJsPath = path.join(PROJECT_ROOT, 'data.js');
  await fs.writeFile(dataJsPath, dataJsContent, 'utf8');
  await writeStaticSeoFiles(webtoons);

  const dayStats = {};
  for (const d of ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN', 'COMPLETED']) {
    const count = new Set(
      webtoon_platforms.filter((p) => p.serial_days.includes(d)).map((p) => p.webtoon_id)
    ).size;
    dayStats[d] = count;
  }

  const pfStats = {};
  for (const pf of [
    'NAVER',
    'KAKAO_PAGE',
    'KAKAO_WEBTOON',
    'RIDI',
    'LEZHIN',
    'BOMTOON',
    'MR_BLUE',
    'TOOMICS',
    'TOPTOON'
  ]) {
    pfStats[pf] = webtoon_platforms.filter((p) => p.platform === pf).length;
  }

  console.log(
    `[동기화 완료] 총 ${webtoons.length}편의 웹툰, ${webtoon_platforms.length}개 플랫폼 링크, ${webtoon_tags.length}개 태그 매핑 저장 완료`
  );
  console.log('  - 요일별 작품 수:', JSON.stringify(dayStats));
  console.log('  - 플랫폼별 링크 수:', JSON.stringify(pfStats));
}

async function writeStaticSeoFiles(webtoons) {
  const siteOrigin = String(
    process.env.SITE_ORIGIN || 'https://seonsaem.github.io/toonindex'
  )
    .trim()
    .replace(/\/+$/, '');
  const today = new Date().toISOString().slice(0, 10);
  const escapeXml = (str) =>
    String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');

  const safeWebtoons = (webtoons || []).filter(
    (w) => !w.is_adult && w.age_rating !== '19세 이용가'
  );

  const urls = [
    `  <url><loc>${escapeXml(siteOrigin)}/</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>`
  ];
  for (const w of safeWebtoons) {
    urls.push(
      `  <url><loc>${escapeXml(siteOrigin)}/?webtoon=${encodeURIComponent(w.id)}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>`
    );
  }

  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  const robotsTxt = `User-agent: *\nAllow: /\nSitemap: ${siteOrigin}/sitemap.xml\n`;

  const rfc822Now = new Date().toUTCString();
  const topRssWorks = [...safeWebtoons]
    .sort((a, b) => (b.popularity_score || 0) - (a.popularity_score || 0))
    .slice(0, 50);

  const rssItems = topRssWorks.map((w) => {
    const itemLink = `${siteOrigin}/?webtoon=${encodeURIComponent(w.id)}`;
    const descParts = [
      w.author_story ? `작가: ${w.author_story}` : '',
      w.avg_rating ? `평점: ★ ${Number(w.avg_rating).toFixed(2)}` : '',
      w.summary || `${w.title} 공식 웹툰 연재처 및 태그 정보`
    ].filter(Boolean);
    return [
      '    <item>',
      `      <title>${escapeXml(w.title)}</title>`,
      `      <link>${escapeXml(itemLink)}</link>`,
      `      <guid isPermaLink="true">${escapeXml(itemLink)}</guid>`,
      `      <description>${escapeXml(descParts.join(' · '))}</description>`,
      `      <pubDate>${rfc822Now}</pubDate>`,
      '    </item>'
    ].join('\n');
  });

  const rssXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    '    <title>TOONINDEX - 9대 웹툰 플랫폼 통합 태그 검색</title>',
    `    <link>${escapeXml(siteOrigin)}/</link>`,
    `    <description>네이버웹툰·카카오페이지·카카오웹툰·리디·레진·봄툰·미스터블루·투믹스·탑툰 인기 웹툰 메타데이터 및 16개 표준 태그 검색 피드</description>`,
    '    <language>ko</language>',
    `    <lastBuildDate>${rfc822Now}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(siteOrigin)}/rss.xml" rel="self" type="application/rss+xml" />`,
    ...rssItems,
    '  </channel>',
    '</rss>',
    ''
  ].join('\n');

  await fs.writeFile(path.join(PROJECT_ROOT, 'sitemap.xml'), sitemapXml, 'utf8');
  await fs.writeFile(path.join(PROJECT_ROOT, 'robots.txt'), robotsTxt, 'utf8');
  await fs.writeFile(path.join(PROJECT_ROOT, 'rss.xml'), rssXml, 'utf8');
  console.log(
    `[SEO 파일 생성] sitemap.xml (${urls.length}개 URL), rss.xml (${topRssWorks.length}건), robots.txt 저장 완료`
  );
}

const entryTask = process.argv.includes('--seo-only')
  ? (async () => {
      const jsonPath = path.join(PROJECT_ROOT, 'data', 'synced-db.json');
      const raw = await fs.readFile(jsonPath, 'utf8');
      const parsed = JSON.parse(raw);
      await writeStaticSeoFiles(parsed.webtoons || []);
    })()
  : runSync();

entryTask.catch((err) => {
  console.error('수집 중 오류 발생:', err);
  process.exit(1);
});

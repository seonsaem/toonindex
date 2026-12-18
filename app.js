(function () {
  const {
    SYNCED_AT,
    PLATFORM_META,
    DAY_META,
    TAGS_TABLE,
    INITIAL_WEBTOONS,
    INITIAL_WEBTOON_PLATFORMS,
    INITIAL_WEBTOON_TAGS,
    INITIAL_REVIEWS,
    INITIAL_USER_LIBRARY
  } = window.TOONINDEX_DATA;

  const PAGE_SIZE = 24;
  const API_ORIGIN =
    window.location.protocol === 'file:' ? 'http://localhost:4173' : '';
  const IS_STATIC_GITHUB_PAGES =
    typeof window !== 'undefined' &&
    window.location.hostname.endsWith('.github.io');

  const STORAGE_KEYS = {
    LIBRARY: 'toonindex_user_library_v1',
    REVIEWS: 'toonindex_reviews_v1',
    LIKED_REVIEWS: 'toonindex_liked_reviews_v1',
    CUSTOM_TAGS: 'toonindex_custom_tags_v1',
    HYDRATED: 'toonindex_hydrated_details_v1',
    NICKNAME: 'toonindex_nickname_v1',
    THEME: 'toonindex_theme_v1',
    BLUR_ADULT: 'toonindex_blur_adult_v1',
    AGE_VERIFIED: 'toonindex_age_verified_v1',
    BACKUP_CODE: 'toonindex_backup_code_v1',
    LOCAL_BACKUPS: 'toonindex_local_backups_v1',
    REVIEW_TOKENS: 'toonindex_review_tokens_v1'
  };

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeReadStorage(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function safeWriteStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore quota or private mode errors
    }
  }

  const db = {
    webtoons: structuredClone(INITIAL_WEBTOONS),
    webtoon_platforms: structuredClone(INITIAL_WEBTOON_PLATFORMS),
    tags: structuredClone(TAGS_TABLE),
    webtoon_tags: INITIAL_WEBTOON_TAGS.map((wt) =>
      Array.isArray(wt) ? { webtoon_id: wt[0], tag_id: wt[1] } : structuredClone(wt)
    ),
    reviews: structuredClone(INITIAL_REVIEWS),
    user_library: structuredClone(INITIAL_USER_LIBRARY)
  };

  // O(1) 고속 조회를 위한 인메모리 인덱스 맵 (9대 플랫폼 전체 즉시 필터링용)
  const webtoonById = new Map();
  const platformsByWebtoonId = new Map();
  const tagsByWebtoonId = new Map();
  const tagById = new Map();
  const baseStatsByWebtoonId = new Map();

  function rebuildIndexes() {
    webtoonById.clear();
    platformsByWebtoonId.clear();
    tagsByWebtoonId.clear();
    tagById.clear();

    for (const t of db.tags) {
      tagById.set(t.id, t);
    }
    for (const w of db.webtoons) {
      w.author_art = w.author_art || w.author_story;
      w.is_adult = Boolean(w.is_adult || w.age_rating === '19세 이용가');
      w.age_rating = w.age_rating || (w.is_adult ? '19세 이용가' : '전체 이용가');
      w.official_tags = Array.isArray(w.official_tags) ? w.official_tags : [];
      w.detailLoaded = Boolean(w.detailLoaded);
      webtoonById.set(w.id, w);
      platformsByWebtoonId.set(w.id, []);
      tagsByWebtoonId.set(w.id, []);
      if (!baseStatsByWebtoonId.has(w.id)) {
        baseStatsByWebtoonId.set(w.id, {
          avg_rating: w.avg_rating,
          review_count: w.review_count
        });
      }
    }
    for (const p of db.webtoon_platforms) {
      const list = platformsByWebtoonId.get(p.webtoon_id);
      if (list) list.push(p);
    }
    for (const w of db.webtoons) {
      if (!w.summary) {
        const pfs = platformsByWebtoonId.get(w.id) || [];
        const pfNames =
          pfs
            .map((p) => PLATFORM_META[p.platform]?.name || p.platform)
            .join('·') || '공식 플랫폼';
        const statusLabel = pfs[0]?.status === '완결' ? '완결' : '연재';
        w.summary = `${w.title} — ${w.author_story} 작가의 ${pfNames} ${statusLabel} 웹툰입니다.`;
      }
    }
    for (const wt of db.webtoon_tags) {
      const list = tagsByWebtoonId.get(wt.webtoon_id);
      const tagObj = tagById.get(wt.tag_id);
      if (list && tagObj && !list.some((existing) => existing.id === tagObj.id)) {
        list.push(tagObj);
      }
    }
  }

  rebuildIndexes();

  // localStorage 상태 복원 (내 서재, 한줄평, 추천한 리뷰, 커스텀 태그, 온디맨드 상세 캐시)
  const hydratedCache = safeReadStorage(STORAGE_KEYS.HYDRATED, {});
  const likedReviewIds = new Set(safeReadStorage(STORAGE_KEYS.LIKED_REVIEWS, []));
  const customTagPairs = safeReadStorage(STORAGE_KEYS.CUSTOM_TAGS, []);
  const reviewTokens = safeReadStorage(STORAGE_KEYS.REVIEW_TOKENS, {});

  function saveReviewTokensToStorage() {
    safeWriteStorage(STORAGE_KEYS.REVIEW_TOKENS, reviewTokens);
  }

  function canDeleteReview(review) {
    if (!review || !review.is_custom) return false;
    return Boolean(reviewTokens[review.id] || review.local_only);
  }

  function saveLikedReviewsToStorage() {
    safeWriteStorage(STORAGE_KEYS.LIKED_REVIEWS, [...likedReviewIds]);
  }

  function saveCustomTagsToStorage() {
    safeWriteStorage(STORAGE_KEYS.CUSTOM_TAGS, customTagPairs);
  }

  function applyCustomTagsToDb(pairs) {
    for (const pair of pairs) {
      const wid = Number(pair.webtoon_id);
      const tid = Number(pair.tag_id);
      if (!wid || !tid) continue;
      const exists = db.webtoon_tags.some(
        (wt) => wt.webtoon_id === wid && wt.tag_id === tid
      );
      if (!exists) {
        db.webtoon_tags.push({ webtoon_id: wid, tag_id: tid, is_custom: true });
      }
    }
    rebuildIndexes();
  }

  function applyHydratedCache() {
    for (const [idStr, data] of Object.entries(hydratedCache)) {
      const w = webtoonById.get(Number(idStr));
      if (!w || !data) continue;
      if (data.summary) w.summary = data.summary;
      if (data.age_rating) w.age_rating = data.age_rating;
      if (data.author_story) w.author_story = data.author_story;
      if (data.author_art) w.author_art = data.author_art;
      if (Array.isArray(data.official_tags) && data.official_tags.length > 0) {
        w.official_tags = data.official_tags;
      }
      if (data.latest_episode) {
        const pfs = getPlatformsForWebtoon(w.id);
        const naverPf = pfs.find((p) => p.platform === 'NAVER') || pfs[0];
        if (naverPf) {
          naverPf.latest_episode = data.latest_episode;
          naverPf.free_episode_count =
            data.free_episode_count || Math.max(1, data.latest_episode - 5);
        }
      }
      w.detailLoaded = true;
    }
  }

  function recalculateWebtoonRating(webtoonId) {
    const w = webtoonById.get(webtoonId);
    const base = baseStatsByWebtoonId.get(webtoonId);
    if (!w || !base) return;

    const customReviews = db.reviews.filter(
      (r) => r.webtoon_id === webtoonId && r.is_custom
    );
    const totalCount = base.review_count + customReviews.length;
    const customSum = customReviews.reduce((acc, r) => acc + r.rating, 0);
    const weighted =
      (base.avg_rating * base.review_count + customSum) / Math.max(1, totalCount);

    w.review_count = totalCount;
    w.avg_rating = Number(Math.min(5.0, Math.max(1.0, weighted)).toFixed(2));
  }

  function loadPersistedData() {
    applyHydratedCache();
    applyCustomTagsToDb(customTagPairs);

    const savedReviews = safeReadStorage(STORAGE_KEYS.REVIEWS, null);
    if (Array.isArray(savedReviews)) {
      db.reviews = savedReviews;
      const customWebtoonIds = new Set(
        db.reviews.filter((r) => r.is_custom).map((r) => r.webtoon_id)
      );
      for (const wid of customWebtoonIds) {
        recalculateWebtoonRating(wid);
      }
    }

    const savedLibrary = safeReadStorage(STORAGE_KEYS.LIBRARY, null);
    if (Array.isArray(savedLibrary)) {
      db.user_library = savedLibrary.filter((item) =>
        webtoonById.has(Number(item.webtoon_id))
      );
    }
  }

  function saveLibraryToStorage() {
    safeWriteStorage(STORAGE_KEYS.LIBRARY, db.user_library);
  }

  function saveReviewsToStorage() {
    safeWriteStorage(STORAGE_KEYS.REVIEWS, db.reviews);
  }

  // 서버 공용 커뮤니티 스토어(/api/community)와 동기화
  async function syncCommunityFromServer() {
    if (IS_STATIC_GITHUB_PAGES) return;
    try {
      const res = await fetch(`${API_ORIGIN}/api/community`);
      if (!res.ok) return;
      const store = await res.json();

      let changed = false;
      if (Array.isArray(store.custom_reviews)) {
        for (const sr of store.custom_reviews) {
          const existing = db.reviews.find((r) => r.id === sr.id);
          if (!existing) {
            db.reviews.unshift(sr);
            recalculateWebtoonRating(sr.webtoon_id);
            changed = true;
          } else if (
            existing.is_blinded !== sr.is_blinded ||
            existing.like_count !== sr.like_count
          ) {
            existing.is_blinded = sr.is_blinded;
            existing.user_nickname = sr.user_nickname;
            existing.comment = sr.comment;
            existing.like_count = sr.like_count;
            changed = true;
          }
        }
      }

      if (Array.isArray(store.custom_tags) && store.custom_tags.length > 0) {
        applyCustomTagsToDb(store.custom_tags);
        changed = true;
      }

      if (changed) {
        saveReviewsToStorage();
        renderWebtoonGrid();
        renderCurationTab();
      }
    } catch {
      // ignore when running purely offline
    }
  }

  loadPersistedData();

  const savedTheme = safeReadStorage(STORAGE_KEYS.THEME, 'dark');
  let sessionBlurAdult = true;
  try {
    const rawSessionBlur = window.sessionStorage.getItem(STORAGE_KEYS.BLUR_ADULT);
    if (rawSessionBlur !== null) sessionBlurAdult = JSON.parse(rawSessionBlur) !== false;
  } catch {
    sessionBlurAdult = true;
  }
  const adultAuth = window.TOONINDEX_ADULT_AUTH || null;
  const savedAgeVerified = Boolean(adultAuth && adultAuth.isVerified());
  const savedBackupCode = safeReadStorage(STORAGE_KEYS.BACKUP_CODE, '');

  const state = {
    activeTab: 'explore',
    searchQuery: '',
    selectedPlatform: 'ALL',
    multiPlatformOnly: false,
    selectedDay: 'ALL',
    ageFilter: savedAgeVerified ? 'ALL' : 'GENERAL',
    tagCategory: 'ALL',
    blurAdultCovers: Boolean(sessionBlurAdult),
    strictYouthProtection: false,
    contactEmail: 'support@toonindex.kr',
    affiliatePartners: { ridi: '', kyobo: '' },
    ageVerified: savedAgeVerified,
    backupCode: String(savedBackupCode || ''),
    selectedTagIds: new Set(),
    sortBy: 'popular',
    visibleCount: PAGE_SIZE,
    libraryFilter: 'ALL',
    curationMode: 'RANKING',
    rankingFilter: 'ALL',
    reviewFeedFilter: 'LATEST',
    currentModalWebtoonId: null,
    tagDrawerOpen: false,
    theme: savedTheme === 'light' ? 'light' : 'dark'
  };

  function sendOutlinkBeacon(webtoonId, platformCode) {
    if (!webtoonId || !platformCode) return;
    window.TOONINDEX_ANALYTICS?.track('official_outlink_click', {
      webtoon_id: Number(webtoonId),
      platform: String(platformCode)
    });
    if (IS_STATIC_GITHUB_PAGES) return;
    const payload = JSON.stringify({
      webtoon_id: Number(webtoonId),
      platform: String(platformCode)
    });
    try {
      if (navigator.sendBeacon) {
        const blob = new Blob([payload], { type: 'application/json' });
        navigator.sendBeacon(`${API_ORIGIN}/api/stats/outlink`, blob);
        return;
      }
    } catch {
      // fallback below
    }
    fetch(`${API_ORIGIN}/api/stats/outlink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true
    }).catch(() => {});
  }

  let pendingAgeAction = null;
  let tasteCurationRenderer = null;

  function syncAgeFilterButtonsUi() {
    document.querySelectorAll('#ageFilterGroup .age-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.age === state.ageFilter);
    });
  }

  function showAgeVerifyError(message) {
    const errEl = document.getElementById('ageVerifyErrorMsg');
    if (!errEl) return;
    if (!message) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
      return;
    }
    errEl.textContent = message;
    errEl.classList.remove('hidden');
  }

  function requireAdultAgeVerification(onApproved) {
    if (adultAuth && !adultAuth.isVerified()) {
      state.ageVerified = false;
    }
    if (state.ageVerified) {
      onApproved();
      return;
    }
    pendingAgeAction = onApproved;
    const modal = document.getElementById('ageVerifyModalBackdrop');
    if (modal) {
      const birthInput = document.getElementById('adultBirthInput');
      const agreeCheck = document.getElementById('adultLegalAgreeCheck');
      const rememberCheck = document.getElementById('adultRemember24hCheck');
      const portoneZone = document.getElementById('portoneVerifyZone');
      const dobForm = document.getElementById('dobVerifyForm');

      if (birthInput) birthInput.value = '';
      if (agreeCheck) agreeCheck.checked = false;
      if (rememberCheck) rememberCheck.checked = false;
      showAgeVerifyError('');

      const portoneReady = Boolean(adultAuth && adultAuth.isPortOneReady());
      if (portoneZone) portoneZone.classList.toggle('hidden', !portoneReady);
      if (dobForm) {
        const providerCfg = adultAuth?.getConfig?.().provider;
        dobForm.classList.toggle('hidden', portoneReady && providerCfg === 'PORTONE');
      }

      modal.classList.remove('hidden');
      modal.setAttribute('aria-hidden', 'false');
      if (birthInput && !portoneReady) {
        setTimeout(() => birthInput.focus(), 40);
      }
    }
  }

  function revokeAdultAgeVerification() {
    if (adultAuth) adultAuth.clearVerification();
    state.ageVerified = false;
    state.blurAdultCovers = true;
    state.ageFilter = 'GENERAL';
    state.visibleCount = PAGE_SIZE;
    if (state.rankingFilter === 'ADULT_TOP') {
      state.rankingFilter = 'ALL';
    }
    try {
      window.sessionStorage.setItem(STORAGE_KEYS.BLUR_ADULT, JSON.stringify(true));
    } catch {
      // ignore
    }
    if (state.currentModalWebtoonId !== null) {
      const currentW = webtoonById.get(state.currentModalWebtoonId);
      if (currentW && isAdultWebtoon(currentW)) {
        closeDetailModal();
      }
    }
    syncAgeFilterButtonsUi();
    renderSpotlightBar();
    renderTagFilterChips();
    renderWebtoonGrid();
    renderLibraryTab();
    renderCurationTab();
    showToast('성인 인증이 해제되어 일반 보호 모드로 전환되었습니다.');
  }

  function isAdultWebtoon(w) {
    return Boolean(w && (w.is_adult || w.age_rating === '19세 이용가'));
  }

  function getAdultBlurClass(w) {
    return isAdultWebtoon(w) && state.blurAdultCovers ? 'adult-blurred' : '';
  }

  const RANKING_FILTERS = [
    { key: 'ALL', label: '전체 TOP 20' },
    { key: 'ADULT_TOP', label: '19+ 인기 TOP' },
    { key: 'MULTI', label: '동시연재 비교' },
    { key: 'PF_NAVER', label: '네이버 TOP' },
    { key: 'PF_KAKAO_PAGE', label: '카카오페이지 TOP' },
    { key: 'PF_KAKAO_WEBTOON', label: '카카오웹툰 TOP' },
    { key: 'PF_RIDI', label: '리디 TOP' },
    { key: 'PF_LEZHIN', label: '레진 TOP' },
    { key: 'PF_BOMTOON', label: '봄툰 TOP' },
    { key: 'PF_MR_BLUE', label: '미스터블루 TOP' },
    { key: 'PF_TOOMICS', label: '투믹스 TOP' },
    { key: 'PF_TOPTOON', label: '탑툰 TOP' },
    { key: 'TAG_1', label: '#회귀·빙의' },
    { key: 'TAG_2', label: '#먼치킨' },
    { key: 'TAG_6', label: '#로맨스판타지' },
    { key: 'TAG_15', label: '#BL·GL' },
    { key: 'TAG_4', label: '#무협·사극' },
    { key: 'TAG_3', label: '#두뇌싸움' }
  ];

  const REVIEW_FEED_FILTERS = [
    { key: 'LATEST', label: '최신순' },
    { key: 'LIKES', label: '공감순' },
    { key: 'CLEAN', label: '스포일러 제외' }
  ];

  function getTodayDateString() {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  const PORTABLE_PF_LIST = [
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

  function encodePortableLibrary(items) {
    if (!Array.isArray(items) || items.length === 0) return 'TKP-EMPTY';
    const raw = items
      .slice(0, 300)
      .filter((it) => Number(it && it.webtoon_id) > 0)
      .map((it) => {
        const wid = Number(it.webtoon_id);
        const ep = Math.max(0, Number(it.last_read_episode) || 0);
        const pfIdx = Math.max(0, PORTABLE_PF_LIST.indexOf(it.preferred_platform));
        return `${wid}.${ep}.${pfIdx}`;
      })
      .join('~');
    if (!raw) return 'TKP-EMPTY';
    const b64 = btoa(raw)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    return `TKP-${b64}`;
  }

  function decodePortableLibrary(rawInput) {
    let token = String(rawInput || '').trim();
    if (!token) return null;

    if (token.includes('lib=')) {
      try {
        if (/^https?:\/\//i.test(token)) {
          token = (new URL(token).searchParams.get('lib') || '').trim();
        } else {
          const queryPart = token.includes('?')
            ? token.split('?').slice(1).join('?')
            : token;
          token = (new URLSearchParams(queryPart).get('lib') || '').trim();
        }
      } catch {
        return null;
      }
    }

    if (!/^tkp-/i.test(token)) return null;
    const payload = token.slice(4);
    if (!payload) return null;
    if (payload.toUpperCase() === 'EMPTY') return [];
    if (!/^[A-Za-z0-9_-]+$/.test(payload)) return null;

    let raw = '';
    try {
      const stdB64 = payload.replace(/-/g, '+').replace(/_/g, '/');
      const padLen = (4 - (stdB64.length % 4)) % 4;
      raw = atob(stdB64 + '='.repeat(padLen));
    } catch {
      return null;
    }

    if (!raw) return [];
    const parts = raw.split('~');
    const today = getTodayDateString();
    const reconstructed = [];
    const seenIds = new Set();

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!/^\d+\.\d+\.\d+$/.test(part)) return null;
      const [widStr, epStr, pfIdxStr] = part.split('.');
      const wid = Number(widStr);
      const ep = Math.max(0, Number(epStr) || 0);
      const pfIdx = Number(pfIdxStr);
      if (!webtoonById.has(wid) || seenIds.has(wid)) continue;
      seenIds.add(wid);
      const platforms = getPlatformsForWebtoon(wid);
      const fallbackPf = platforms[0] ? platforms[0].platform : 'NAVER';
      const pfCode = PORTABLE_PF_LIST[pfIdx] || fallbackPf;
      reconstructed.push({
        id: Date.now() + i,
        webtoon_id: wid,
        preferred_platform: pfCode,
        watch_status: 'READING',
        last_read_episode: ep,
        updated_at: today
      });
    }

    return reconstructed;
  }

  function ensureDirectCoverExt(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return './icon.svg';
    try {
      const parsed = new URL(rawUrl);
      if (parsed.hostname.toLowerCase().endsWith('kakaopagecdn.com')) {
        if (!/\.(jpg|jpeg|png|webp)$/i.test(parsed.pathname)) {
          parsed.pathname = `${parsed.pathname}.webp`;
          return parsed.toString();
        }
      }
    } catch {
      // ignore malformed URL
    }
    return rawUrl;
  }

  function getCoverSrc(rawUrl) {
    if (!rawUrl) return './icon.svg';
    if (rawUrl.startsWith('/api/cover')) {
      if (IS_STATIC_GITHUB_PAGES) {
        try {
          const parsed = new URL(rawUrl, window.location.origin);
          const directUrl =
            parsed.searchParams.get('url') ||
            parsed.searchParams.get('fallback') ||
            '';
          if (directUrl.startsWith('https://')) {
            return ensureDirectCoverExt(directUrl);
          }
        } catch {
          // fallback below
        }
        return './icon.svg';
      }
      return `${API_ORIGIN}${rawUrl}`;
    }
    if (rawUrl.startsWith('https://')) {
      const normalized = ensureDirectCoverExt(rawUrl);
      if (IS_STATIC_GITHUB_PAGES) {
        return normalized;
      }
      return `${API_ORIGIN}/api/cover?url=${encodeURIComponent(normalized)}`;
    }
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}v=${encodeURIComponent(SYNCED_AT || '3')}`;
  }

  function getCoverStyle(w) {
    if (
      !w ||
      !w.bg_url ||
      !String(w.thumbnail_url || '').includes('kakaopagecdn.com')
    ) {
      return '';
    }
    const rawBg = String(w.bg_url).trim();
    if (!rawBg.startsWith('https://')) return '';
    const safeBg = ensureDirectCoverExt(rawBg).replace(/["'()\\]/g, '');
    const rawColor = String(w.bg_color || '#18181b').trim();
    const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '#18181b';
    return `background: ${safeColor} url('${safeBg}') center / cover no-repeat;`;
  }

  function getPlatformsForWebtoon(webtoonId) {
    return platformsByWebtoonId.get(webtoonId) || [];
  }

  function getTagsForWebtoon(webtoonId) {
    return tagsByWebtoonId.get(webtoonId) || [];
  }

  function getReviewsForWebtoon(webtoonId) {
    return db.reviews
      .filter((r) => r.webtoon_id === webtoonId)
      .sort((a, b) => b.id - a.id);
  }

  function getLibraryEntry(webtoonId) {
    return db.user_library.find((item) => item.webtoon_id === webtoonId) || null;
  }

  function getMaxLatestEpisode(webtoonId) {
    const platforms = getPlatformsForWebtoon(webtoonId);
    return platforms.reduce((max, p) => Math.max(max, p.latest_episode), 0);
  }

  function showToast(message) {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    toast.className = 'toast-msg';
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 2400);
  }

  // ============================================================================
  // Stage 4: Native Curation & Benefit Comparison Spotlight Bar
  // ============================================================================
  function renderSpotlightBar() {
    const barEl = document.getElementById('featuredSpotlightBar');
    if (!barEl) return;

    const multiWorks = db.webtoons.filter(
      (w) =>
        getPlatformsForWebtoon(w.id).length >= 2 &&
        (state.ageVerified || !isAdultWebtoon(w))
    );
    if (multiWorks.length === 0) {
      barEl.classList.add('hidden');
      return;
    }
    barEl.classList.remove('hidden');

    const pick = multiWorks[0];
    const pfs = getPlatformsForWebtoon(pick.id);
    const pfNames = pfs.map((p) => PLATFORM_META[p.platform].shortName).join(' · ');
    const maxFree = pfs.reduce((m, p) => Math.max(m, p.free_episode_count), 0);

    barEl.innerHTML = `
      <div style="display: flex; align-items: center; gap: 8px; min-width: 0;" data-open-modal="${pick.id}">
        <span class="spotlight-badge">PICK</span>
        <div style="font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
          <strong>${escapeHtml(pick.title)}</strong>
          <span style="color: var(--text-sub); margin-left: 6px;">${escapeHtml(pfNames)} 동시연재 (무료 ${maxFree}화)</span>
        </div>
      </div>
      <span style="font-size: 11.5px; font-weight: 700; color: var(--text-sub); white-space: nowrap;" data-open-modal="${pick.id}">비교 &gt;</span>
    `;
  }

  // ============================================================================
  // 1. Explore View (3,700+ Webtoons Instant Search & Paginated Grid)
  // ============================================================================
  function renderTagFilterChips() {
    const adultCountTab = document.getElementById('adultCountTab');
    if (adultCountTab) {
      const adultTotal = db.webtoons.filter((w) => isAdultWebtoon(w)).length;
      adultCountTab.textContent = state.ageVerified
        ? `19+ (${adultTotal})`
        : `🔒 19+ (${adultTotal})`;
    }

    const blurBtn = document.getElementById('adultBlurToggleBtn');
    if (blurBtn) {
      blurBtn.classList.toggle('hidden', !state.ageVerified);
      blurBtn.classList.toggle('active', state.blurAdultCovers);
      blurBtn.textContent = state.blurAdultCovers ? '19+ 블러 ON' : '19+ 블러 OFF';
    }

    const lockResetBtn = document.getElementById('adultLockResetBtn');
    if (lockResetBtn) {
      lockResetBtn.classList.toggle('hidden', !state.ageVerified);
    }

    syncAgeFilterButtonsUi();

    const visibleTags = db.tags.filter(
      (tag) => state.tagCategory === 'ALL' || tag.category === state.tagCategory
    );

    const container = document.getElementById('tagFilterGroup');
    container.innerHTML = visibleTags
      .map((tag) => {
        const isActive = state.selectedTagIds.has(tag.id);
        return `<button type="button" class="tag-chip ${isActive ? 'active' : ''}" data-tag-id="${tag.id}">#${escapeHtml(tag.name)}</button>`;
      })
      .join('');
  }

  function getFilteredWebtoons() {
    const q = state.searchQuery.trim().toLowerCase();
    const hasQuery = q !== '';
    const needPlatform = state.selectedPlatform !== 'ALL';
    const needDay = state.selectedDay !== 'ALL';
    const needTags = state.selectedTagIds.size > 0;
    const needAge = state.ageFilter !== 'ALL';

    return db.webtoons
      .filter((w) => {
        const isAdult = isAdultWebtoon(w);
        if (!state.ageVerified && isAdult) return false;
        if (needAge) {
          if (state.ageFilter === 'GENERAL' && isAdult) return false;
          if (state.ageFilter === 'ADULT' && !isAdult) return false;
        }

        const platforms = getPlatformsForWebtoon(w.id);
        const tags = getTagsForWebtoon(w.id);

        if (hasQuery) {
          const inTitle = (w.title || '').toLowerCase().includes(q);
          const inAuthor =
            (w.author_story || '').toLowerCase().includes(q) ||
            (w.author_art || '').toLowerCase().includes(q);
          const inSummary = (w.summary || '').toLowerCase().includes(q);
          const inTags =
            tags.some((t) => t.name.toLowerCase().includes(q)) ||
            (w.official_tags || []).some((ot) => ot.toLowerCase().includes(q));
          if (!inTitle && !inAuthor && !inSummary && !inTags) return false;
        }

        if (needPlatform) {
          const hasPlatform = platforms.some(
            (p) => p.platform === state.selectedPlatform
          );
          if (!hasPlatform) return false;
        }

        if (state.multiPlatformOnly && platforms.length < 2) {
          return false;
        }

        if (needDay) {
          const hasDay = platforms.some((p) =>
            p.serial_days.includes(state.selectedDay)
          );
          if (!hasDay) return false;
        }

        if (needTags) {
          const webtoonTagIds = new Set(tags.map((t) => t.id));
          for (const reqTagId of state.selectedTagIds) {
            if (!webtoonTagIds.has(reqTagId)) return false;
          }
        }

        return true;
      })
      .sort((a, b) => {
        if (state.sortBy === 'popular') {
          if (state.selectedPlatform !== 'ALL' && a.platform_rank !== b.platform_rank) {
            return (a.platform_rank || 999) - (b.platform_rank || 999);
          }
          return (b.popularity_score || 0) - (a.popularity_score || 0);
        }
        if (state.sortBy === 'rating') {
          if (b.avg_rating !== a.avg_rating) return b.avg_rating - a.avg_rating;
          return (b.popularity_score || 0) - (a.popularity_score || 0);
        }
        if (state.sortBy === 'reviews') return b.review_count - a.review_count;
        if (state.sortBy === 'episode') {
          return getMaxLatestEpisode(b.id) - getMaxLatestEpisode(a.id);
        }
        return 0;
      });
  }

  function renderWebtoonGrid() {
    const grid = document.getElementById('webtoonGrid');
    const filtered = getFilteredWebtoons();
    document.getElementById('activeFiltersSummary').textContent = `${filtered.length.toLocaleString()}편`;

    if (filtered.length === 0) {
      grid.innerHTML = `
        <div style="grid-column: 1 / -1; padding: 64px 20px; text-align: center; border: 1px solid var(--border-line); border-radius: var(--radius-frame); background: var(--bg-surface);">
          <p style="font-size: 15px; font-weight: 700; margin-bottom: 14px;">일치하는 작품이 없습니다.</p>
          <button type="button" id="emptyResetBtn" class="btn-primary">필터 초기화</button>
        </div>
      `;
      const emptyResetBtn = document.getElementById('emptyResetBtn');
      if (emptyResetBtn) {
        emptyResetBtn.addEventListener('click', resetAllFilters);
      }
      return;
    }

    const visibleItems = filtered.slice(0, state.visibleCount);

    const cardsHtml = visibleItems
      .map((w) => {
        const platforms = getPlatformsForWebtoon(w.id);
        const tags = getTagsForWebtoon(w.id);
        const libEntry = getLibraryEntry(w.id);
        const maxEp = getMaxLatestEpisode(w.id);
        const isAdult = isAdultWebtoon(w);

        const platformNames = platforms
          .map((p) => PLATFORM_META[p.platform].shortName)
          .join('·');

        const tagsHtml = tags
          .slice(0, 3)
          .map((t) => {
            const isMatched = state.selectedTagIds.has(t.id);
            return `<span class="poster-tag ${isMatched ? 'matched' : ''}" data-card-tag-id="${t.id}">#${escapeHtml(t.name)}</span>`;
          })
          .join('');

        return `
          <article class="poster-item" data-webtoon-id="${w.id}">
            <div class="poster-cover-wrap" data-open-modal="${w.id}">
              <img
                src="${escapeHtml(getCoverSrc(w.thumbnail_url))}"
                alt="${escapeHtml(w.title)}"
                class="poster-cover-img ${getAdultBlurClass(w)}"
                style="${escapeHtml(getCoverStyle(w))}"
                referrerpolicy="no-referrer"
                loading="lazy"
                onerror="this.onerror=null;this.src='./icon.svg';"
              />
            </div>

            <div class="poster-meta-top">
              <span class="poster-platforms" style="display: inline-flex; align-items: center; gap: 4px;">
                ${isAdult ? '<span class="age-19-chip">19+</span>' : ''}
                <span>${escapeHtml(platformNames)} · ${maxEp}화</span>
              </span>
              <span class="poster-rating">★ ${w.avg_rating.toFixed(2)}</span>
            </div>

            <h3 class="poster-title" data-open-modal="${w.id}">${escapeHtml(w.title)}</h3>
            <p class="poster-author">${escapeHtml(w.author_story)}</p>

            <div class="poster-tags">
              ${tagsHtml}
            </div>

            <button
              type="button"
              class="btn-bookmark-full ${libEntry ? 'saved' : ''}"
              data-toggle-library="${w.id}"
            >
              ${libEntry ? '서재 등록됨' : '+ 내 서재'}
            </button>
          </article>
        `;
      })
      .join('');

    const hasMore = filtered.length > state.visibleCount;
    const loadMoreHtml = hasMore
      ? `
        <div style="grid-column: 1 / -1; padding: 12px 0 8px;">
          <button
            type="button"
            id="loadMoreWebtoonsBtn"
            class="btn-bookmark-full"
            style="height: 42px; font-size: 13px; font-weight: 700;"
          >
            더보기 (${visibleItems.length.toLocaleString()} / ${filtered.length.toLocaleString()}편)
          </button>
        </div>
      `
      : '';

    grid.innerHTML = cardsHtml + loadMoreHtml;
  }

  // ============================================================================
  // 2. Library View (Persisted in localStorage)
  // ============================================================================
  function calculateTotalUnreadEpisodes() {
    return db.user_library.reduce((sum, item) => {
      const w = webtoonById.get(item.webtoon_id);
      if (!w || (!state.ageVerified && isAdultWebtoon(w))) return sum;
      const maxEp = getMaxLatestEpisode(item.webtoon_id);
      const unread = Math.max(0, maxEp - item.last_read_episode);
      return sum + unread;
    }, 0);
  }

  function updateHeaderUnreadBadge() {
    const totalUnread = calculateTotalUnreadEpisodes();
    const badgeEl = document.getElementById('headerUnreadBadge');
    if (badgeEl) {
      badgeEl.textContent = String(totalUnread);
      badgeEl.classList.toggle('hidden', totalUnread <= 0);
    }
  }

  function renderLibraryTab() {
    updateHeaderUnreadBadge();
    const codeEl = document.getElementById('currentBackupCodeDisplay');
    if (codeEl) {
      codeEl.textContent = state.backupCode
        ? state.backupCode.length > 14
          ? `${state.backupCode.slice(0, 11)}…`
          : state.backupCode
        : '코드 미발급';
      codeEl.title = state.backupCode || '';
    }
    const statsContainer = document.getElementById('librarySummaryStats');
    const listContainer = document.getElementById('libraryListContainer');

    const visibleLibraryBase = db.user_library.filter((item) => {
      const w = webtoonById.get(item.webtoon_id);
      if (!w) return false;
      if (!state.ageVerified && isAdultWebtoon(w)) return false;
      return true;
    });
    const hiddenAdultCount = db.user_library.length - visibleLibraryBase.length;

    const totalSaved = visibleLibraryBase.length;
    const totalUnread = visibleLibraryBase.reduce((sum, item) => {
      const maxEp = getMaxLatestEpisode(item.webtoon_id);
      return sum + Math.max(0, maxEp - item.last_read_episode);
    }, 0);

    statsContainer.innerHTML = `
      <span>구독 <strong>${totalSaved}</strong>편</span>
      <span style="color: var(--accent);">미열람 <strong>${totalUnread}</strong>화</span>
    `;

    const hiddenAdultBannerHtml =
      hiddenAdultCount > 0
        ? `
          <div class="library-adult-hidden-bar">
            <span>성인 인증 후 표시되는 19+ 보관 작품 <strong>${hiddenAdultCount}편</strong>이 숨겨져 있습니다.</span>
            <button type="button" class="step-btn" data-trigger-adult-verify="library" style="height: 26px; padding: 0 9px; flex-shrink: 0;">성인 인증</button>
          </div>
        `
        : '';

    const filteredLibrary = visibleLibraryBase.filter((item) => {
      const maxEp = getMaxLatestEpisode(item.webtoon_id);
      const unread = Math.max(0, maxEp - item.last_read_episode);
      if (state.libraryFilter === 'UNREAD') return unread > 0;
      if (state.libraryFilter === 'DONE') return unread === 0;
      return true;
    });

    if (filteredLibrary.length === 0) {
      listContainer.innerHTML = `
        ${hiddenAdultBannerHtml}
        <div style="grid-column: 1 / -1; padding: 48px 20px; text-align: center; border: 1px solid var(--border-line); border-radius: var(--radius-frame); background: var(--bg-surface);">
          <p style="font-size: 14.5px; color: var(--text-sub);">
            ${totalSaved === 0 ? '등록된 작품이 없습니다.' : '해당 조건의 구독 작품이 없습니다.'}
          </p>
        </div>
      `;
      return;
    }

    listContainer.innerHTML =
      hiddenAdultBannerHtml +
      filteredLibrary
      .map((item) => {
        const w = webtoonById.get(item.webtoon_id);
        if (!w) return '';
        const platforms = getPlatformsForWebtoon(w.id);
        const maxEp = getMaxLatestEpisode(w.id);
        const unread = Math.max(0, maxEp - item.last_read_episode);
        const primaryPlatform =
          PLATFORM_META[item.preferred_platform] ||
          PLATFORM_META[platforms[0].platform];
        const primaryPlatformRow =
          platforms.find((p) => p.platform === primaryPlatform.code) ||
          platforms[0];

        const platformSelectHtml =
          platforms.length > 1
            ? `<select class="step-btn" data-lib-platform="${w.id}" aria-label="주 감상 플랫폼" style="padding: 0 4px;">
                ${platforms
                  .map(
                    (pf) =>
                      `<option value="${pf.platform}" ${
                        pf.platform === primaryPlatform.code ? 'selected' : ''
                      }>${PLATFORM_META[pf.platform].shortName}</option>`
                  )
                  .join('')}
              </select>`
            : `<span>${escapeHtml(primaryPlatform.name)}</span>`;

        return `
          <div class="library-card ${unread > 0 ? 'unread-focus' : ''}">
            <img
              src="${escapeHtml(getCoverSrc(w.thumbnail_url))}"
              alt="${escapeHtml(w.title)}"
              class="library-thumb ${getAdultBlurClass(w)}"
              style="${escapeHtml(getCoverStyle(w))}"
              referrerpolicy="no-referrer"
              onerror="this.onerror=null;this.src='./icon.svg';"
              data-open-modal="${w.id}"
            />
            <div class="library-card-body">
              <div class="library-title-row">
                <strong class="library-work-title" data-open-modal="${w.id}">${escapeHtml(w.title)}</strong>
                <div style="display: inline-flex; align-items: center; gap: 6px;">
                  ${
                    unread > 0
                      ? `<span class="unread-status-text">미열람 ${unread}화</span>`
                      : `<span class="done-status-text">완료</span>`
                  }
                  <button
                    type="button"
                    class="step-btn"
                    data-toggle-library="${w.id}"
                    aria-label="서재에서 제거"
                    style="height: 22px; padding: 0 6px; color: var(--text-muted);"
                  >
                    해제
                  </button>
                </div>
              </div>
              <div style="font-size: 12px; color: var(--text-sub); white-space: nowrap; display: flex; align-items: center; gap: 6px;">
                ${platformSelectHtml}
                <span>· ${escapeHtml(primaryPlatformRow.last_updated_at)}</span>
              </div>

              <div class="library-controls-row">
                <div class="ep-stepper">
                  <span><strong>${item.last_read_episode}</strong> / ${maxEp}화</span>
                  <button type="button" class="step-btn" data-ep-change="${w.id}" data-delta="-1">-1</button>
                  <button type="button" class="step-btn" data-ep-change="${w.id}" data-delta="1">+1</button>
                  <button type="button" class="step-btn" data-ep-catchup="${w.id}">최신화</button>
                </div>

                <a
                  href="${escapeHtml(primaryPlatformRow.outlink_url)}"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="outlink-anchor"
                  data-track-webtoon="${w.id}"
                  data-track-platform="${escapeHtml(primaryPlatformRow.platform)}"
                >
                  <span>보기</span>
                  <i class="ph ph-arrow-up-right"></i>
                </a>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // ============================================================================
  // 3. Curation Tab: (A) Official Ranking, (B) Taste Match, (C) Review Feed
  // ============================================================================
  function buildUserTasteRecommendations() {
    const tagWeights = new Map();
    const subscribedIds = new Set(db.user_library.map((u) => u.webtoon_id));

    for (const u of db.user_library) {
      const tags = getTagsForWebtoon(u.webtoon_id);
      for (const t of tags) {
        tagWeights.set(t.id, (tagWeights.get(t.id) || 0) + 3);
      }
    }

    for (const r of db.reviews) {
      if (r.is_custom && r.rating >= 4.0) {
        const tags = getTagsForWebtoon(r.webtoon_id);
        for (const t of tags) {
          tagWeights.set(t.id, (tagWeights.get(t.id) || 0) + 2);
        }
      }
    }

    if (tagWeights.size === 0) {
      tagWeights.set(1, 3);
      tagWeights.set(2, 2);
      tagWeights.set(5, 2);
    }

    const topTagIds = [...tagWeights.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id]) => id);
    const topTagObjects = topTagIds.map((id) => tagById.get(id)).filter(Boolean);
    const maxPossibleWeight = topTagIds.reduce(
      (sum, id) => sum + (tagWeights.get(id) || 1),
      0
    );

    const recommendations = db.webtoons
      .filter((w) => {
        if (subscribedIds.has(w.id)) return false;
        if (!state.ageVerified && isAdultWebtoon(w)) return false;
        return true;
      })
      .map((w) => {
        const wTags = getTagsForWebtoon(w.id);
        let matchScore = 0;
        let matchedCount = 0;
        for (const t of wTags) {
          if (tagWeights.has(t.id)) {
            matchScore += tagWeights.get(t.id);
            matchedCount++;
          }
        }
        const matchPct = Math.min(
          99,
          Math.max(
            72,
            Math.round((matchScore / Math.max(1, maxPossibleWeight)) * 75 + 24)
          )
        );
        const totalScore = matchScore * 120 + (w.popularity_score || 500);
        return { webtoon: w, matchedCount, matchPct, totalScore };
      })
      .filter((entry) => entry.matchedCount > 0)
      .sort((a, b) => b.totalScore - a.totalScore)
      .slice(0, 15);

    return { topTagObjects, recommendations };
  }

  function renderCurationTab() {
    const filterBar = document.getElementById('curationFilterBar');
    const contentEl = document.getElementById('curationContentContainer');
    if (!filterBar || !contentEl) return;

    if (state.curationMode === 'RANKING') {
      filterBar.classList.remove('hidden');
      filterBar.innerHTML = RANKING_FILTERS.map(
        (f) =>
          `<button type="button" class="tag-chip ${
            state.rankingFilter === f.key ? 'active' : ''
          }" data-rank-filter="${f.key}">${f.label}</button>`
      ).join('');

      const rankedList = db.webtoons
        .filter((w) => {
          const isAdult = isAdultWebtoon(w);
          if (!state.ageVerified && isAdult) return false;
          const pfs = getPlatformsForWebtoon(w.id);
          const tags = getTagsForWebtoon(w.id);
          if (state.rankingFilter === 'ADULT_TOP') return isAdult;
          if (state.rankingFilter === 'MULTI') return pfs.length >= 2;
          if (state.rankingFilter.startsWith('PF_')) {
            const pfCode = state.rankingFilter.replace('PF_', '');
            return pfs.some((p) => p.platform === pfCode);
          }
          if (state.rankingFilter.startsWith('TAG_')) {
            const tagId = Number(state.rankingFilter.replace('TAG_', ''));
            return tags.some((t) => t.id === tagId);
          }
          return true;
        })
        .sort((a, b) => {
          if (state.rankingFilter.startsWith('PF_')) {
            if ((a.platform_rank || 999) !== (b.platform_rank || 999)) {
              return (a.platform_rank || 999) - (b.platform_rank || 999);
            }
          }
          return (b.popularity_score || 0) - (a.popularity_score || 0);
        })
        .slice(0, 20);

      contentEl.innerHTML = rankedList
        .map((w, idx) => {
          const rankNum = String(idx + 1).padStart(2, '0');
          const pfs = getPlatformsForWebtoon(w.id);
          const tags = getTagsForWebtoon(w.id).slice(0, 2);
          const libEntry = getLibraryEntry(w.id);
          const maxEp = getMaxLatestEpisode(w.id);
          const pfNames = pfs.map((p) => PLATFORM_META[p.platform].shortName).join('·');
          const rankBadgeText = w.rank_badge || pfNames;
          const isAdult = isAdultWebtoon(w);

          return `
            <div class="rank-card">
              <span class="rank-num ${idx < 3 ? 'top-rank' : ''}">${rankNum}</span>
              <img
                src="${escapeHtml(getCoverSrc(w.thumbnail_url))}"
                alt="${escapeHtml(w.title)}"
                class="library-thumb ${getAdultBlurClass(w)}"
                style="${escapeHtml(getCoverStyle(w))}"
                referrerpolicy="no-referrer"
                loading="lazy"
                onerror="this.onerror=null;this.src='./icon.svg';"
                data-open-modal="${w.id}"
              />
              <div style="min-width: 0;">
                <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; white-space: nowrap;">
                  ${isAdult ? '<span class="age-19-chip">19+</span>' : ''}
                  <strong class="library-work-title" data-open-modal="${w.id}">${escapeHtml(w.title)}</strong>
                  <span style="font-family: var(--font-mono); font-size: 11.5px; font-weight: 700; color: var(--accent);">★ ${w.avg_rating.toFixed(2)}</span>
                </div>
                <p style="font-size: 11.5px; color: var(--text-sub); margin-bottom: 5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                  <strong style="color: var(--text-main);">${escapeHtml(rankBadgeText)}</strong> · ${maxEp}화 · ${escapeHtml(w.author_story)}
                </p>
                <div style="display: flex; gap: 4px; overflow: hidden;">
                  ${tags.map((t) => `<span class="poster-tag">#${escapeHtml(t.name)}</span>`).join('')}
                </div>
              </div>
              <button
                type="button"
                class="step-btn"
                data-toggle-library="${w.id}"
                style="height: 28px; padding: 0 9px; ${
                  libEntry
                    ? 'border-color: var(--text-main); color: var(--text-main);'
                    : 'color: var(--text-sub);'
                }"
              >
                ${libEntry ? '등록됨' : '+ 서재'}
              </button>
            </div>
          `;
        })
        .join('');
    } else if (state.curationMode === 'FOR_YOU') {
      filterBar.classList.add('hidden');
      const { topTagObjects, recommendations } = buildUserTasteRecommendations();
      const topTagsHtml = topTagObjects
        .map((t) => `<span class="poster-tag matched">#${escapeHtml(t.name)}</span>`)
        .join('');

      const listHtml = recommendations
        .map(({ webtoon: w, matchPct }) => {
          const pfs = getPlatformsForWebtoon(w.id);
          const tags = getTagsForWebtoon(w.id).slice(0, 3);
          const maxEp = getMaxLatestEpisode(w.id);
          const pfNames = pfs.map((p) => PLATFORM_META[p.platform].shortName).join('·');

          return `
            <div class="library-card">
              <img
                src="${escapeHtml(getCoverSrc(w.thumbnail_url))}"
                alt="${escapeHtml(w.title)}"
                class="library-thumb ${getAdultBlurClass(w)}"
                style="${escapeHtml(getCoverStyle(w))}"
                referrerpolicy="no-referrer"
                loading="lazy"
                onerror="this.onerror=null;this.src='./icon.svg';"
                data-open-modal="${w.id}"
              />
              <div class="library-card-body">
                <div class="library-title-row">
                  <strong class="library-work-title" data-open-modal="${w.id}">${escapeHtml(w.title)}</strong>
                  <span class="unread-status-text">취향 ${matchPct}% 일치</span>
                </div>
                <p style="font-size: 11.5px; color: var(--text-sub); margin-bottom: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                  ${escapeHtml(w.rank_badge || pfNames)} · ${maxEp}화 · ★ ${w.avg_rating.toFixed(2)}
                </p>
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px;">
                  <div style="display: flex; gap: 4px; overflow: hidden;">
                    ${tags.map((t) => `<span class="poster-tag">#${escapeHtml(t.name)}</span>`).join('')}
                  </div>
                  <button
                    type="button"
                    class="step-btn"
                    data-toggle-library="${w.id}"
                    style="height: 26px; padding: 0 9px; flex-shrink: 0;"
                  >
                    + 서재
                  </button>
                </div>
              </div>
            </div>
          `;
        })
        .join('');

      contentEl.innerHTML = `
        ${typeof tasteCurationRenderer === 'function' ? tasteCurationRenderer() : ''}
        <div class="taste-summary-box">
          <div style="font-size: 12px; color: var(--text-sub); margin-bottom: 6px;">
            내 서재(${db.user_library.length}편) 및 별점 기반 선호 태그 분석 결과
          </div>
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            ${topTagsHtml}
          </div>
        </div>
        ${listHtml}
      `;
    } else {
      filterBar.classList.remove('hidden');
      filterBar.innerHTML = REVIEW_FEED_FILTERS.map(
        (f) =>
          `<button type="button" class="tag-chip ${
            state.reviewFeedFilter === f.key ? 'active' : ''
          }" data-review-filter="${f.key}">${f.label}</button>`
      ).join('');

      const feedReviews = db.reviews
        .filter((r) => {
          if (state.reviewFeedFilter === 'CLEAN') return !r.is_spoiler;
          return true;
        })
        .sort((a, b) => {
          if (state.reviewFeedFilter === 'LIKES') {
            return (b.like_count || 0) - (a.like_count || 0);
          }
          return b.id - a.id;
        });

      if (feedReviews.length === 0) {
        contentEl.innerHTML = `
          <div style="padding: 48px 20px; text-align: center; border: 1px solid var(--border-line); border-radius: var(--radius-frame); background: var(--bg-surface);">
            <p style="font-size: 14px; color: var(--text-sub);">등록된 한줄평이 없습니다.</p>
          </div>
        `;
        return;
      }

      contentEl.innerHTML = feedReviews
        .map((r) => {
          const w = webtoonById.get(r.webtoon_id);
          if (!w) return '';
          if (!state.ageVerified && isAdultWebtoon(w)) return '';
          const pfs = getPlatformsForWebtoon(w.id)
            .map((p) => PLATFORM_META[p.platform].shortName)
            .join('·');
          const isLiked = likedReviewIds.has(r.id);

          return `
            <div class="feed-review-card">
              <div class="feed-work-banner" data-open-modal="${w.id}">
                <img
                  src="${escapeHtml(getCoverSrc(w.thumbnail_url))}"
                  alt="${escapeHtml(w.title)}"
                  class="feed-work-thumb ${getAdultBlurClass(w)}"
                  style="${escapeHtml(getCoverStyle(w))}"
                  referrerpolicy="no-referrer"
                  loading="lazy"
                  onerror="this.onerror=null;this.src='./icon.svg';"
                />
                <div style="min-width: 0; flex: 1;">
                  <div style="font-size: 13.5px; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                    ${escapeHtml(w.title)}
                  </div>
                  <div style="font-size: 11.5px; color: var(--text-sub); white-space: nowrap;">
                    ${escapeHtml(pfs)} · ${escapeHtml(w.author_story)}
                  </div>
                </div>
                <i class="ph ph-caret-right" style="color: var(--text-muted); font-size: 14px;"></i>
              </div>

              <div>
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 12px; white-space: nowrap;">
                  <div>
                    <strong>${escapeHtml(r.user_nickname)}</strong>
                    <span style="color: var(--accent); font-family: var(--font-mono); font-weight: 700; margin-left: 6px;">★ ${r.rating.toFixed(1)}</span>
                  </div>
                  <div style="display: inline-flex; align-items: center; gap: 6px;">
                    <span style="color: var(--text-muted);">${escapeHtml(r.created_at)}</span>
                    <button
                      type="button"
                      class="like-chip-btn ${isLiked ? 'liked' : ''}"
                      data-like-review="${r.id}"
                    >
                      <span>공감</span>
                      <span>${r.like_count || 0}</span>
                    </button>
                    ${
                      canDeleteReview(r)
                        ? `<button type="button" class="step-btn" data-delete-review="${r.id}" style="height: 24px; padding: 0 6px; font-size: 10.5px; color: var(--text-muted);">삭제</button>`
                        : r.is_custom && !r.is_blinded
                          ? `<button type="button" class="step-btn" data-report-review="${r.id}" style="height: 24px; padding: 0 6px; font-size: 10.5px; color: var(--text-muted);">신고</button>`
                          : ''
                    }
                  </div>
                </div>
                ${
                  r.is_spoiler && !r.is_blinded
                    ? `<span class="spoiler-notice" data-reveal-spoiler="${r.id}">스포일러 보기</span>`
                    : ''
                }
                <p id="spoiler-text-${r.id}" class="${r.is_spoiler && !r.is_blinded ? 'spoiler-blur' : ''} ${r.is_blinded ? 'blinded-review-text' : ''}" data-reveal-spoiler="${r.id}" style="font-size: 13.5px; line-height: 1.5;">
                  ${escapeHtml(r.comment)}
                </p>
              </div>
            </div>
          `;
        })
        .join('');
    }
  }

  // ============================================================================
  // 4. Detail Modal + Tag Voting + Share Deep Link + Affiliate Outlinks
  // ============================================================================
  async function hydrateWebtoonDetailIfNeeded(w) {
    if (!w || w.detailLoaded || w._hydrating || IS_STATIC_GITHUB_PAGES) return;
    w._hydrating = true;

    try {
      if (w.naverTitleId) {
        const res = await fetch(
          `${API_ORIGIN}/api/detail?platform=NAVER&titleId=${encodeURIComponent(w.naverTitleId)}`
        );
        if (res.ok) {
          const data = await res.json();
          if (data.summary) w.summary = data.summary;
          if (data.age_rating) w.age_rating = data.age_rating;
          if (data.author_story) w.author_story = data.author_story;
          if (data.author_art) w.author_art = data.author_art;
          if (Array.isArray(data.official_tags) && data.official_tags.length > 0) {
            w.official_tags = data.official_tags.slice(0, 6);
          }
          const pfs = getPlatformsForWebtoon(w.id);
          const naverPf = pfs.find((p) => p.platform === 'NAVER');
          if (naverPf && data.latest_episode) {
            naverPf.latest_episode = data.latest_episode;
            naverPf.free_episode_count =
              data.free_episode_count || Math.max(1, data.latest_episode - 5);
          }
          w.detailLoaded = true;
          hydratedCache[w.id] = {
            summary: w.summary,
            age_rating: w.age_rating,
            author_story: w.author_story,
            author_art: w.author_art,
            official_tags: w.official_tags,
            latest_episode: data.latest_episode,
            free_episode_count: data.free_episode_count
          };
          safeWriteStorage(STORAGE_KEYS.HYDRATED, hydratedCache);
        }
      } else if (w.detailPageUrl || w.kakaoUrl) {
        const liveUrl = w.detailPageUrl || w.kakaoUrl;
        const pfParam = liveUrl.includes('lezhin.com')
          ? 'LEZHIN'
          : liveUrl.includes('bomtoon.com')
            ? 'BOMTOON'
            : liveUrl.includes('mrblue.com')
              ? 'MR_BLUE'
              : liveUrl.includes('toomics.com')
                ? 'TOOMICS'
                : liveUrl.includes('toptoon.com')
                  ? 'TOPTOON'
                  : liveUrl.includes('page.kakao.com')
                    ? 'KAKAO_PAGE'
                    : 'KAKAO_WEBTOON';
        const res = await fetch(
          `${API_ORIGIN}/api/detail?platform=${pfParam}&url=${encodeURIComponent(liveUrl)}`
        );
        if (res.ok) {
          const data = await res.json();
          if (data.summary && data.summary.length > 15) {
            w.summary = data.summary;
          }
          w.detailLoaded = true;
          hydratedCache[w.id] = {
            summary: w.summary
          };
          safeWriteStorage(STORAGE_KEYS.HYDRATED, hydratedCache);
        }
      }
    } catch {
      // ignore offline or fetch errors
    } finally {
      w._hydrating = false;
      if (w.detailLoaded) {
        if (state.currentModalWebtoonId === w.id) {
          openDetailModal(w.id);
        }
        renderWebtoonGrid();
        renderLibraryTab();
        renderCurationTab();
      }
    }
  }

  function openDetailModal(webtoonId) {
    const w = webtoonById.get(webtoonId);
    if (!w) return;
    if (isAdultWebtoon(w) && !state.ageVerified) {
      requireAdultAgeVerification(() => openDetailModal(webtoonId));
      return;
    }
    const isNewOpen = state.currentModalWebtoonId !== webtoonId;
    state.currentModalWebtoonId = webtoonId;

    if (isNewOpen) {
      window.TOONINDEX_ANALYTICS?.track('webtoon_detail_open', {
        webtoon_id: w.id,
        title: w.title
      });
    }

    try {
      const nextUrl = `${window.location.pathname}?webtoon=${w.id}`;
      window.history.replaceState(null, '', nextUrl);
    } catch {
      // ignore on file:// if restricted
    }

    if (!w.detailLoaded) {
      hydrateWebtoonDetailIfNeeded(w);
    }

    const platforms = getPlatformsForWebtoon(w.id);
    const tags = getTagsForWebtoon(w.id);
    const activeTagIdSet = new Set(tags.map((t) => t.id));
    const reviews = getReviewsForWebtoon(w.id);
    const libEntry = getLibraryEntry(w.id);
    const savedNickname = safeReadStorage(STORAGE_KEYS.NICKNAME, '');

    const similarWebtoons = (w.similarIds || [])
      .map((id) => webtoonById.get(id))
      .filter(Boolean);

    const encodedTitle = encodeURIComponent(w.title);
    const isAdult = isAdultWebtoon(w);
    const rawOfficialTags = (w.official_tags || []).filter(
      (ot) => !tags.some((t) => t.name === ot)
    );
    const displaySummary =
      IS_STATIC_GITHUB_PAGES && String(w.summary || '').includes('상세 창을 열면')
        ? String(w.summary).replace(/\s*상세 창을 열면[^.]*\.?/g, '').trim()
        : w.summary;

    const modalBody = document.getElementById('modalBodyContent');
    modalBody.innerHTML = `
      <div class="dialog-hero">
        <img src="${escapeHtml(getCoverSrc(w.thumbnail_url))}" alt="${escapeHtml(w.title)}" class="dialog-cover ${getAdultBlurClass(w)}" style="${escapeHtml(getCoverStyle(w))}" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='./icon.svg';" />
        <div style="min-width: 0; padding-right: 28px;">
          <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-bottom: 6px;">
            ${isAdult ? '<span class="age-19-chip">19세 이용가</span>' : ''}
            ${tags.map((t) => `<span class="poster-tag">#${escapeHtml(t.name)}</span>`).join('')}
            <button
              type="button"
              class="poster-tag"
              id="toggleTagVoteDrawerBtn"
              style="border-style: dashed; color: var(--text-main);"
            >
              + 태그 투표
            </button>
          </div>
          ${
            rawOfficialTags.length > 0
              ? `<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 8px; font-size: 11px; color: var(--text-muted);">
                  <span>플랫폼 원본 태그:</span>
                  ${rawOfficialTags.map((ot) => `<span>#${escapeHtml(ot)}</span>`).join(' · ')}
                </div>`
              : ''
          }
          <h2 id="modalTitle" style="font-size: 20px; font-weight: 800; letter-spacing: -0.03em; margin-bottom: 4px;">${escapeHtml(w.title)}</h2>
          <p style="font-size: 12.5px; color: var(--text-sub); margin-bottom: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
            ${escapeHtml(w.author_story)} · ${escapeHtml(w.rank_badge || w.age_rating)} · <strong style="color: var(--accent);">★ ${w.avg_rating.toFixed(2)}</strong> (${w.review_count})
          </p>
          <p style="font-size: 13px; color: var(--text-main); line-height: 1.55; margin-bottom: 14px;">
            ${escapeHtml(displaySummary)}
          </p>
          <div style="display: flex; gap: 8px;">
            <button
              type="button"
              class="btn-bookmark-full ${libEntry ? 'saved' : ''}"
              data-toggle-library="${w.id}"
              style="width: auto; padding: 0 14px;"
            >
              ${libEntry ? '서재 등록됨' : '+ 내 서재'}
            </button>
            <button
              type="button"
              class="btn-bookmark-full"
              data-share-webtoon="${w.id}"
              style="width: auto; padding: 0 12px; gap: 5px;"
            >
              <i class="ph ph-share-network"></i>
              <span>공유</span>
            </button>
          </div>
        </div>
      </div>

      <div id="tagVoteDrawer" class="tag-vote-drawer ${state.tagDrawerOpen ? '' : 'hidden'}">
        <div style="width: 100%; font-size: 11.5px; color: var(--text-sub); margin-bottom: 2px;">
          이 작품에 어울리는 태그를 눌러 직접 추가·제거할 수 있습니다.
        </div>
        ${db.tags
          .map(
            (t) => `
          <button
            type="button"
            class="poster-tag ${activeTagIdSet.has(t.id) ? 'matched' : ''}"
            data-vote-tag-id="${t.id}"
            data-vote-webtoon-id="${w.id}"
          >
            #${escapeHtml(t.name)}
          </button>
        `
          )
          .join('')}
      </div>

      <div class="dialog-section">
        <h3 class="dialog-sec-title">공식 웹툰 연재처</h3>
        <div class="platform-grid">
          ${platforms
            .map((p) => {
              const meta = PLATFORM_META[p.platform];
              const days = p.serial_days.map((d) => DAY_META[d]).join('·');
              return `
                <div class="platform-card">
                  <div>
                    <div style="font-size: 13.5px; font-weight: 800;">${escapeHtml(meta.name)}</div>
                    <div style="font-size: 12px; color: var(--text-sub);">
                      ${escapeHtml(p.status)} (${escapeHtml(days)}) · ${p.latest_episode}화 (무료 ${p.free_episode_count}화)
                    </div>
                  </div>
                  <a
                    href="${escapeHtml(p.outlink_url)}"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="outlink-anchor"
                    data-track-webtoon="${w.id}"
                    data-track-platform="${escapeHtml(p.platform)}"
                  >
                    <span>이동</span>
                    <i class="ph ph-arrow-up-right"></i>
                  </a>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>

      <div class="dialog-section">
        <h3 class="dialog-sec-title">원작 웹소설 · 단행본 소장</h3>
        <div class="affiliate-grid">
          <a
            href="https://ridibooks.com/search?q=${encodedTitle}&adult_exclude=y${
              state.affiliatePartners.ridi
                ? `&utm_source=toonindex&partner=${encodeURIComponent(state.affiliatePartners.ridi)}`
                : ''
            }"
            target="_blank"
            rel="noopener noreferrer"
            class="affiliate-link-card"
            data-track-webtoon="${w.id}"
            data-track-platform="RIDIBOOKS_NOVEL"
          >
            <span style="font-size: 12px; font-weight: 800;">리디북스</span>
            <span style="font-size: 11px; color: var(--text-sub);">원작·e북 검색 &gt;</span>
          </a>
          <a
            href="https://series.naver.com/search/search.series?q=${encodedTitle}"
            target="_blank"
            rel="noopener noreferrer"
            class="affiliate-link-card"
            data-track-webtoon="${w.id}"
            data-track-platform="NAVER_SERIES"
          >
            <span style="font-size: 12px; font-weight: 800;">네이버 시리즈</span>
            <span style="font-size: 11px; color: var(--text-sub);">원작 소설 검색 &gt;</span>
          </a>
          <a
            href="https://search.kyobobook.co.kr/search?keyword=${encodedTitle}${
              state.affiliatePartners.kyobo
                ? `&kc=${encodeURIComponent(state.affiliatePartners.kyobo)}`
                : ''
            }"
            target="_blank"
            rel="noopener noreferrer"
            class="affiliate-link-card"
            data-track-webtoon="${w.id}"
            data-track-platform="KYOBO"
          >
            <span style="font-size: 12px; font-weight: 800;">교보문고</span>
            <span style="font-size: 11px; color: var(--text-sub);">단행본·굿즈 &gt;</span>
          </a>
        </div>
      </div>

      <div class="dialog-section">
        <h3 class="dialog-sec-title">비슷한 작품</h3>
        <div class="similar-row">
          ${similarWebtoons
            .map((sim) => {
              const simPlatforms = getPlatformsForWebtoon(sim.id)
                .map((sp) => PLATFORM_META[sp.platform].shortName)
                .join('·');
              return `
                <div class="similar-card" data-open-modal="${sim.id}">
                  <div style="font-size: 11.5px; color: var(--text-sub); margin-bottom: 4px; white-space: nowrap;">
                    ${escapeHtml(simPlatforms)} · ★ ${sim.avg_rating.toFixed(2)}
                  </div>
                  <div style="font-size: 13.5px; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(sim.title)}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>

      <div class="dialog-section">
        <h3 class="dialog-sec-title">한줄평 (${reviews.length})</h3>

        <form id="newReviewForm" class="review-form">
          <div class="form-inline-row">
            <input
              type="text"
              id="reviewNickname"
              class="form-input"
              placeholder="닉네임"
              value="${escapeHtml(savedNickname)}"
              aria-label="닉네임"
            />
            <select id="reviewRating" class="form-input" aria-label="별점">
              <option value="5.0">★ 5.0</option>
              <option value="4.5">★ 4.5</option>
              <option value="4.0">★ 4.0</option>
              <option value="3.5">★ 3.5</option>
              <option value="3.0">★ 3.0</option>
            </select>
          </div>
          <div class="form-comment-row">
            <input
              type="text"
              id="reviewCommentInput"
              class="form-input"
              placeholder="한줄평 입력"
              aria-label="한줄평"
              required
            />
            <button type="submit" id="reviewSubmitBtn" class="btn-primary" style="height: 34px; padding: 0 14px;">등록</button>
          </div>
          <label class="multi-chip-toggle" style="height: auto; padding: 0; border: none; background: transparent;">
            <input type="checkbox" id="reviewSpoilerCheck" />
            <span>스포일러 포함</span>
          </label>
        </form>

        <div class="review-cards-grid">
          ${reviews
            .map((r) => {
              const isLiked = likedReviewIds.has(r.id);
              return `
            <div class="review-box">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; font-size: 12px; white-space: nowrap;">
                <div>
                  <strong>${escapeHtml(r.user_nickname)}</strong>
                  <span style="color: var(--accent); font-family: var(--font-mono); font-weight: 700; margin-left: 6px;">★ ${r.rating.toFixed(1)}</span>
                </div>
                <div style="display: inline-flex; align-items: center; gap: 6px;">
                  <span style="color: var(--text-muted);">${escapeHtml(r.created_at)}</span>
                  <button
                    type="button"
                    class="like-chip-btn ${isLiked ? 'liked' : ''}"
                    data-like-review="${r.id}"
                  >
                    <span>공감</span>
                    <span>${r.like_count || 0}</span>
                  </button>
                  ${
                    canDeleteReview(r)
                      ? `<button type="button" class="step-btn" data-delete-review="${r.id}" style="height: 22px; padding: 0 5px; font-size: 10.5px; color: var(--text-muted);">삭제</button>`
                      : r.is_custom && !r.is_blinded
                        ? `<button type="button" class="step-btn" data-report-review="${r.id}" style="height: 22px; padding: 0 5px; font-size: 10.5px; color: var(--text-muted);">신고</button>`
                        : ''
                  }
                </div>
              </div>
              ${
                r.is_spoiler && !r.is_blinded
                  ? `<span class="spoiler-notice" data-reveal-spoiler="${r.id}">스포일러 보기</span>`
                  : ''
              }
              <p id="spoiler-text-${r.id}" class="${r.is_spoiler && !r.is_blinded ? 'spoiler-blur' : ''} ${r.is_blinded ? 'blinded-review-text' : ''}" data-reveal-spoiler="${r.id}" style="font-size: 13px;">
                ${escapeHtml(r.comment)}
              </p>
            </div>
          `;
            })
            .join('')}
        </div>
      </div>
    `;

    const backdrop = document.getElementById('detailModalBackdrop');
    backdrop.classList.remove('hidden');
    backdrop.setAttribute('aria-hidden', 'false');

    const toggleDrawerBtn = document.getElementById('toggleTagVoteDrawerBtn');
    if (toggleDrawerBtn) {
      toggleDrawerBtn.addEventListener('click', () => {
        state.tagDrawerOpen = !state.tagDrawerOpen;
        const drawer = document.getElementById('tagVoteDrawer');
        if (drawer) drawer.classList.toggle('hidden', !state.tagDrawerOpen);
      });
    }

    const form = document.getElementById('newReviewForm');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nickname =
        document.getElementById('reviewNickname').value.trim() || '익명';
      const rating = parseFloat(document.getElementById('reviewRating').value);
      const isSpoiler = document.getElementById('reviewSpoilerCheck').checked;
      const comment = document.getElementById('reviewCommentInput').value.trim();
      if (!comment) return;

      safeWriteStorage(STORAGE_KEYS.NICKNAME, nickname);

      const submitBtn = document.getElementById('reviewSubmitBtn');
      if (submitBtn) submitBtn.disabled = true;

      const draftPayload = {
        user_nickname: nickname,
        webtoon_id: w.id,
        rating,
        comment,
        is_spoiler: isSpoiler
      };

      const saveOfflineReview = () => {
        const offlineReview = {
          id: Date.now(),
          ...draftPayload,
          is_custom: true,
          local_only: true,
          like_count: 1,
          created_at: getTodayDateString()
        };
        db.reviews.unshift(offlineReview);
        recalculateWebtoonRating(w.id);
        saveReviewsToStorage();
      };

      if (IS_STATIC_GITHUB_PAGES) {
        saveOfflineReview();
      } else {
        try {
          const res = await fetch(`${API_ORIGIN}/api/reviews`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(draftPayload)
          });

          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            if (!data.error && (res.status === 404 || res.status === 405 || res.status === 501)) {
              saveOfflineReview();
            } else {
              showToast(data.error || '한줄평을 등록할 수 없습니다.');
              if (submitBtn) submitBtn.disabled = false;
              return;
            }
          } else {
            const savedReview = data.review || {
              id: Date.now(),
              ...draftPayload,
              is_custom: true,
              like_count: 1,
              created_at: getTodayDateString()
            };

            if (data.author_token) {
              reviewTokens[savedReview.id] = data.author_token;
              saveReviewTokensToStorage();
            }

            db.reviews.unshift(savedReview);
            recalculateWebtoonRating(w.id);
            saveReviewsToStorage();
          }
        } catch {
          // 오프라인 또는 file:// 단독 실행 시 로컬 전용 저장 폴백
          saveOfflineReview();
        }
      }

      showToast('한줄평이 저장되었습니다.');
      openDetailModal(w.id);
      renderWebtoonGrid();
      renderCurationTab();
    });
  }

  function closeDetailModal(skipHistory = false) {
    const backdrop = document.getElementById('detailModalBackdrop');
    backdrop.classList.add('hidden');
    backdrop.setAttribute('aria-hidden', 'true');
    state.currentModalWebtoonId = null;
    state.tagDrawerOpen = false;
    if (!skipHistory) {
      try {
        window.history.replaceState(null, '', window.location.pathname);
      } catch {
        // ignore
      }
    }
  }

  function toggleTagVote(webtoonId, tagId) {
    const idx = db.webtoon_tags.findIndex(
      (wt) => wt.webtoon_id === webtoonId && wt.tag_id === tagId
    );
    const tagObj = tagById.get(tagId);
    if (!tagObj) return;

    if (idx >= 0) {
      db.webtoon_tags.splice(idx, 1);
      const cIdx = customTagPairs.findIndex(
        (p) => p.webtoon_id === webtoonId && p.tag_id === tagId
      );
      if (cIdx >= 0) customTagPairs.splice(cIdx, 1);
      showToast(`#${tagObj.name} 태그가 해제되었습니다.`);
    } else {
      db.webtoon_tags.push({ webtoon_id: webtoonId, tag_id: tagId, is_custom: true });
      customTagPairs.push({ webtoon_id: webtoonId, tag_id: tagId });
      showToast(`#${tagObj.name} 태그가 추가되었습니다.`);
    }

    saveCustomTagsToStorage();
    rebuildIndexes();

    if (!IS_STATIC_GITHUB_PAGES) {
      fetch(`${API_ORIGIN}/api/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webtoon_id: webtoonId, tag_id: tagId })
      }).catch(() => {});
    }

    openDetailModal(webtoonId);
    renderWebtoonGrid();
    renderCurationTab();
  }

  async function shareWebtoonDeepLink(webtoonId) {
    const w = webtoonById.get(webtoonId);
    if (!w) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?webtoon=${w.id}`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: `${w.title} - TOONINDEX`,
          text: `${w.title} (${w.author_story}) 연재처 및 평점 보기`,
          url: shareUrl
        });
        return;
      } catch {
        // fallback to clipboard
      }
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast(`'${w.title}' 공유 링크가 복사되었습니다.`);
    } catch {
      showToast(`공유 주소: ?webtoon=${w.id}`);
    }
  }

  function toggleLibraryBookmark(webtoonId) {
    const existingIdx = db.user_library.findIndex(
      (item) => item.webtoon_id === webtoonId
    );
    const w = webtoonById.get(webtoonId);
    const platforms = getPlatformsForWebtoon(webtoonId);
    const maxEp = getMaxLatestEpisode(webtoonId);

    if (existingIdx >= 0) {
      db.user_library.splice(existingIdx, 1);
      showToast(`'${w.title}' 서재 해제`);
    } else {
      if (!w.detailLoaded) {
        hydrateWebtoonDetailIfNeeded(w);
      }
      db.user_library.unshift({
        id: Date.now(),
        webtoon_id: webtoonId,
        preferred_platform: platforms[0].platform,
        watch_status: 'READING',
        last_read_episode: Math.max(1, maxEp - 2),
        updated_at: getTodayDateString()
      });
      window.TOONINDEX_ANALYTICS?.track('library_add', {
        count: 1,
        webtoon_id: w.id
      });
      showToast(`'${w.title}' 서재 저장됨`);
    }

    saveLibraryToStorage();
    renderWebtoonGrid();
    renderLibraryTab();
    renderCurationTab();
    if (state.currentModalWebtoonId === webtoonId) {
      openDetailModal(webtoonId);
    }
  }

  function addMultipleToLibrary(webtoonIds) {
    let added = 0;
    for (const rawId of webtoonIds || []) {
      const wid = Number(rawId);
      if (!webtoonById.has(wid)) continue;
      if (db.user_library.some((item) => Number(item.webtoon_id) === wid)) continue;
      const platforms = getPlatformsForWebtoon(wid);
      if (platforms.length === 0) continue;
      db.user_library.unshift({
        id: Date.now() + added,
        webtoon_id: wid,
        preferred_platform: platforms[0].platform,
        watch_status: 'READING',
        last_read_episode: Math.max(1, getMaxLatestEpisode(wid) - 1),
        updated_at: getTodayDateString()
      });
      added++;
    }
    if (added > 0) {
      window.TOONINDEX_ANALYTICS?.track('library_add', { count: added });
      saveLibraryToStorage();
      renderWebtoonGrid();
      renderLibraryTab();
      renderCurationTab();
    }
  }

  function resetAllFilters() {
    state.searchQuery = '';
    state.selectedPlatform = 'ALL';
    state.multiPlatformOnly = false;
    state.selectedDay = 'ALL';
    state.ageFilter = state.ageVerified ? 'ALL' : 'GENERAL';
    state.tagCategory = 'ALL';
    state.selectedTagIds.clear();
    state.visibleCount = PAGE_SIZE;

    document.getElementById('searchInput').value = '';
    document.getElementById('clearSearchBtn').classList.add('hidden');
    document.getElementById('multiPlatformOnlyToggle').checked = false;

    document.querySelectorAll('#platformFilterGroup .platform-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.platform === 'ALL');
    });
    document.querySelectorAll('#dayFilterGroup .day-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.day === 'ALL');
    });
    syncAgeFilterButtonsUi();
    document.querySelectorAll('#tagCategoryGroup .cat-mini-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tagCat === 'ALL');
    });

    renderTagFilterChips();
    renderWebtoonGrid();
  }

  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    const icon = document.getElementById('themeIcon');
    if (icon) {
      icon.className = state.theme === 'dark' ? 'ph ph-sun' : 'ph ph-moon';
    }
    safeWriteStorage(STORAGE_KEYS.THEME, state.theme);
  }

  function initApp() {
    applyTheme(state.theme);
    renderSpotlightBar();
    renderTagFilterChips();
    renderWebtoonGrid();
    renderLibraryTab();
    renderCurationTab();
    syncCommunityFromServer();
    window.TOONINDEX_ANALYTICS?.track('landing_view', {
      total_webtoons: db.webtoons.length
    });

    // URL 딥링크(?webtoon=ID, ?lib=TKP-...) 처리
    try {
      const params = new URLSearchParams(window.location.search);
      const libParam = params.get('lib');
      if (libParam) {
        const decoded = decodePortableLibrary(libParam);
        if (decoded !== null) {
          applyRestoredLibrary(decoded, libParam);
          try {
            params.delete('lib');
            const nextSearch = params.toString();
            const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
            window.history.replaceState(null, '', nextUrl);
          } catch {
            // ignore
          }
          showToast(`공유 링크에서 서재(${db.user_library.length}편)가 동기화되었습니다.`);
        }
      }
      const qParam = (params.get('q') || params.get('search') || '').trim();
      if (qParam) {
        state.searchQuery = qParam;
        state.visibleCount = PAGE_SIZE;
        const searchEl = document.getElementById('searchInput');
        const clearEl = document.getElementById('clearSearchBtn');
        if (searchEl) searchEl.value = qParam;
        if (clearEl) clearEl.classList.remove('hidden');
        renderWebtoonGrid();
      }
      const deepWebtoonId = Number(params.get('webtoon'));
      if (deepWebtoonId && webtoonById.has(deepWebtoonId)) {
        openDetailModal(deepWebtoonId);
      }
    } catch {
      // ignore
    }

    // 내 서재에 등록된 작품 중 아직 실시간 화수가 동기화되지 않은 항목은 백그라운드 동기화
    for (const item of db.user_library) {
      const w = webtoonById.get(item.webtoon_id);
      if (w && !w.detailLoaded) {
        hydrateWebtoonDetailIfNeeded(w);
      }
    }

    document.getElementById('themeToggleBtn').addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    document.querySelectorAll('.bottom-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const targetTab = tabBtn.dataset.tab;
        state.activeTab = targetTab;
        document.querySelectorAll('.bottom-tab').forEach((b) =>
          b.classList.toggle('active', b === tabBtn)
        );
        document.querySelectorAll('.view-section').forEach((panel) => {
          panel.classList.toggle('active', panel.id === `tab-${targetTab}`);
        });
        window.scrollTo({ top: 0 });
      });
    });

    document.getElementById('brandLogoBtn').addEventListener('click', (e) => {
      e.preventDefault();
      document.querySelector('.bottom-tab[data-tab="explore"]').click();
    });

    const searchInput = document.getElementById('searchInput');
    const clearBtn = document.getElementById('clearSearchBtn');
    let searchTrackTimer = null;
    searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      state.visibleCount = PAGE_SIZE;
      clearBtn.classList.toggle('hidden', state.searchQuery.trim() === '');
      renderWebtoonGrid();
      clearTimeout(searchTrackTimer);
      const queryValue = state.searchQuery.trim();
      if (queryValue) {
        searchTrackTimer = setTimeout(() => {
          window.TOONINDEX_ANALYTICS?.track('search_or_filter', {
            type: 'search',
            value: queryValue
          });
        }, 400);
      }
    });

    clearBtn.addEventListener('click', () => {
      clearTimeout(searchTrackTimer);
      state.searchQuery = '';
      state.visibleCount = PAGE_SIZE;
      searchInput.value = '';
      clearBtn.classList.add('hidden');
      renderWebtoonGrid();
    });

    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      state.visibleCount = PAGE_SIZE;
      renderWebtoonGrid();
    });

    document
      .getElementById('platformFilterGroup')
      .addEventListener('click', (e) => {
        const btn = e.target.closest('.platform-tab');
        if (!btn) return;
        state.selectedPlatform = btn.dataset.platform;
        state.visibleCount = PAGE_SIZE;
        document
          .querySelectorAll('#platformFilterGroup .platform-tab')
          .forEach((b) => b.classList.toggle('active', b === btn));
        window.TOONINDEX_ANALYTICS?.track('search_or_filter', {
          type: 'platform',
          value: state.selectedPlatform
        });
        renderWebtoonGrid();
      });

    document
      .getElementById('multiPlatformOnlyToggle')
      .addEventListener('change', (e) => {
        state.multiPlatformOnly = e.target.checked;
        state.visibleCount = PAGE_SIZE;
        renderWebtoonGrid();
      });

    document.getElementById('dayFilterGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.day-tab');
      if (!btn) return;
      state.selectedDay = btn.dataset.day;
      state.visibleCount = PAGE_SIZE;
      document
        .querySelectorAll('#dayFilterGroup .day-tab')
        .forEach((b) => b.classList.toggle('active', b === btn));
      window.TOONINDEX_ANALYTICS?.track('search_or_filter', {
        type: 'day',
        value: state.selectedDay
      });
      renderWebtoonGrid();
    });

    const ageFilterGroup = document.getElementById('ageFilterGroup');
    if (ageFilterGroup) {
      ageFilterGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('.age-tab');
        if (!btn) return;
        const targetAge = btn.dataset.age;
        const applyAgeFilter = () => {
          state.ageFilter = targetAge;
          state.visibleCount = PAGE_SIZE;
          syncAgeFilterButtonsUi();
          renderWebtoonGrid();
        };
        if (targetAge === 'ADULT' || targetAge === 'ALL') {
          requireAdultAgeVerification(applyAgeFilter);
        } else {
          applyAgeFilter();
        }
      });
    }

    const tagCategoryGroup = document.getElementById('tagCategoryGroup');
    if (tagCategoryGroup) {
      tagCategoryGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('.cat-mini-tab');
        if (!btn) return;
        state.tagCategory = btn.dataset.tagCat;
        tagCategoryGroup
          .querySelectorAll('.cat-mini-tab')
          .forEach((b) => b.classList.toggle('active', b === btn));
        renderTagFilterChips();
      });
    }

    const adultBlurBtn = document.getElementById('adultBlurToggleBtn');
    if (adultBlurBtn) {
      adultBlurBtn.addEventListener('click', () => {
        if (state.strictYouthProtection) {
          state.blurAdultCovers = true;
          renderTagFilterChips();
          showToast(
            '청소년보호 정책에 따라 표지 블러가 유지됩니다. 원본은 공식 연재처에서 성인인증 후 열람해 주세요.'
          );
          return;
        }
        const toggleBlurNow = () => {
          state.blurAdultCovers = !state.blurAdultCovers;
          try {
            window.sessionStorage.setItem(
              STORAGE_KEYS.BLUR_ADULT,
              JSON.stringify(state.blurAdultCovers)
            );
          } catch {
            // ignore
          }
          renderTagFilterChips();
          renderWebtoonGrid();
          renderLibraryTab();
          renderCurationTab();
          if (state.currentModalWebtoonId !== null) {
            openDetailModal(state.currentModalWebtoonId);
          }
          showToast(
            state.blurAdultCovers
              ? '19+ 표지 안심 블러가 켜졌습니다.'
              : '19+ 표지 안심 블러가 현재 세션에서 해제되었습니다.'
          );
        };
        if (state.blurAdultCovers) {
          requireAdultAgeVerification(toggleBlurNow);
        } else {
          toggleBlurNow();
        }
      });
    }

    const adultLockResetBtn = document.getElementById('adultLockResetBtn');
    if (adultLockResetBtn) {
      adultLockResetBtn.addEventListener('click', () => {
        revokeAdultAgeVerification();
      });
    }

    const dobVerifyForm = document.getElementById('dobVerifyForm');
    const portoneVerifyBtn = document.getElementById('portoneVerifyBtn');
    const ageVerifyCancelBtn = document.getElementById('ageVerifyCancelBtn');
    const ageVerifyModal = document.getElementById('ageVerifyModalBackdrop');
    const adultBirthInput = document.getElementById('adultBirthInput');

    if (adultBirthInput) {
      adultBirthInput.addEventListener('input', () => {
        const digitsOnly = adultBirthInput.value.replace(/\D/g, '').slice(0, 8);
        if (adultBirthInput.value !== digitsOnly) {
          adultBirthInput.value = digitsOnly;
        }
        showAgeVerifyError('');
      });
    }

    const closeAgeVerifyModal = () => {
      pendingAgeAction = null;
      showAgeVerifyError('');
      if (ageVerifyModal) {
        ageVerifyModal.classList.add('hidden');
        ageVerifyModal.setAttribute('aria-hidden', 'true');
      }
      try {
        const params = new URLSearchParams(window.location.search);
        const deepId = Number(params.get('webtoon'));
        const deepW = deepId ? webtoonById.get(deepId) : null;
        if (deepW && isAdultWebtoon(deepW) && !state.ageVerified) {
          params.delete('webtoon');
          const nextSearch = params.toString();
          const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
          window.history.replaceState(null, '', nextUrl);
        }
      } catch {
        // ignore URL cleanup error
      }
    };

    const completeAdultVerificationUi = (method) => {
      state.ageVerified = true;
      if (ageVerifyModal) {
        ageVerifyModal.classList.add('hidden');
        ageVerifyModal.setAttribute('aria-hidden', 'true');
      }
      window.TOONINDEX_ANALYTICS?.track('adult_age_verified', { method });
      renderSpotlightBar();
      renderTagFilterChips();
      renderWebtoonGrid();
      renderLibraryTab();
      renderCurationTab();
      if (typeof pendingAgeAction === 'function') {
        const fn = pendingAgeAction;
        pendingAgeAction = null;
        fn();
      }
      showToast('성인 연령 확인이 완료되었습니다. (표지 안심 블러 기본 ON)');
    };

    if (dobVerifyForm && ageVerifyModal) {
      dobVerifyForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const rawDob = (document.getElementById('adultBirthInput')?.value || '').trim();
        const agreed = Boolean(document.getElementById('adultLegalAgreeCheck')?.checked);
        const remember24h = Boolean(
          document.getElementById('adultRemember24hCheck')?.checked
        );

        const validation = adultAuth
          ? adultAuth.validateBirthDate(rawDob)
          : { ok: false, reason: '연령 검증 모듈을 불러오지 못했습니다.' };
        if (!validation.ok) {
          showAgeVerifyError(validation.reason);
          return;
        }
        if (!agreed) {
          showAgeVerifyError('청소년보호법 성인 확인 필수 동의 항목에 체크해 주세요.');
          return;
        }

        adultAuth.markVerified({ method: 'dob_gate', remember24h });
        completeAdultVerificationUi('dob_gate');
      });
    }

    if (portoneVerifyBtn && ageVerifyModal) {
      portoneVerifyBtn.addEventListener('click', async () => {
        if (!adultAuth || !adultAuth.isPortOneReady()) {
          showAgeVerifyError('실명 본인확인 채널이 아직 연결되지 않았습니다.');
          return;
        }
        const remember24h = Boolean(
          document.getElementById('adultRemember24hCheck')?.checked
        );
        portoneVerifyBtn.disabled = true;
        const originalText = portoneVerifyBtn.textContent;
        portoneVerifyBtn.textContent = '본인확인 창 여는 중...';
        showAgeVerifyError('');

        const outcome = await adultAuth.verifyWithPortOne({
          remember24h,
          apiOrigin: API_ORIGIN
        });
        portoneVerifyBtn.disabled = false;
        portoneVerifyBtn.textContent = originalText;

        if (!outcome.ok) {
          showAgeVerifyError(outcome.error || '본인확인에 실패했습니다.');
          return;
        }
        completeAdultVerificationUi('portone_identity');
      });
    }

    if (ageVerifyCancelBtn && ageVerifyModal) {
      ageVerifyCancelBtn.addEventListener('click', closeAgeVerifyModal);
    }
    if (ageVerifyModal) {
      ageVerifyModal.addEventListener('click', (e) => {
        if (e.target.id === 'ageVerifyModalBackdrop') closeAgeVerifyModal();
      });
    }

    function saveLocalLibraryBackup(existingCode) {
      const store = safeReadStorage(STORAGE_KEYS.LOCAL_BACKUPS, {});
      let code = String(existingCode || '').trim().toUpperCase();
      if (!/^TK-[A-Z0-9]{6,10}$/.test(code)) {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let rand = '';
        for (let i = 0; i < 8; i++) {
          rand += chars[Math.floor(Math.random() * chars.length)];
        }
        code = `TK-${rand}`;
      }
      store[code] = db.user_library;
      safeWriteStorage(STORAGE_KEYS.LOCAL_BACKUPS, store);
      return code;
    }

    function applyRestoredLibrary(items, code) {
      db.user_library = items.filter((item) =>
        webtoonById.has(Number(item.webtoon_id))
      );
      state.backupCode = code;
      safeWriteStorage(STORAGE_KEYS.BACKUP_CODE, state.backupCode);
      saveLibraryToStorage();
      renderLibraryTab();
      renderWebtoonGrid();
      renderCurationTab();
    }

    const issueBackupBtn = document.getElementById('issueBackupCodeBtn');
    if (issueBackupBtn) {
      issueBackupBtn.addEventListener('click', async () => {
        const finishLocalBackup = async () => {
          const portableCode = encodePortableLibrary(db.user_library);
          const localStore = safeReadStorage(STORAGE_KEYS.LOCAL_BACKUPS, {});
          localStore[portableCode] = db.user_library;
          safeWriteStorage(STORAGE_KEYS.LOCAL_BACKUPS, localStore);
          state.backupCode = portableCode;
          safeWriteStorage(STORAGE_KEYS.BACKUP_CODE, portableCode);
          renderLibraryTab();
          try {
            await navigator.clipboard.writeText(portableCode);
          } catch {
            // ignore clipboard error
          }
          showToast(
            '휴대용 백업 코드가 복사되었습니다. 다른 기기(폰·PC)에서도 바로 복원됩니다.'
          );
        };

        if (IS_STATIC_GITHUB_PAGES) {
          await finishLocalBackup();
          return;
        }

        try {
          const res = await fetch(`${API_ORIGIN}/api/library-backup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: /^TK-/i.test(state.backupCode) ? state.backupCode : '',
              user_library: db.user_library
            })
          });
          if (!res.ok) throw new Error('Backup failed');
          const data = await res.json();
          if (data.code) {
            state.backupCode = data.code;
            safeWriteStorage(STORAGE_KEYS.BACKUP_CODE, data.code);
            renderLibraryTab();
            try {
              await navigator.clipboard.writeText(data.code);
            } catch {
              // ignore clipboard error
            }
            showToast(`서재 백업 코드(${data.code})가 발급·복사되었습니다.`);
          }
        } catch {
          await finishLocalBackup();
        }
      });
    }

    const restoreBackupBtn = document.getElementById('restoreBackupCodeBtn');
    if (restoreBackupBtn) {
      restoreBackupBtn.addEventListener('click', async () => {
        const inputEl = document.getElementById('restoreCodeInput');
        const trimmedInput = (inputEl ? inputEl.value : '').trim();
        if (!trimmedInput) {
          showToast('불러올 백업 코드(예: TK-A1B2C3D4 또는 TKP-코드)를 입력해 주세요.');
          return;
        }

        if (/^tkp-/i.test(trimmedInput) || trimmedInput.includes('lib=')) {
          const decoded = decodePortableLibrary(trimmedInput);
          if (decoded !== null) {
            const restoredCode =
              trimmedInput.startsWith('http') || trimmedInput.includes('lib=')
                ? encodePortableLibrary(decoded)
                : trimmedInput;
            applyRestoredLibrary(decoded, restoredCode);
            if (inputEl) inputEl.value = '';
            showToast(
              `휴대용 백업 코드에서 서재(${db.user_library.length}편)가 복원되었습니다.`
            );
            return;
          }
          showToast('유효하지 않은 휴대용 백업 코드입니다.');
          return;
        }

        const rawCode = trimmedInput.toUpperCase();

        const tryRestoreLocal = () => {
          const localStore = safeReadStorage(STORAGE_KEYS.LOCAL_BACKUPS, {});
          const localEntry = localStore[rawCode];
          if (Array.isArray(localEntry)) {
            applyRestoredLibrary(localEntry, rawCode);
            showToast(`로컬 백업에서 서재(${db.user_library.length}편)가 복원되었습니다.`);
            return true;
          }
          return false;
        };

        if (IS_STATIC_GITHUB_PAGES) {
          if (!tryRestoreLocal()) {
            showToast('해당 백업 코드를 찾을 수 없습니다.');
          }
          return;
        }

        try {
          const res = await fetch(
            `${API_ORIGIN}/api/library-backup?code=${encodeURIComponent(rawCode)}`
          );
          if (!res.ok) {
            if (!tryRestoreLocal()) {
              showToast('해당 백업 코드를 찾을 수 없습니다.');
            }
            return;
          }
          const data = await res.json();
          if (Array.isArray(data.user_library)) {
            applyRestoredLibrary(data.user_library, data.code || rawCode);
            showToast(`서재(${db.user_library.length}편)가 복원되었습니다.`);
          }
        } catch {
          if (!tryRestoreLocal()) {
            showToast('해당 백업 코드를 찾을 수 없습니다.');
          }
        }
      });
    }

    const applyOfflineStatusBanner = () => {
      const statusEl = document.getElementById('serverSyncStatusText');
      if (statusEl && SYNCED_AT) {
        const dateStr = String(SYNCED_AT).slice(0, 16).replace('T', ' ');
        statusEl.textContent = `정적 카탈로그 모드 (최근 동기화 ${dateStr})`;
      }
    };

    if (IS_STATIC_GITHUB_PAGES) {
      applyOfflineStatusBanner();
    } else {
      fetch(`${API_ORIGIN}/api/status`)
        .then((r) => (r.ok ? r.json() : null))
        .then((status) => {
          if (!status) {
            applyOfflineStatusBanner();
            return;
          }
          if (status.strict_youth_protection) {
            state.strictYouthProtection = true;
            state.blurAdultCovers = true;
            renderTagFilterChips();
            renderWebtoonGrid();
            renderLibraryTab();
            renderCurationTab();
          }
          if (status.contact_email) {
            state.contactEmail = String(status.contact_email);
          }
          if (status.affiliate_partners) {
            state.affiliatePartners = {
              ridi: status.affiliate_partners.ridi || '',
              kyobo: status.affiliate_partners.kyobo || ''
            };
          }
          if (status.adult_auth && adultAuth) {
            adultAuth.applyServerConfig(status.adult_auth);
          }
          const statusEl = document.getElementById('serverSyncStatusText');
          if (statusEl && status.synced_at) {
            const dateStr = status.synced_at.slice(0, 16).replace('T', ' ');
            statusEl.textContent = `자동 동기화 가동 중 (12시간 주기 · 최근 갱신 ${dateStr})`;
          }
        })
        .catch(() => {
          applyOfflineStatusBanner();
        });
    }

    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    function openPolicyModal(policyType) {
      const backdrop = document.getElementById('policyModalBackdrop');
      const contentEl = document.getElementById('policyModalContent');
      if (!backdrop || !contentEl) return;

      const email = escapeHtml(state.contactEmail || 'support@toonindex.kr');
      const templates = {
        terms: `
          <h3 id="policyModalTitle">서비스 이용약관</h3>
          <h4>제1조 (목적 및 서비스 성격)</h4>
          <p>TOONINDEX는 국내 공식 9대 웹툰 플랫폼(네이버웹툰, 카카오페이지, 카카오웹툰, 리디, 레진코믹스, 봄툰, 미스터블루, 투믹스, 탑툰)에 공개된 서지 메타데이터와 공식 이동 링크를 통합 색인하여 제공하는 메타 검색 및 개인 서재 관리 서비스입니다.</p>
          <h4>제2조 (이용자의 의무 및 커뮤니티 운영)</h4>
          <p>이용자는 한줄평 및 태그 투표 기능을 이용할 때 타인의 권리를 침해하거나 욕설, 비방, 불법 사이트 홍보, 악의적 스포일러를 게시해서는 안 됩니다. 다수의 이용자 신고(3회 이상)가 접수된 게시물은 운영 정책에 따라 자동 블라인드 처리되며 사전 통보 없이 삭제될 수 있습니다.</p>
          <h4>제3조 (면책 사항)</h4>
          <p>본 서비스는 웹툰 원문 이미지를 호스팅하거나 판매하지 않으며, 회차 열람·결제·성인 본인인증 등 일체의 거래 및 콘텐츠 제공 책임은 이동되는 각 공식 연재 플랫폼에 있습니다.</p>
        `,
        privacy: `
          <h3 id="policyModalTitle">개인정보처리방침</h3>
          <h4>1. 수집 및 처리하는 최소 정보</h4>
          <p>TOONINDEX는 별도의 회원가입 없이 이용할 수 있으며, 이름·전화번호·주민등록번호 등 민감 개인정보를 수집하지 않습니다. 내 서재 및 감상 회차 기록은 기본적으로 이용자 브라우저(localStorage)에 저장됩니다.</p>
          <h4>2. 기기 간 서재 백업 및 커뮤니티 이용 시 처리 항목</h4>
          <p>(1) 기기 연동 코드(TK-코드) 발급 시: 구독 작품 ID 및 읽은 회차 목록이 임의 난수 코드와 매핑되어 서버 DB에 저장됩니다.<br/>(2) 한줄평 작성 및 신고 시: 작성 닉네임, 평점, 한줄평 내용, 그리고 도배·중복 신고 방지를 위한 일방향 암호화 해시(IP 해시) 및 단기 접속 시각만 처리되며 마케팅 목적으로 제3자에게 제공되지 않습니다.</p>
          <h4>3. 삭제 요청 및 문의처</h4>
          <p>발급된 백업 코드 삭제 또는 게시물 관련 문의는 운영팀 이메일(${email})로 요청하실 수 있습니다.</p>
        `,
        copyright: `
          <h3 id="policyModalTitle">저작권 보호 및 권리침해 게시중단 안내</h3>
          <h4>1. 저작권 귀속</h4>
          <p>서비스 내 색인된 모든 웹툰의 제목, 작가명, 표지 썸네일, 줄거리 등 지식재산권은 원저작자 및 해당 공식 연재 플랫폼에 귀속됩니다. TOONINDEX는 저작권법을 준수하며 정식 연재처로의 합법적 유입을 돕기 위한 검색 색인 목적으로만 최소한의 메타데이터를 표시합니다.</p>
          <h4>2. 권리침해 및 게시중단(Opt-out) 요청 절차</h4>
          <p>저작권자 또는 공식 플랫폼 담당자께서 특정 작품의 색인 제외, 표지 썸네일 노출 중단, 또는 권리침해성 한줄평 삭제를 원하실 경우 아래 연락처로 작품명과 요청 사유를 보내주시면 확인 즉시(영업일 기준 24시간 이내) 제외 조치합니다.</p>
          <h4>3. 권리보호 담당 창구</h4>
          <p>이메일: <strong>${email}</strong></p>
        `,
        youth: `
          <h3 id="policyModalTitle">청소년보호 정책</h3>
          <h4>1. 성인 콘텐츠 기본 격리 및 연령 인증</h4>
          <p>TOONINDEX는 최초 접속 시 일반 연령 모드만 기본 표시하여 미인증 이용자에게 19세 이용가 웹툰의 목록·검색·추천·상세 정보를 전면 차단합니다. 19+ 메뉴 열람 시 청소년보호법 제2조(연 나이 19세 이상) 기준 연령 확인 및 기본 안심 블러(Blur) 필터를 적용하며, 검색엔진 사이트맵(sitemap.xml) 및 메신저 공유 미리보기에서 19세 이용가 작품을 자동 배제합니다.</p>
          <h4>2. 공식 플랫폼 성인 본인인증 연계 및 개인정보 비저장</h4>
          <p>본 서비스는 연령 확인에 입력된 생년월일이나 실명 정보를 서버에 저장하지 않으며, 어떠한 성인 웹툰 원문도 호스팅하지 않습니다. 실제 회차 감상 시 각 공식 플랫폼의 법정 성인 본인인증 절차를 통과해야만 열람이 가능합니다.</p>
          <h4>3. 청소년보호 관련 문의</h4>
          <p>이메일: <strong>${email}</strong></p>
        `
      };

      contentEl.innerHTML = templates[policyType] || templates.terms;
      backdrop.classList.remove('hidden');
      backdrop.setAttribute('aria-hidden', 'false');
    }

    function closePolicyModal() {
      const backdrop = document.getElementById('policyModalBackdrop');
      if (!backdrop) return;
      backdrop.classList.add('hidden');
      backdrop.setAttribute('aria-hidden', 'true');
    }

    const closePolicyBtn = document.getElementById('closePolicyModalBtn');
    const policyBackdrop = document.getElementById('policyModalBackdrop');
    if (closePolicyBtn) closePolicyBtn.addEventListener('click', closePolicyModal);
    if (policyBackdrop) {
      policyBackdrop.addEventListener('click', (e) => {
        if (e.target.id === 'policyModalBackdrop') closePolicyModal();
      });
    }

    document.getElementById('tagFilterGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('.tag-chip');
      if (!btn) return;
      const tagId = Number(btn.dataset.tagId);
      if (state.selectedTagIds.has(tagId)) {
        state.selectedTagIds.delete(tagId);
      } else {
        state.selectedTagIds.add(tagId);
      }
      state.visibleCount = PAGE_SIZE;
      const tagObj = tagById.get(tagId);
      window.TOONINDEX_ANALYTICS?.track('search_or_filter', {
        type: 'tag',
        value: tagObj ? tagObj.name : String(tagId)
      });
      renderTagFilterChips();
      renderWebtoonGrid();
    });

    document
      .getElementById('resetAllFiltersBtn')
      .addEventListener('click', resetAllFilters);

    const libFilterGroup = document.getElementById('libraryFilterGroup');
    if (libFilterGroup) {
      libFilterGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-lib-filter]');
        if (!btn) return;
        state.libraryFilter = btn.dataset.libFilter;
        libFilterGroup
          .querySelectorAll('[data-lib-filter]')
          .forEach((b) => b.classList.toggle('active', b === btn));
        renderLibraryTab();
      });
    }

    const catchupAllBtn = document.getElementById('catchupAllLibraryBtn');
    if (catchupAllBtn) {
      catchupAllBtn.addEventListener('click', () => {
        if (db.user_library.length === 0) return;
        for (const entry of db.user_library) {
          entry.last_read_episode = getMaxLatestEpisode(entry.webtoon_id);
          entry.updated_at = getTodayDateString();
        }
        saveLibraryToStorage();
        renderLibraryTab();
        showToast('모든 구독 작품을 최신화로 반영했습니다.');
      });
    }

    const curationModeSwitcher = document.getElementById('curationModeSwitcher');
    if (curationModeSwitcher) {
      curationModeSwitcher.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-curation-mode]');
        if (!btn) return;
        state.curationMode = btn.dataset.curationMode;
        curationModeSwitcher
          .querySelectorAll('[data-curation-mode]')
          .forEach((b) => b.classList.toggle('active', b === btn));
        renderCurationTab();
      });
    }

    const curationFilterBar = document.getElementById('curationFilterBar');
    if (curationFilterBar) {
      curationFilterBar.addEventListener('click', (e) => {
        const rankBtn = e.target.closest('[data-rank-filter]');
        if (rankBtn) {
          const targetFilter = rankBtn.dataset.rankFilter;
          const applyRankFilter = () => {
            state.rankingFilter = targetFilter;
            renderCurationTab();
          };
          if (targetFilter === 'ADULT_TOP') {
            requireAdultAgeVerification(applyRankFilter);
          } else {
            applyRankFilter();
          }
          return;
        }
        const revBtn = e.target.closest('[data-review-filter]');
        if (revBtn) {
          state.reviewFeedFilter = revBtn.dataset.reviewFilter;
          renderCurationTab();
        }
      });
    }

    document
      .getElementById('closeModalBtn')
      .addEventListener('click', () => closeDetailModal());
    document
      .getElementById('detailModalBackdrop')
      .addEventListener('click', (e) => {
        if (e.target.id === 'detailModalBackdrop') closeDetailModal();
      });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closePolicyModal();
        closeAgeVerifyModal();
        if (state.currentModalWebtoonId !== null) {
          closeDetailModal();
        }
      }
    });
    window.addEventListener('popstate', () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const qParam = (params.get('q') || params.get('search') || '').trim();
      if (qParam) {
        state.searchQuery = qParam;
        state.visibleCount = PAGE_SIZE;
        const searchEl = document.getElementById('searchInput');
        const clearEl = document.getElementById('clearSearchBtn');
        if (searchEl) searchEl.value = qParam;
        if (clearEl) clearEl.classList.remove('hidden');
        renderWebtoonGrid();
      }
      const deepWebtoonId = Number(params.get('webtoon'));
        if (!deepWebtoonId && state.currentModalWebtoonId !== null) {
          closeDetailModal(true);
        } else if (deepWebtoonId && webtoonById.has(deepWebtoonId)) {
          openDetailModal(deepWebtoonId);
        }
      } catch {
        // ignore
      }
    });

    document.body.addEventListener('change', (e) => {
      const pfSelect = e.target.closest('[data-lib-platform]');
      if (pfSelect) {
        const webtoonId = Number(pfSelect.dataset.libPlatform);
        const entry = getLibraryEntry(webtoonId);
        if (entry) {
          entry.preferred_platform = pfSelect.value;
          entry.updated_at = getTodayDateString();
          saveLibraryToStorage();
          renderLibraryTab();
          showToast('주 감상 플랫폼이 변경되었습니다.');
        }
      }
    });

    document.body.addEventListener('click', (e) => {
      const loadMoreBtn = e.target.closest('#loadMoreWebtoonsBtn');
      if (loadMoreBtn) {
        state.visibleCount += PAGE_SIZE;
        renderWebtoonGrid();
        return;
      }

      const voteTagBtn = e.target.closest('[data-vote-tag-id]');
      if (voteTagBtn) {
        const tagId = Number(voteTagBtn.dataset.voteTagId);
        const webtoonId = Number(voteTagBtn.dataset.voteWebtoonId);
        toggleTagVote(webtoonId, tagId);
        return;
      }

      const shareBtn = e.target.closest('[data-share-webtoon]');
      if (shareBtn) {
        const webtoonId = Number(shareBtn.dataset.shareWebtoon);
        shareWebtoonDeepLink(webtoonId);
        return;
      }

      const likeRevBtn = e.target.closest('[data-like-review]');
      if (likeRevBtn) {
        const reviewId = Number(likeRevBtn.dataset.likeReview);
        const review = db.reviews.find((r) => r.id === reviewId);
        if (review) {
          let delta = 1;
          if (likedReviewIds.has(reviewId)) {
            likedReviewIds.delete(reviewId);
            review.like_count = Math.max(0, (review.like_count || 1) - 1);
            delta = -1;
          } else {
            likedReviewIds.add(reviewId);
            review.like_count = (review.like_count || 0) + 1;
          }
          saveLikedReviewsToStorage();
          saveReviewsToStorage();

          if (!IS_STATIC_GITHUB_PAGES) {
            fetch(`${API_ORIGIN}/api/reviews/like`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ review_id: reviewId, delta })
            }).catch(() => {});
          }

          renderCurationTab();
          if (state.currentModalWebtoonId === review.webtoon_id) {
            openDetailModal(review.webtoon_id);
          }
        }
        return;
      }

      const deleteRevBtn = e.target.closest('[data-delete-review]');
      if (deleteRevBtn) {
        const reviewId = Number(deleteRevBtn.dataset.deleteReview);
        const idx = db.reviews.findIndex((r) => r.id === reviewId && canDeleteReview(r));
        if (idx >= 0) {
          const targetReview = db.reviews[idx];
          const webtoonId = targetReview.webtoon_id;
          const token = reviewTokens[reviewId] || '';

          if (!IS_STATIC_GITHUB_PAGES && !targetReview.local_only && token) {
            fetch(`${API_ORIGIN}/api/reviews?id=${encodeURIComponent(reviewId)}`, {
              method: 'DELETE',
              headers: { 'X-Review-Token': token }
            })
              .then(async (res) => {
                if (!res.ok && res.status !== 404 && res.status !== 405) {
                  const err = await res.json().catch(() => ({}));
                  showToast(err.error || '삭제 권한이 없습니다.');
                  return;
                }
                const removeIdx = db.reviews.findIndex((r) => r.id === reviewId);
                if (removeIdx >= 0) db.reviews.splice(removeIdx, 1);
                delete reviewTokens[reviewId];
                saveReviewTokensToStorage();
                recalculateWebtoonRating(webtoonId);
                saveReviewsToStorage();
                showToast('한줄평이 삭제되었습니다.');
                if (state.currentModalWebtoonId === webtoonId) {
                  openDetailModal(webtoonId);
                }
                renderWebtoonGrid();
                renderCurationTab();
              })
              .catch(() => {
                showToast('서버 연결을 확인해 주세요.');
              });
          } else {
            db.reviews.splice(idx, 1);
            recalculateWebtoonRating(webtoonId);
            saveReviewsToStorage();
            showToast('한줄평이 삭제되었습니다.');
            if (state.currentModalWebtoonId === webtoonId) {
              openDetailModal(webtoonId);
            }
            renderWebtoonGrid();
            renderCurationTab();
          }
        }
        return;
      }

      const cardTag = e.target.closest('[data-card-tag-id]');
      if (cardTag) {
        const tagId = Number(cardTag.dataset.cardTagId);
        if (state.selectedTagIds.has(tagId)) {
          state.selectedTagIds.delete(tagId);
        } else {
          state.selectedTagIds.add(tagId);
        }
        state.visibleCount = PAGE_SIZE;
        const tagObj = tagById.get(tagId);
        window.TOONINDEX_ANALYTICS?.track('search_or_filter', {
          type: 'tag',
          value: tagObj ? tagObj.name : String(tagId)
        });
        renderTagFilterChips();
        renderWebtoonGrid();
        return;
      }

      const libBtn = e.target.closest('[data-toggle-library]');
      if (libBtn) {
        const webtoonId = Number(libBtn.dataset.toggleLibrary);
        toggleLibraryBookmark(webtoonId);
        return;
      }

      const openModalEl = e.target.closest('[data-open-modal]');
      if (openModalEl) {
        const webtoonId = Number(openModalEl.dataset.openModal);
        openDetailModal(webtoonId);
        return;
      }

      const epChangeBtn = e.target.closest('[data-ep-change]');
      if (epChangeBtn) {
        const webtoonId = Number(epChangeBtn.dataset.epChange);
        const delta = Number(epChangeBtn.dataset.delta);
        const entry = getLibraryEntry(webtoonId);
        const maxEp = getMaxLatestEpisode(webtoonId);
        if (entry) {
          entry.last_read_episode = Math.max(
            0,
            Math.min(maxEp, entry.last_read_episode + delta)
          );
          entry.updated_at = getTodayDateString();
          saveLibraryToStorage();
          renderLibraryTab();
        }
        return;
      }

      const catchupBtn = e.target.closest('[data-ep-catchup]');
      if (catchupBtn) {
        const webtoonId = Number(catchupBtn.dataset.epCatchup);
        const entry = getLibraryEntry(webtoonId);
        const maxEp = getMaxLatestEpisode(webtoonId);
        if (entry) {
          entry.last_read_episode = maxEp;
          entry.updated_at = getTodayDateString();
          saveLibraryToStorage();
          showToast('최신화 반영 완료');
          renderLibraryTab();
        }
        return;
      }

      const triggerAdultVerifyBtn = e.target.closest('[data-trigger-adult-verify]');
      if (triggerAdultVerifyBtn) {
        requireAdultAgeVerification(() => {
          renderLibraryTab();
          renderWebtoonGrid();
          renderCurationTab();
        });
        return;
      }

      const policyBtn = e.target.closest('[data-open-policy]');
      if (policyBtn) {
        openPolicyModal(policyBtn.dataset.openPolicy);
        return;
      }

      const outlinkAnchor = e.target.closest('[data-track-webtoon]');
      if (outlinkAnchor) {
        sendOutlinkBeacon(
          outlinkAnchor.dataset.trackWebtoon,
          outlinkAnchor.dataset.trackPlatform
        );
      }

      const reportRevBtn = e.target.closest('[data-report-review]');
      if (reportRevBtn) {
        const reviewId = Number(reportRevBtn.dataset.reportReview);
        const targetReview = db.reviews.find((r) => r.id === reviewId);
        if (targetReview) {
          if (IS_STATIC_GITHUB_PAGES) {
            showToast('신고 기능은 실시간 서버 환경에서만 지원됩니다.');
            return;
          }
          fetch(`${API_ORIGIN}/api/reviews/report`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ review_id: reviewId, reason: '이용자 신고' })
          })
            .then(async (res) => {
              const data = await res.json().catch(() => ({}));
              if (!res.ok) {
                showToast(data.error || '신고 처리 중 오류가 발생했습니다.');
                return;
              }
              if (data.is_blinded) {
                targetReview.is_blinded = true;
                targetReview.user_nickname = '블라인드';
                targetReview.comment =
                  '다수의 신고가 접수되어 자동 블라인드 처리된 한줄평입니다.';
                saveReviewsToStorage();
                if (state.currentModalWebtoonId === targetReview.webtoon_id) {
                  openDetailModal(targetReview.webtoon_id);
                }
                renderCurationTab();
                showToast('신고 누적으로 해당 한줄평이 블라인드 처리되었습니다.');
              } else {
                showToast('신고가 접수되었습니다. 검토 후 조치됩니다.');
              }
            })
            .catch(() => {
              showToast('서버 연결을 확인해 주세요.');
            });
        }
        return;
      }

      const spoilerEl = e.target.closest('[data-reveal-spoiler]');
      if (spoilerEl) {
        const reviewId = spoilerEl.dataset.revealSpoiler;
        const textEl = document.getElementById(`spoiler-text-${reviewId}`);
        if (textEl) {
          textEl.classList.toggle('revealed');
        }
      }
    });
  }

  window.TOONINDEX_APP = {
    getWebtoonById: (id) => webtoonById.get(Number(id)),
    getTagsForWebtoon,
    getTagById: (id) => tagById.get(Number(id)),
    getUserLibrary: () => db.user_library,
    getAllWebtoons: () => db.webtoons,
    isAgeVerified: () => Boolean(state.ageVerified),
    requireAdultAgeVerification,
    revokeAdultAgeVerification,
    isAdultWebtoon,
    getPlatformsForWebtoon,
    getCoverSrc,
    getCoverStyle,
    getAdultBlurClass,
    showToast,
    addMultipleToLibrary,
    refreshCurationView: renderCurationTab,
    registerTasteCurationRenderer: (fn) => {
      tasteCurationRenderer = fn;
    },
    openDetailModal
  };

  document.addEventListener('DOMContentLoaded', initApp);
})();

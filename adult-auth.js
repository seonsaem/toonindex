(function () {
  /**
   * TOONINDEX 성인 인증 모듈 (청소년보호법 연 19세 기준 + 포트원 V2 본인확인 슬롯)
   *
   * - 기본 상태: 별도 비용·사업자 없이 생년월일 8자리(연 19세) + 법정 동의 게이트로 즉시 동작
   * - 포트원(PortOne V2) 실명 본인확인 전환: 아래 PORTONE_STORE_ID / PORTONE_CHANNEL_KEY 입력
   *   (또는 서버 환경변수 PORTONE_STORE_ID, PORTONE_CHANNEL_KEY, PORTONE_API_SECRET 설정) 시
   *   통신사 PASS · 카카오 · 토스 · 휴대폰 본인확인 팝업으로 자동 전환됩니다.
   */
  const DEFAULT_ADULT_AUTH_CONFIG = {
    PROVIDER: 'AUTO', // 'AUTO' | 'PORTONE' | 'DOB_GATE'
    PORTONE_STORE_ID: '', // 예: 'store-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
    PORTONE_CHANNEL_KEY: '', // 예: 'channel-key-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
    VERIFY_API_URL: '', // 외부 검증 Worker URL (비워두면 현재 서버 /api/age-verification 사용)
    PERSIST_HOURS: 24
  };

  const STORAGE_KEYS = {
    SESSION: 'toonindex_adult_session_v2',
    PERSIST: 'toonindex_adult_persist_v2',
    LEGACY: 'toonindex_age_verified_v1'
  };

  let runtimeConfig = loadInitialConfig();
  let portOneSdkPromise = null;

  function loadInitialConfig() {
    const globalOverride =
      typeof window !== 'undefined' &&
      window.TOONINDEX_ADULT_AUTH_CONFIG &&
      typeof window.TOONINDEX_ADULT_AUTH_CONFIG === 'object'
        ? window.TOONINDEX_ADULT_AUTH_CONFIG
        : {};
    const merged = { ...DEFAULT_ADULT_AUTH_CONFIG, ...globalOverride };
    return {
      PROVIDER: String(merged.PROVIDER || 'AUTO').trim().toUpperCase(),
      PORTONE_STORE_ID: String(merged.PORTONE_STORE_ID || '').trim(),
      PORTONE_CHANNEL_KEY: String(merged.PORTONE_CHANNEL_KEY || '').trim(),
      VERIFY_API_URL: String(merged.VERIFY_API_URL || '').trim(),
      PERSIST_HOURS: Math.max(1, Number(merged.PERSIST_HOURS) || 24)
    };
  }

  // 기존 영구(무기한) 미검증 플래그 제거
  function clearLegacyFlag() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(STORAGE_KEYS.LEGACY);
      }
    } catch {
      // ignore storage errors
    }
  }
  clearLegacyFlag();

  function readRecordFromStorage(storage, key) {
    try {
      if (!storage) return null;
      const raw = storage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        parsed.verified !== true ||
        typeof parsed.expires_at !== 'number'
      ) {
        storage.removeItem(key);
        return null;
      }
      if (Date.now() >= parsed.expires_at) {
        storage.removeItem(key);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function getVerificationInfo() {
    if (typeof window === 'undefined') return null;
    const sessionRec = readRecordFromStorage(
      window.sessionStorage,
      STORAGE_KEYS.SESSION
    );
    if (sessionRec) return sessionRec;

    const persistRec = readRecordFromStorage(
      window.localStorage,
      STORAGE_KEYS.PERSIST
    );
    if (persistRec) return persistRec;

    return null;
  }

  function isVerified() {
    return Boolean(getVerificationInfo());
  }

  function markVerified(options = {}) {
    if (typeof window === 'undefined') return null;
    const method = String(options.method || 'dob_gate');
    const remember24h = Boolean(options.remember24h);
    const now = Date.now();
    const ttlMs = remember24h
      ? runtimeConfig.PERSIST_HOURS * 60 * 60 * 1000
      : 12 * 60 * 60 * 1000;
    const record = {
      verified: true,
      method,
      verified_at: now,
      expires_at: now + ttlMs,
      persistent: remember24h
    };

    try {
      window.sessionStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(record));
    } catch {
      // ignore sessionStorage errors
    }

    try {
      if (remember24h) {
        window.localStorage.setItem(STORAGE_KEYS.PERSIST, JSON.stringify(record));
      } else {
        window.localStorage.removeItem(STORAGE_KEYS.PERSIST);
      }
    } catch {
      // ignore localStorage errors
    }

    return record;
  }

  function clearVerification() {
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.removeItem(STORAGE_KEYS.SESSION);
    } catch {
      // ignore
    }
    try {
      window.localStorage.removeItem(STORAGE_KEYS.PERSIST);
      window.localStorage.removeItem(STORAGE_KEYS.LEGACY);
    } catch {
      // ignore
    }
  }

  /**
   * 대한민국 청소년보호법 제2조 제1호 기준 생년월일 8자리 검증
   * - 연 나이 19세 이상(현재 연도 - 출생연도 >= 19) 성인 인정
   * - 달력상 유효하지 않은 날짜·미래 날짜·비정상 연도 차단
   */
  function validateBirthDate(rawInput, referenceDate = new Date()) {
    const digits = String(rawInput ?? '').replace(/[\s.-]/g, '');
    if (!/^\d{8}$/.test(digits)) {
      return {
        ok: false,
        reason: '생년월일 8자리 숫자를 정확히 입력해 주세요. (예: 20010515)'
      };
    }

    const year = Number(digits.slice(0, 4));
    const month = Number(digits.slice(4, 6));
    const day = Number(digits.slice(6, 8));
    const currentYear = referenceDate.getFullYear();

    if (year < 1920 || year > currentYear || month < 1 || month > 12) {
      return {
        ok: false,
        reason: '올바른 생년월일 8자리(예: 20010515)를 입력해 주세요.'
      };
    }

    const daysInMonth = new Date(year, month, 0).getDate();
    if (day < 1 || day > daysInMonth) {
      return {
        ok: false,
        reason: '존재하지 않는 날짜입니다. 생년월일을 다시 확인해 주세요.'
      };
    }

    const inputDate = new Date(year, month - 1, day);
    const todayEnd = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth(),
      referenceDate.getDate(),
      23,
      59,
      59,
      999
    );
    if (inputDate.getTime() > todayEnd.getTime()) {
      return {
        ok: false,
        reason: '올바른 생년월일을 입력해 주세요.'
      };
    }

    const ageByYear = currentYear - year;
    if (ageByYear < 19) {
      return {
        ok: false,
        isMinor: true,
        reason: `청소년보호법 제2조에 따라 연 19세 미만(${currentYear - 18}년 이후 출생)은 성인 콘텐츠를 열람할 수 없습니다.`
      };
    }

    return { ok: true, year };
  }

  function applyServerConfig(serverAdultAuth) {
    if (!serverAdultAuth || typeof serverAdultAuth !== 'object') return;
    if (serverAdultAuth.store_id && !runtimeConfig.PORTONE_STORE_ID) {
      runtimeConfig.PORTONE_STORE_ID = String(serverAdultAuth.store_id).trim();
    }
    if (serverAdultAuth.channel_key && !runtimeConfig.PORTONE_CHANNEL_KEY) {
      runtimeConfig.PORTONE_CHANNEL_KEY = String(serverAdultAuth.channel_key).trim();
    }
    if (serverAdultAuth.verify_api_url && !runtimeConfig.VERIFY_API_URL) {
      runtimeConfig.VERIFY_API_URL = String(serverAdultAuth.verify_api_url).trim();
    }
  }

  function isPortOneReady() {
    if (runtimeConfig.PROVIDER === 'DOB_GATE') return false;
    return Boolean(
      runtimeConfig.PORTONE_STORE_ID && runtimeConfig.PORTONE_CHANNEL_KEY
    );
  }

  function loadPortOneSdk() {
    if (typeof window === 'undefined') {
      return Promise.reject(new Error('브라우저 환경에서만 실행할 수 있습니다.'));
    }
    if (window.PortOne && typeof window.PortOne.requestIdentityVerification === 'function') {
      return Promise.resolve(window.PortOne);
    }
    if (portOneSdkPromise) return portOneSdkPromise;

    portOneSdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.portone.io/v2/browser-sdk.js';
      script.async = true;
      script.onload = () => {
        if (window.PortOne && typeof window.PortOne.requestIdentityVerification === 'function') {
          resolve(window.PortOne);
        } else {
          portOneSdkPromise = null;
          reject(new Error('포트원 본인확인 SDK를 초기화하지 못했습니다.'));
        }
      };
      script.onerror = () => {
        portOneSdkPromise = null;
        reject(new Error('포트원 본인확인 SDK를 불러오지 못했습니다.'));
      };
      (document.head || document.documentElement).appendChild(script);
    });

    return portOneSdkPromise;
  }

  async function verifyWithPortOne(options = {}) {
    if (!isPortOneReady()) {
      return {
        ok: false,
        error: '실명 본인확인(포트원) 설정이 아직 연결되지 않았습니다.'
      };
    }

    const remember24h = Boolean(options.remember24h);
    const apiOrigin = String(options.apiOrigin || '');
    const verifyUrl =
      runtimeConfig.VERIFY_API_URL || `${apiOrigin}/api/age-verification`;

    try {
      const PortOne = await loadPortOneSdk();
      const randHex = Math.random().toString(16).slice(2, 10);
      const identityVerificationId = `ti-adult-${Date.now()}-${randHex}`;

      const response = await PortOne.requestIdentityVerification({
        storeId: runtimeConfig.PORTONE_STORE_ID,
        channelKey: runtimeConfig.PORTONE_CHANNEL_KEY,
        identityVerificationId
      });

      if (!response || response.code != null) {
        return {
          ok: false,
          error:
            (response && response.message) ||
            '본인확인이 취소되었거나 완료되지 않았습니다.'
        };
      }

      const verifyRes = await fetch(verifyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identityVerificationId })
      });
      const verifyData = await verifyRes.json().catch(() => ({}));

      if (!verifyRes.ok || !verifyData.ok || !verifyData.is_adult) {
        return {
          ok: false,
          error:
            verifyData.error ||
            '성인 연령 확인에 실패했습니다. 만 19세 이상 본인 명의로 인증해 주세요.'
        };
      }

      const record = markVerified({
        method: 'portone_identity',
        remember24h
      });
      return { ok: true, method: 'portone_identity', record };
    } catch (err) {
      return {
        ok: false,
        error:
          (err && err.message) ||
          '본인확인 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'
      };
    }
  }

  const api = {
    isVerified,
    getVerificationInfo,
    markVerified,
    clearVerification,
    validateBirthDate,
    applyServerConfig,
    isPortOneReady,
    verifyWithPortOne,
    getConfig: () => ({
      provider: isPortOneReady() ? 'PORTONE' : 'DOB_GATE',
      portoneReady: isPortOneReady(),
      persistHours: runtimeConfig.PERSIST_HOURS
    })
  };

  if (typeof window !== 'undefined') {
    window.TOONINDEX_ADULT_AUTH = api;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.TOONINDEX_ADULT_AUTH = api;
  }
})();

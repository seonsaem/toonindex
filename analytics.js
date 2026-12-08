(function () {
  const DEFAULT_PIXEL_CONFIG = {
    GA4_MEASUREMENT_ID: '', // e.g. 'G-XXXXXXXXXX'
    META_PIXEL_ID: '',      // e.g. '123456789012345'
    KAKAO_PIXEL_ID: ''      // e.g. '1234567890123456789'
  };

  const STORAGE_KEYS = {
    PIXEL_CONFIG: 'toonindex_pixel_config_v1',
    UTM_SESSION: 'toonindex_utm_session_v1',
    UTM_FIRST: 'toonindex_utm_first_v1',
    FUNNEL_COUNTS: 'toonindex_funnel_counts_v1'
  };

  const ATTRIBUTION_PARAMS = [
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_content',
    'utm_term',
    'fbclid',
    'gclid',
    'twclid'
  ];

  const EVENT_MAP = {
    landing_view: { ga4: 'page_view', meta: 'PageView' },
    search_or_filter: { ga4: 'search', meta: 'Search' },
    webtoon_detail_open: { ga4: 'select_content', meta: 'ViewContent' },
    library_add: { ga4: 'add_to_wishlist', meta: 'AddToWishlist' },
    taste_quiz_open: { ga4: 'tutorial_begin', meta: 'CustomizeProduct' },
    taste_receipt_issued: {
      ga4: 'generate_lead',
      meta: 'Lead',
      kakao: 'completeRegistration'
    },
    taste_receipt_shared: { ga4: 'share', meta: 'Share' },
    official_outlink_click: { ga4: 'click', meta: 'InitiateCheckout' },
    adult_age_verified: { ga4: 'unlock_achievement', meta: 'CompleteRegistration' }
  };

  const HUD_EVENTS = [
    'landing_view',
    'taste_quiz_open',
    'taste_receipt_issued',
    'library_add',
    'official_outlink_click'
  ];

  function safeReadJson(storage, key, fallback) {
    try {
      const raw = storage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  function safeWriteJson(storage, key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore storage quota or private mode errors
    }
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function loadPixelConfig() {
    let localOverride = {};
    try {
      localOverride = JSON.parse(
        window.localStorage.getItem(STORAGE_KEYS.PIXEL_CONFIG) || '{}'
      );
      if (!localOverride || typeof localOverride !== 'object') {
        localOverride = {};
      }
    } catch {
      localOverride = {};
    }

    const globalOverride =
      window.TOONINDEX_PIXEL_CONFIG &&
      typeof window.TOONINDEX_PIXEL_CONFIG === 'object'
        ? window.TOONINDEX_PIXEL_CONFIG
        : {};

    const merged = {
      ...DEFAULT_PIXEL_CONFIG,
      ...globalOverride,
      ...localOverride
    };

    return {
      GA4_MEASUREMENT_ID: String(merged.GA4_MEASUREMENT_ID || '').trim(),
      META_PIXEL_ID: String(merged.META_PIXEL_ID || '').trim(),
      KAKAO_PIXEL_ID: String(merged.KAKAO_PIXEL_ID || '').trim()
    };
  }

  const pixelConfig = loadPixelConfig();

  function injectPixels() {
    const head = document.head || document.documentElement;
    if (!head) return;

    if (pixelConfig.GA4_MEASUREMENT_ID) {
      window.dataLayer = window.dataLayer || [];
      if (typeof window.gtag !== 'function') {
        window.gtag = function gtag() {
          window.dataLayer.push(arguments);
        };
      }
      window.gtag('js', new Date());
      window.gtag('config', pixelConfig.GA4_MEASUREMENT_ID, {
        send_page_view: false
      });

      const gaScript = document.createElement('script');
      gaScript.async = true;
      gaScript.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(
        pixelConfig.GA4_MEASUREMENT_ID
      )}`;
      head.appendChild(gaScript);
    }

    if (pixelConfig.META_PIXEL_ID) {
      if (typeof window.fbq !== 'function') {
        const fbq = function () {
          if (fbq.callMethod) {
            fbq.callMethod.apply(fbq, arguments);
          } else {
            fbq.queue.push(arguments);
          }
        };
        if (!window._fbq) window._fbq = fbq;
        fbq.push = fbq;
        fbq.loaded = true;
        fbq.version = '2.0';
        fbq.queue = [];
        window.fbq = fbq;
      }
      window.fbq('init', pixelConfig.META_PIXEL_ID);

      const metaScript = document.createElement('script');
      metaScript.async = true;
      metaScript.src = 'https://connect.facebook.net/en_US/fbevents.js';
      head.appendChild(metaScript);
    }

    if (pixelConfig.KAKAO_PIXEL_ID) {
      const kakaoId = pixelConfig.KAKAO_PIXEL_ID;
      const kakaoScript = document.createElement('script');
      kakaoScript.async = true;
      kakaoScript.src = 'https://t1.daumcdn.net/kas/static/kp.js';
      kakaoScript.onload = function () {
        try {
          if (typeof window.kakaoPixel === 'function') {
            window.kakaoPixel(kakaoId).pageView();
          }
        } catch {
          // ignore pixel init error
        }
      };
      head.appendChild(kakaoScript);
    }
  }

  let sessionAttribution = safeReadJson(
    window.sessionStorage,
    STORAGE_KEYS.UTM_SESSION,
    null
  );
  let firstTouchAttribution = safeReadJson(
    window.localStorage,
    STORAGE_KEYS.UTM_FIRST,
    null
  );
  const funnelCounts = safeReadJson(
    window.localStorage,
    STORAGE_KEYS.FUNNEL_COUNTS,
    {}
  );

  function captureAttributionFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const found = {};
      let hasAny = false;
      for (const key of ATTRIBUTION_PARAMS) {
        const val = params.get(key);
        if (val && val.trim()) {
          found[key] = val.trim();
          hasAny = true;
        }
      }
      if (hasAny) {
        const snapshot = {
          ...found,
          captured_at: new Date().toISOString()
        };
        sessionAttribution = snapshot;
        safeWriteJson(window.sessionStorage, STORAGE_KEYS.UTM_SESSION, snapshot);
        if (!firstTouchAttribution) {
          firstTouchAttribution = snapshot;
          safeWriteJson(window.localStorage, STORAGE_KEYS.UTM_FIRST, snapshot);
        }
      }
    } catch {
      // ignore URL parse error
    }
  }

  function getAttribution() {
    const active = sessionAttribution || firstTouchAttribution || {};
    return {
      utm_source: active.utm_source || '',
      utm_medium: active.utm_medium || '',
      utm_campaign: active.utm_campaign || '',
      utm_content: active.utm_content || '',
      utm_term: active.utm_term || '',
      fbclid: active.fbclid || '',
      gclid: active.gclid || '',
      twclid: active.twclid || '',
      session: sessionAttribution ? { ...sessionAttribution } : null,
      first_touch: firstTouchAttribution ? { ...firstTouchAttribution } : null
    };
  }

  function getFunnelCounts() {
    return { ...funnelCounts };
  }

  const isDebugHudEnabled = (() => {
    try {
      return new URLSearchParams(window.location.search).get('debug_ads') === '1';
    } catch {
      return false;
    }
  })();

  function renderDebugHud() {
    if (!isDebugHudEnabled) return;
    if (!document.body) return;

    let hudEl = document.getElementById('adDebugHud');
    if (!hudEl) {
      hudEl = document.createElement('aside');
      hudEl.id = 'adDebugHud';
      hudEl.setAttribute('aria-label', 'Ad Tracking Debug HUD');
      Object.assign(hudEl.style, {
        position: 'fixed',
        left: '10px',
        bottom: '70px',
        zIndex: '70',
        maxWidth: '240px',
        padding: '8px 10px',
        backgroundColor: '#111113',
        color: '#f4f4f5',
        border: '1px solid #ef4444',
        borderRadius: '6px',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: '10.5px',
        lineHeight: '1.45',
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
        pointerEvents: 'auto'
      });
      document.body.appendChild(hudEl);
    }

    const attr = getAttribution();
    const srcLabel = attr.utm_source || '(direct)';
    const campLabel = attr.utm_campaign || '(none)';

    const rowsHtml = HUD_EVENTS.map((ev) => {
      const count = Number(funnelCounts[ev]) || 0;
      return `<div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:#a1a1aa;">${escapeHtml(ev)}</span><strong style="color:#f4f4f5;">${count}</strong></div>`;
    }).join('');

    hudEl.innerHTML = `
      <div style="font-weight:800;color:#ef4444;margin-bottom:4px;letter-spacing:0.04em;">AD DEBUG HUD</div>
      <div style="color:#e4e4e7;margin-bottom:5px;padding-bottom:4px;border-bottom:1px solid #27272a;word-break:break-all;">
        ${escapeHtml(srcLabel)} / ${escapeHtml(campLabel)}
      </div>
      ${rowsHtml}
    `;
  }

  function track(eventName, params = {}) {
    if (!eventName || typeof eventName !== 'string') return;

    funnelCounts[eventName] = (Number(funnelCounts[eventName]) || 0) + 1;
    safeWriteJson(window.localStorage, STORAGE_KEYS.FUNNEL_COUNTS, funnelCounts);

    const attr = getAttribution();
    const attrFields = {};
    for (const key of ATTRIBUTION_PARAMS) {
      if (attr[key]) attrFields[key] = attr[key];
    }

    const payload = {
      ...attrFields,
      ...(params && typeof params === 'object' ? params : {})
    };

    const mapped = EVENT_MAP[eventName];
    if (mapped) {
      if (mapped.ga4 && typeof window.gtag === 'function') {
        try {
          window.gtag('event', mapped.ga4, payload);
        } catch {
          // ignore
        }
      }
      if (mapped.meta && typeof window.fbq === 'function') {
        try {
          window.fbq('track', mapped.meta, payload);
        } catch {
          // ignore
        }
      }
      if (
        mapped.kakao &&
        pixelConfig.KAKAO_PIXEL_ID &&
        typeof window.kakaoPixel === 'function'
      ) {
        try {
          const tracker = window.kakaoPixel(pixelConfig.KAKAO_PIXEL_ID);
          if (tracker && typeof tracker[mapped.kakao] === 'function') {
            tracker[mapped.kakao]();
          }
        } catch {
          // ignore
        }
      }
    }

    renderDebugHud();
  }

  captureAttributionFromUrl();
  injectPixels();

  if (isDebugHudEnabled) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', renderDebugHud);
    } else {
      renderDebugHud();
    }
  }

  window.TOONINDEX_ANALYTICS = {
    track,
    getAttribution,
    getFunnelCounts
  };
})();

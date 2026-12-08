(function () {
  const STORAGE_TASTE_KEY = 'toonindex_taste_picks_v1';

  const PERSONA_RULES = [
    {
      combo: [1, 2],
      title: '인생 2회차 만렙 설계자',
      rarity: '상위 2.4%',
      desc: '고구마 전개는 1화도 허용하지 않는 완벽주의 회귀·먼치킨 감별사입니다.'
    },
    {
      combo: [6, 7],
      title: '북부대공 눈물 수집가',
      rarity: '상위 1.9%',
      desc: '남주가 구르고 후회할수록 별점이 수직 상승하는 고밀도 감정선 전문가입니다.'
    },
    {
      combo: [6, 8],
      title: '선결혼 후연애 계약 공증인',
      rarity: '상위 3.1%',
      desc: '계약서 한 장으로 시작해 입덕부정기를 깨부수는 로판 정통파 독자입니다.'
    },
    {
      combo: [3, 10],
      title: '심야 복선 해부학자',
      rarity: '상위 1.7%',
      desc: '작가가 숨겨둔 치밀한 떡밥과 극한 생존 심리전을 끝까지 추적하는 두뇌파입니다.'
    },
    {
      combo: [2, 9],
      title: '노브레이크 참교육 집행관',
      rarity: '상위 2.6%',
      desc: '압도적인 무력과 통쾌한 사이다 복수극으로 스트레스를 날리는 직진파입니다.'
    },
    {
      combo: [1, 11],
      title: '제국 독점 상단 대주주',
      rarity: '상위 2.2%',
      desc: '망해가는 영지와 가문을 현대 지식으로 부흥시키는 경영·설계물 매니아입니다.'
    },
    {
      primary: 4,
      title: '강호 은거 천마 감식가',
      rarity: '상위 2.8%',
      desc: '정파와 마교를 넘나들며 묵직한 무공 서사와 협의를 즐기는 무림 고수입니다.'
    },
    {
      primary: 5,
      title: 'SS급 게이트 단독 공략자',
      rarity: '상위 3.4%',
      desc: '거대한 세계관과 성좌·헌터 시스템의 성장 쾌감을 사랑하는 정통 판타지파입니다.'
    },
    {
      primary: 6,
      title: '황실 회귀록 수석 사관',
      rarity: '상위 2.9%',
      desc: '화려한 서양풍 세계관과 주체적인 여주인공의 운명 개척 서사를 선호합니다.'
    },
    {
      primary: 7,
      title: '집착 서사 농도 측정가',
      rarity: '상위 2.3%',
      desc: '짙은 애증과 구원 서사 속에서 터져 나오는 도파민을 정확히 포착합니다.'
    },
    {
      primary: 15,
      title: '서사 과몰입 관계성 장인',
      rarity: '상위 2.1%',
      desc: '인물 간의 미묘한 텐션과 감정선의 결을 누구보다 섬세하게 읽어내는 심미안입니다.'
    },
    {
      primary: 10,
      title: '아포칼립스 생존 설계자',
      rarity: '상위 2.5%',
      desc: '어둡고 긴장감 넘치는 극한 세계관 속에서 인간의 본성을 탐구하는 독자입니다.'
    },
    {
      primary: 12,
      title: '무해한 도파민 채집가',
      rarity: '상위 4.1%',
      desc: '매운맛 세계관 사이에서 유쾌한 개그와 일상 힐링물로 균형을 잡는 독자입니다.'
    },
    {
      primary: 13,
      title: '설렘 과부하 텐션 감별사',
      rarity: '상위 3.5%',
      desc: '현실 연애의 간질거리는 대사와 쌍방 구원 로맨스에 진심인 감성파입니다.'
    },
    {
      primary: 14,
      title: '인생 서사 정주행 기록자',
      rarity: '상위 3.2%',
      desc: '가벼운 유행보다 입체적인 인물의 성장과 긴 여운이 남는 명작을 발굴합니다.'
    },
    {
      primary: 16,
      title: '교실 창가 청춘 아키비스트',
      rarity: '상위 3.8%',
      desc: '학원물 특유의 생동감과 청춘의 성장통, 뜨거운 우정 서사를 아끼는 독자입니다.'
    }
  ];

  const DEFAULT_PERSONA = {
    title: '9대 플랫폼 올라운더 미식가',
    rarity: '상위 1.5%',
    desc: '장르와 연재처의 경계 없이 오직 완성도 높은 명작만 골라 읽는 통합 독서가입니다.'
  };

  const PICKER_CATEGORIES = [
    { key: 'ALL', label: '인기 전체', tagIds: null },
    { key: 'FANTASY', label: '판타지·무협·액션', tagIds: [1, 2, 4, 5, 9, 11] },
    { key: 'ROMANCE', label: '로판·로맨스', tagIds: [6, 7, 8, 13] },
    { key: 'DRAMA', label: '스릴러·드라마·일상', tagIds: [3, 10, 12, 14, 16] },
    { key: 'BLGL', label: 'BL·GL', tagIds: [15] }
  ];

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function readSavedPicks() {
    try {
      const raw = window.localStorage.getItem(STORAGE_TASTE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(Number).filter(Boolean).slice(0, 5) : [];
    } catch {
      return [];
    }
  }

  function writeSavedPicks(ids) {
    try {
      window.localStorage.setItem(STORAGE_TASTE_KEY, JSON.stringify(ids.slice(0, 5)));
    } catch {
      // ignore storage errors
    }
  }

  function resolvePersona(topTagIds) {
    const topSet = new Set(topTagIds.slice(0, 3));
    for (const rule of PERSONA_RULES) {
      if (rule.combo && rule.combo.every((id) => topSet.has(id))) {
        return rule;
      }
    }
    const firstId = topTagIds[0];
    for (const rule of PERSONA_RULES) {
      if (rule.primary && rule.primary === firstId) {
        return rule;
      }
    }
    return DEFAULT_PERSONA;
  }

  function initTasteReceiptFeature() {
    const appBridge = window.TOONINDEX_APP;
    const rawData = window.TOONINDEX_DATA;
    if (!appBridge || !rawData) return;

    const pickerState = {
      mode: 'PICKER', // 'PICKER' | 'RESULT'
      selectedIds: readSavedPicks(),
      viewingSharedIds: null,
      searchQuery: '',
      categoryKey: 'ALL',
      syncToLibrary: true
    };

    function analyzeTasteFromIds(pickIds) {
      const validWorks = pickIds
        .map((id) => appBridge.getWebtoonById(Number(id)))
        .filter(Boolean)
        .slice(0, 5);

      if (validWorks.length === 0) return null;

      const tagCounts = new Map();
      let totalWeight = 0;

      validWorks.forEach((w, idx) => {
        const wTags = appBridge.getTagsForWebtoon(w.id);
        const weight = idx === 0 ? 4 : 3;
        for (const t of wTags) {
          tagCounts.set(t.id, (tagCounts.get(t.id) || 0) + weight);
          totalWeight += weight;
        }
      });

      if (tagCounts.size === 0) {
        tagCounts.set(1, 4);
        tagCounts.set(5, 3);
        totalWeight = 7;
      }

      const sortedTagEntries = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4);

      const topSum = sortedTagEntries.reduce((acc, [, cnt]) => acc + cnt, 0) || 1;
      const tagBreakdown = sortedTagEntries.map(([tagId, cnt]) => {
        const tagObj = appBridge.getTagById(tagId);
        return {
          id: tagId,
          name: tagObj ? tagObj.name : '추천태그',
          pct: Math.max(8, Math.round((cnt / topSum) * 100))
        };
      });

      const topTagIds = sortedTagEntries.map(([id]) => id);
      const persona = resolvePersona(topTagIds);

      const excludeSet = new Set(validWorks.map((w) => w.id));
      for (const libItem of appBridge.getUserLibrary()) {
        excludeSet.add(Number(libItem.webtoon_id));
      }

      const allWorks = appBridge.getAllWebtoons();
      const allowAdult = appBridge.isAgeVerified();

      const recommendations = allWorks
        .filter((w) => {
          if (excludeSet.has(w.id)) return false;
          if (!allowAdult && appBridge.isAdultWebtoon(w)) return false;
          return true;
        })
        .map((w) => {
          const wTags = appBridge.getTagsForWebtoon(w.id);
          let matchWeight = 0;
          let hitCount = 0;
          for (const t of wTags) {
            if (tagCounts.has(t.id)) {
              matchWeight += tagCounts.get(t.id);
              hitCount++;
            }
          }
          const matchPct = Math.min(
            99,
            Math.max(81, Math.round((matchWeight / Math.max(1, topSum)) * 28 + 73))
          );
          const score = matchWeight * 160 + hitCount * 90 + (w.popularity_score || 400);
          return { webtoon: w, hitCount, matchPct, score };
        })
        .filter((x) => x.hitCount > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

      const serialSeed = validWorks.reduce((acc, w) => (acc * 31 + w.id) % 999999, 104729);
      const serialCode = `TI-${String(serialSeed).padStart(6, '0')}`;

      return {
        works: validWorks,
        persona,
        tagBreakdown,
        recommendations,
        serialCode,
        issuedDate: new Date().toISOString().slice(0, 10)
      };
    }

    function buildShareUrl(ids) {
      const cleanIds = ids.slice(0, 5).join(',');
      return `${window.location.origin}${window.location.pathname}?taste=${cleanIds}`;
    }

    function buildReceiptCardHtml(report, options = {}) {
      const { isSharedView = false, compactInline = false } = options;

      const dnaBarsHtml = report.tagBreakdown
        .map(
          (item) => `
          <div class="receipt-dna-row">
            <span class="receipt-dna-name">#${escapeHtml(item.name)}</span>
            <div class="receipt-dna-track">
              <div class="receipt-dna-fill" style="width: ${item.pct}%;"></div>
            </div>
            <span class="receipt-dna-pct">${item.pct}%</span>
          </div>
        `
        )
        .join('');

      const pickedListHtml = report.works
        .map((w, idx) => {
          const pfs = appBridge
            .getPlatformsForWebtoon(w.id)
            .map((p) => rawData.PLATFORM_META[p.platform]?.shortName || p.platform)
            .join('·');
          return `
            <div class="receipt-work-row" data-receipt-open-work="${w.id}">
              <span class="receipt-idx">${String(idx + 1).padStart(2, '0')}</span>
              <span class="receipt-work-title">${escapeHtml(w.title)}</span>
              <span class="receipt-work-pf">${escapeHtml(pfs)}</span>
            </div>
          `;
        })
        .join('');

      const recListHtml = report.recommendations
        .map(({ webtoon: w, matchPct }) => {
          const pfs = appBridge
            .getPlatformsForWebtoon(w.id)
            .map((p) => rawData.PLATFORM_META[p.platform]?.shortName || p.platform)
            .join('·');
          return `
            <div class="receipt-rec-card">
              <img
                src="${escapeHtml(appBridge.getCoverSrc(w.thumbnail_url))}"
                alt="${escapeHtml(w.title)}"
                class="receipt-rec-thumb ${appBridge.getAdultBlurClass(w)}"
                style="${escapeHtml(appBridge.getCoverStyle ? appBridge.getCoverStyle(w) : '')}"
                referrerpolicy="no-referrer"
                loading="lazy"
                onerror="this.onerror=null;this.src='./icon.svg';"
                data-receipt-open-work="${w.id}"
              />
              <div style="min-width: 0; flex: 1;" data-receipt-open-work="${w.id}">
                <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px;">
                  <strong class="receipt-rec-title">${escapeHtml(w.title)}</strong>
                  <span class="receipt-match-chip">${matchPct}% 일치</span>
                </div>
                <div style="font-size: 11px; color: var(--text-sub); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                  ${escapeHtml(pfs)} · ${escapeHtml(w.author_story)} · ★ ${w.avg_rating.toFixed(2)}
                </div>
              </div>
              <button
                type="button"
                class="step-btn"
                data-toggle-library="${w.id}"
                style="height: 26px; padding: 0 8px; flex-shrink: 0;"
              >
                + 서재
              </button>
            </div>
          `;
        })
        .join('');

      return `
        <div class="taste-receipt-paper ${compactInline ? 'inline-mode' : ''}">
          <div class="receipt-meta-head">
            <span>TOONINDEX // TASTE RECEIPT</span>
            <span>${escapeHtml(report.serialCode)} · ${escapeHtml(report.issuedDate)}</span>
          </div>

          <div class="receipt-persona-zone">
            <span class="receipt-rarity-stamp">${escapeHtml(report.persona.rarity)} 희귀 유형</span>
            <h3 class="receipt-persona-title">${escapeHtml(report.persona.title)}</h3>
            <p class="receipt-persona-desc">${escapeHtml(report.persona.desc)}</p>
          </div>

          <div class="receipt-divider"></div>

          <div class="receipt-sec-label">01 / TAG DNA ANALYSIS</div>
          <div class="receipt-dna-list">
            ${dnaBarsHtml}
          </div>

          <div class="receipt-divider"></div>

          <div class="receipt-sec-label">02 / SELECTED FAVORITES (${report.works.length})</div>
          <div class="receipt-picked-list">
            ${pickedListHtml}
          </div>

          <div class="receipt-divider"></div>

          <div class="receipt-sec-label">03 / UNREAD SOULMATE PICKS</div>
          <div class="receipt-rec-list">
            ${recListHtml}
          </div>

          <div class="receipt-barcode-zone" aria-hidden="true">
            <div class="receipt-barcode-bars"></div>
            <div class="receipt-barcode-caption">INDEXED ACROSS 9 PLATFORMS · NAVER · KAKAO · RIDI · LEZHIN · BOMTOON · MRBLUE · TOOMICS · TOPTOON</div>
          </div>

          <div class="receipt-action-grid">
            <button type="button" class="btn-primary" data-receipt-download-png="1" style="height: 38px;">
              영수증 이미지 저장·공유
            </button>
            <button type="button" class="btn-bookmark-full" data-receipt-share-link="1" style="height: 38px; width: auto;">
              결과 링크 복사
            </button>
          </div>

          <button
            type="button"
            class="receipt-retest-btn"
            data-open-taste-quiz="picker"
          >
            ${
              isSharedView
                ? '나도 30초 만에 내 인생 웹툰 5편으로 취향 영수증 발급하기 >'
                : '인생 웹툰 5편 다시 골라서 재진단하기'
            }
          </button>
        </div>
      `;
    }

    async function exportReceiptPng(report) {
      const width = 1080;
      const height = 1460;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');

      // 배경 및 영수증 용지 프레임
      ctx.fillStyle = '#0b0b0d';
      ctx.fillRect(0, 0, width, height);

      const padX = 64;
      const cardY = 56;
      const cardW = width - padX * 2;
      const cardH = height - cardY * 2;

      ctx.fillStyle = '#161619';
      ctx.strokeStyle = '#2d2d33';
      ctx.lineWidth = 3;
      ctx.fillRect(padX, cardY, cardW, cardH);
      ctx.strokeRect(padX, cardY, cardW, cardH);

      // 상단 레드 포인트 라인
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(padX, cardY, cardW, 10);

      const innerX = padX + 56;
      const innerRight = padX + cardW - 56;
      const innerW = innerRight - innerX;
      let y = cardY + 68;

      // 상단 시리얼 헤더
      ctx.fillStyle = '#8e8e98';
      ctx.font = '700 24px monospace';
      ctx.textBaseline = 'top';
      ctx.fillText('TOONINDEX // TASTE RECEIPT', innerX, y);
      const rightMeta = `${report.serialCode} · ${report.issuedDate}`;
      const metaW = ctx.measureText(rightMeta).width;
      ctx.fillText(rightMeta, innerRight - metaW, y);

      y += 58;

      // 희귀도 스탬프 배지
      const badgeText = `${report.persona.rarity} 웹툰 독자 유형`;
      ctx.font = '800 24px sans-serif';
      const badgeW = ctx.measureText(badgeText).width + 36;
      ctx.fillStyle = 'rgba(239, 68, 68, 0.16)';
      ctx.fillRect(innerX, y, badgeW, 44);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.strokeRect(innerX, y, badgeW, 44);
      ctx.fillStyle = '#ef4444';
      ctx.fillText(badgeText, innerX + 18, y + 10);

      y += 66;

      // 페르소나 메인 타이틀
      ctx.fillStyle = '#f5f5f7';
      ctx.font = '800 54px sans-serif';
      ctx.fillText(report.persona.title, innerX, y);

      y += 74;

      // 페르소나 설명
      ctx.fillStyle = '#b4b4be';
      ctx.font = '500 27px sans-serif';
      const descText = report.persona.desc;
      ctx.fillText(descText.slice(0, 34), innerX, y);
      if (descText.length > 34) {
        y += 38;
        ctx.fillText(descText.slice(34), innerX, y);
      }

      y += 62;

      function drawDashedLine(posY) {
        ctx.save();
        ctx.strokeStyle = '#32323a';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 8]);
        ctx.beginPath();
        ctx.moveTo(innerX, posY);
        ctx.lineTo(innerRight, posY);
        ctx.stroke();
        ctx.restore();
      }

      drawDashedLine(y);
      y += 36;

      // 01. TAG DNA
      ctx.fillStyle = '#8e8e98';
      ctx.font = '700 22px monospace';
      ctx.fillText('01 / TAG DNA DISTRIBUTION', innerX, y);
      y += 44;

      for (const tag of report.tagBreakdown) {
        ctx.fillStyle = '#f5f5f7';
        ctx.font = '700 27px sans-serif';
        ctx.fillText(`#${tag.name}`, innerX, y);

        const barX = innerX + 250;
        const barW = innerW - 350;
        ctx.fillStyle = '#26262c';
        ctx.fillRect(barX, y + 6, barW, 20);
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(barX, y + 6, Math.round((barW * tag.pct) / 100), 20);

        ctx.fillStyle = '#f5f5f7';
        ctx.font = '700 26px monospace';
        const pctStr = `${tag.pct}%`;
        ctx.fillText(pctStr, innerRight - ctx.measureText(pctStr).width, y + 1);
        y += 50;
      }

      y += 16;
      drawDashedLine(y);
      y += 36;

      // 02. SELECTED 5
      ctx.fillStyle = '#8e8e98';
      ctx.font = '700 22px monospace';
      ctx.fillText(`02 / MY TOP PICKS (${report.works.length})`, innerX, y);
      y += 44;

      report.works.forEach((w, idx) => {
        const pfs = appBridge
          .getPlatformsForWebtoon(w.id)
          .map((p) => rawData.PLATFORM_META[p.platform]?.shortName || p.platform)
          .join('·');
        ctx.fillStyle = '#ef4444';
        ctx.font = '700 25px monospace';
        ctx.fillText(String(idx + 1).padStart(2, '0'), innerX, y + 2);

        ctx.fillStyle = '#f5f5f7';
        ctx.font = '700 28px sans-serif';
        const trimmedTitle = w.title.length > 21 ? `${w.title.slice(0, 21)}...` : w.title;
        ctx.fillText(trimmedTitle, innerX + 54, y);

        ctx.fillStyle = '#8e8e98';
        ctx.font = '600 24px sans-serif';
        const pfW = ctx.measureText(pfs).width;
        ctx.fillText(pfs, innerRight - pfW, y + 2);
        y += 48;
      });

      y += 16;
      drawDashedLine(y);
      y += 36;

      // 03. SOULMATE RECOMMENDATIONS
      ctx.fillStyle = '#8e8e98';
      ctx.font = '700 22px monospace';
      ctx.fillText('03 / RECOMMENDED SOULMATE WEBTOONS', innerX, y);
      y += 44;

      report.recommendations.forEach(({ webtoon: w, matchPct }) => {
        const pfs = appBridge
          .getPlatformsForWebtoon(w.id)
          .map((p) => rawData.PLATFORM_META[p.platform]?.shortName || p.platform)
          .join('·');

        ctx.fillStyle = '#202026';
        ctx.fillRect(innerX, y - 6, innerW, 56);

        ctx.fillStyle = '#f5f5f7';
        ctx.font = '700 27px sans-serif';
        const recTitle = w.title.length > 18 ? `${w.title.slice(0, 18)}...` : w.title;
        ctx.fillText(recTitle, innerX + 18, y + 8);

        const matchStr = `${pfs} · 취향 ${matchPct}%`;
        ctx.fillStyle = '#ef4444';
        ctx.font = '700 24px sans-serif';
        const mW = ctx.measureText(matchStr).width;
        ctx.fillText(matchStr, innerRight - mW - 18, y + 10);

        y += 68;
      });

      // 하단 바코드 및 브랜드 워터마크
      const footerY = cardY + cardH - 110;
      ctx.fillStyle = '#f5f5f7';
      let bx = innerX;
      const pattern = [6, 3, 10, 4, 3, 8, 4, 6, 3, 12, 4, 5, 3, 9, 4, 6];
      let stepIdx = 0;
      while (bx < innerRight - 14) {
        const wBar = pattern[stepIdx % pattern.length];
        if (stepIdx % 2 === 0) {
          ctx.fillRect(bx, footerY, wBar, 42);
        }
        bx += wBar + 4;
        stepIdx++;
      }

      ctx.fillStyle = '#8e8e98';
      ctx.font = '700 22px monospace';
      const brandFoot = `TOONINDEX // 9개 웹툰 플랫폼 ${appBridge.getAllWebtoons().length.toLocaleString()}편 통합 검색 & 취향 진단`;
      const bfW = ctx.measureText(brandFoot).width;
      ctx.fillText(brandFoot, (width - bfW) / 2, footerY + 56);

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) return;

      window.TOONINDEX_ANALYTICS?.track('taste_receipt_shared', {
        method: 'png',
        persona: report?.persona?.title || ''
      });

      const fileName = `toonindex-receipt-${report.serialCode.toLowerCase()}.png`;
      try {
        const file = new File([blob], fileName, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: `[웹툰 취향 영수증] ${report.persona.title}`,
            text: `내 웹툰 독자 유형은 '${report.persona.title}' (${report.persona.rarity})`,
            files: [file]
          });
          return;
        }
      } catch {
        // fallback to direct download
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      appBridge.showToast('취향 영수증 PNG 이미지가 저장되었습니다.');
    }

    async function shareReceiptLink(ids, report) {
      window.TOONINDEX_ANALYTICS?.track('taste_receipt_shared', {
        method: 'link',
        persona: report?.persona?.title || ''
      });
      const shareUrl = buildShareUrl(ids);
      if (navigator.share) {
        try {
          await navigator.share({
            title: `[웹툰 취향 영수증] ${report.persona.title} | TOONINDEX`,
            text: `내 웹툰 성향은 ${report.persona.rarity} '${report.persona.title}'! 30초 만에 내 웹툰 취향 영수증 뽑아보기`,
            url: shareUrl
          });
          return;
        } catch {
          // fallback below
        }
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        appBridge.showToast('취향 영수증 공유 링크가 클립보드에 복사되었습니다.');
      } catch {
        appBridge.showToast(`공유 주소: ?taste=${ids.join(',')}`);
      }
    }

    function getPickerCandidateWorks() {
      const q = pickerState.searchQuery.trim().toLowerCase();
      const activeCat =
        PICKER_CATEGORIES.find((c) => c.key === pickerState.categoryKey) ||
        PICKER_CATEGORIES[0];
      const catTagSet = activeCat.tagIds ? new Set(activeCat.tagIds) : null;
      const allowAdult = appBridge.isAgeVerified();

      return appBridge
        .getAllWebtoons()
        .filter((w) => {
          if (!allowAdult && appBridge.isAdultWebtoon(w)) return false;
          if (q) {
            const hitTitle = (w.title || '').toLowerCase().includes(q);
            const hitAuthor = (w.author_story || '').toLowerCase().includes(q);
            if (!hitTitle && !hitAuthor) return false;
          }
          if (catTagSet) {
            const wTags = appBridge.getTagsForWebtoon(w.id);
            if (!wTags.some((t) => catTagSet.has(t.id))) return false;
          }
          return true;
        })
        .sort((a, b) => (b.popularity_score || 0) - (a.popularity_score || 0))
        .slice(0, 60);
    }

    function renderTasteModalContent() {
      const contentEl = document.getElementById('tasteQuizModalContent');
      if (!contentEl) return;

      if (pickerState.mode === 'RESULT') {
        const activeIds =
          pickerState.viewingSharedIds && pickerState.viewingSharedIds.length > 0
            ? pickerState.viewingSharedIds
            : pickerState.selectedIds;
        const report = analyzeTasteFromIds(activeIds);
        if (report) {
          contentEl.innerHTML = buildReceiptCardHtml(report, {
            isSharedView: Boolean(pickerState.viewingSharedIds)
          });
          return;
        }
        pickerState.mode = 'PICKER';
      }

      const selectedWorks = pickerState.selectedIds
        .map((id) => appBridge.getWebtoonById(id))
        .filter(Boolean);
      const candidates = getPickerCandidateWorks();
      const selectedSet = new Set(pickerState.selectedIds);
      const userLib = appBridge.getUserLibrary();

      const selectedChipsHtml =
        selectedWorks.length > 0
          ? selectedWorks
              .map(
                (w) => `
                <button type="button" class="taste-selected-pill" data-taste-toggle-pick="${w.id}">
                  <span>${escapeHtml(w.title)}</span>
                  <span style="opacity: 0.7;">×</span>
                </button>
              `
              )
              .join('')
          : `<span style="font-size: 12px; color: var(--text-muted);">아래 목록에서 재밌게 본 인생 웹툰 3~5편을 탭해 주세요.</span>`;

      const catButtonsHtml = PICKER_CATEGORIES.map(
        (cat) => `
          <button
            type="button"
            class="tag-chip ${pickerState.categoryKey === cat.key ? 'active' : ''}"
            data-taste-cat="${cat.key}"
          >
            ${escapeHtml(cat.label)}
          </button>
        `
      ).join('');

      const candidateCardsHtml = candidates
        .map((w) => {
          const isPicked = selectedSet.has(w.id);
          const pfs = appBridge
            .getPlatformsForWebtoon(w.id)
            .map((p) => rawData.PLATFORM_META[p.platform]?.shortName || p.platform)
            .join('·');
          return `
            <button
              type="button"
              class="taste-pick-item ${isPicked ? 'picked' : ''}"
              data-taste-toggle-pick="${w.id}"
            >
              <img
                src="${escapeHtml(appBridge.getCoverSrc(w.thumbnail_url))}"
                alt="${escapeHtml(w.title)}"
                class="taste-pick-thumb ${appBridge.getAdultBlurClass(w)}"
                style="${escapeHtml(appBridge.getCoverStyle ? appBridge.getCoverStyle(w) : '')}"
                referrerpolicy="no-referrer"
                loading="lazy"
                onerror="this.onerror=null;this.src='./icon.svg';"
              />
              <div class="taste-pick-meta">
                <strong class="taste-pick-title">${escapeHtml(w.title)}</strong>
                <span class="taste-pick-sub">${escapeHtml(pfs)} · ${escapeHtml(w.author_story)}</span>
              </div>
              <span class="taste-pick-check">${isPicked ? '선택됨' : '+'}</span>
            </button>
          `;
        })
        .join('');

      const canSubmit = pickerState.selectedIds.length >= 3;

      contentEl.innerHTML = `
        <div class="taste-picker-wrap">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px;">
            <div>
              <h3 id="tasteQuizModalTitle" style="font-size: 17px; font-weight: 800;">웹툰 취향 영수증 발급기</h3>
              <p style="font-size: 12px; color: var(--text-sub);">인생작 3~5편을 고르면 독자 성향 칭호와 숨은 명작을 분석합니다.</p>
            </div>
            <span class="taste-count-badge">${pickerState.selectedIds.length} / 5</span>
          </div>

          <div class="taste-selected-tray">
            ${selectedChipsHtml}
          </div>

          <div style="display: flex; gap: 6px; margin-bottom: 8px;">
            <input
              type="search"
              id="tastePickerSearchInput"
              class="form-input"
              placeholder="인생 웹툰 제목·작가 검색 (${appBridge.getAllWebtoons().length.toLocaleString()}편)"
              value="${escapeHtml(pickerState.searchQuery)}"
              style="flex: 1;"
            />
            ${
              userLib.length >= 3
                ? `<button type="button" class="step-btn" id="tasteFillFromLibBtn" style="height: 34px; padding: 0 10px;">내 서재로 채우기</button>`
                : ''
            }
          </div>

          <div class="h-scroll-row" style="margin-bottom: 10px;">
            ${catButtonsHtml}
          </div>

          <div class="taste-candidate-grid" id="tasteCandidateGrid">
            ${candidateCardsHtml}
          </div>

          <div class="taste-picker-footer">
            <label class="multi-chip-toggle" style="height: auto; padding: 0; border: none; background: transparent; margin-bottom: 8px;">
              <input type="checkbox" id="tasteSyncLibraryCheckbox" ${pickerState.syncToLibrary ? 'checked' : ''} />
              <span>선택한 인생작을 내 서재에도 자동 보관하기</span>
            </label>
            <button
              type="button"
              id="issueTasteReceiptSubmitBtn"
              class="btn-primary"
              style="width: 100%; height: 42px; font-size: 13.5px; opacity: ${canSubmit ? '1' : '0.45'};"
              ${canSubmit ? '' : 'disabled'}
            >
              ${
                canSubmit
                  ? `취향 영수증 발급하기 (${pickerState.selectedIds.length}편 선택됨)`
                  : `최소 3편 이상 선택해 주세요 (${pickerState.selectedIds.length}/3)`
              }
            </button>
          </div>
        </div>
      `;

      const searchEl = document.getElementById('tastePickerSearchInput');
      if (searchEl) {
        searchEl.addEventListener('input', (ev) => {
          pickerState.searchQuery = ev.target.value;
          const pos = ev.target.selectionStart || 0;
          renderTasteModalContent();
          const nextInput = document.getElementById('tastePickerSearchInput');
          if (nextInput) {
            nextInput.focus();
            try {
              nextInput.setSelectionRange(pos, pos);
            } catch {
              // ignore
            }
          }
        });
      }

      const fillBtn = document.getElementById('tasteFillFromLibBtn');
      if (fillBtn) {
        fillBtn.addEventListener('click', () => {
          pickerState.selectedIds = userLib
            .slice(0, 5)
            .map((item) => Number(item.webtoon_id))
            .filter(Boolean);
          renderTasteModalContent();
        });
      }

      const syncCheck = document.getElementById('tasteSyncLibraryCheckbox');
      if (syncCheck) {
        syncCheck.addEventListener('change', (ev) => {
          pickerState.syncToLibrary = ev.target.checked;
        });
      }

      const submitBtn = document.getElementById('issueTasteReceiptSubmitBtn');
      if (submitBtn) {
        submitBtn.addEventListener('click', () => {
          if (pickerState.selectedIds.length < 3) return;
          pickerState.viewingSharedIds = null;
          writeSavedPicks(pickerState.selectedIds);
          if (pickerState.syncToLibrary) {
            appBridge.addMultipleToLibrary(pickerState.selectedIds);
          }
          const issuedReport = analyzeTasteFromIds(pickerState.selectedIds);
          window.TOONINDEX_ANALYTICS?.track('taste_receipt_issued', {
            persona: issuedReport?.persona?.title || '',
            picks_count: pickerState.selectedIds.length
          });
          pickerState.mode = 'RESULT';
          try {
            window.history.replaceState(
              null,
              '',
              `${window.location.pathname}?taste=${pickerState.selectedIds.join(',')}`
            );
          } catch {
            // ignore
          }
          renderTasteModalContent();
          appBridge.refreshCurationView();
        });
      }
    }

    function openTasteModal(targetMode = 'PICKER', sharedIds = null) {
      const backdrop = document.getElementById('tasteQuizModalBackdrop');
      if (!backdrop) return;
      if (targetMode === 'PICKER') {
        window.TOONINDEX_ANALYTICS?.track('taste_quiz_open', {
          trigger: sharedIds ? 'shared' : 'picker'
        });
      }
      pickerState.viewingSharedIds = sharedIds;
      pickerState.mode = targetMode;
      renderTasteModalContent();
      backdrop.classList.remove('hidden');
      backdrop.setAttribute('aria-hidden', 'false');
    }

    function closeTasteModal(skipHistory = false) {
      const backdrop = document.getElementById('tasteQuizModalBackdrop');
      if (!backdrop || backdrop.classList.contains('hidden')) return;
      backdrop.classList.add('hidden');
      backdrop.setAttribute('aria-hidden', 'true');
      pickerState.viewingSharedIds = null;
      if (!skipHistory) {
        try {
          const params = new URLSearchParams(window.location.search);
          if (params.has('taste') || params.has('taste_start')) {
            params.delete('taste');
            params.delete('taste_start');
            const nextSearch = params.toString();
            const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
            window.history.replaceState(null, '', nextUrl);
          }
        } catch {
          // ignore
        }
      }
    }

    // 큐레이션 > 취향추천 탭 상단에 장착할 인라인 영수증 또는 진단 유도 배너 반환
    appBridge.registerTasteCurationRenderer(() => {
      if (pickerState.selectedIds.length >= 3) {
        const report = analyzeTasteFromIds(pickerState.selectedIds);
        if (report) {
          return buildReceiptCardHtml(report, { compactInline: true });
        }
      }
      return `
        <div class="taste-promo-card">
          <div>
            <span class="receipt-rarity-stamp" style="margin-bottom: 6px;">VIRAL TASTE RECEIPT</span>
            <h3 style="font-size: 16px; font-weight: 800; margin-bottom: 4px;">내 인생 웹툰 5편으로 뽑는 취향 영수증</h3>
            <p style="font-size: 12.5px; color: var(--text-sub); line-height: 1.5; margin-bottom: 12px;">
              재밌게 읽은 웹툰 3~5편만 고르면 16가지 독자 성향 칭호와 태그 DNA 비율, 아직 안 본 숨은 명작 3편을 영수증 이미지로 발급해 드립니다.
            </p>
            <button type="button" class="btn-primary" data-open-taste-quiz="picker" style="height: 36px; padding: 0 14px;">
              30초 만에 취향 영수증 발급하기
            </button>
          </div>
        </div>
      `;
    });

    appBridge.refreshCurationView();

    const closeBtn = document.getElementById('closeTasteQuizModalBtn');
    const backdropEl = document.getElementById('tasteQuizModalBackdrop');
    if (closeBtn) closeBtn.addEventListener('click', closeTasteModal);
    if (backdropEl) {
      backdropEl.addEventListener('click', (e) => {
        if (e.target.id === 'tasteQuizModalBackdrop') closeTasteModal();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeTasteModal();
    });
    window.addEventListener('popstate', () => {
      try {
        const params = new URLSearchParams(window.location.search);
        if (!params.has('taste') && !params.has('taste_start')) {
          closeTasteModal(true);
        }
      } catch {
        // ignore
      }
    });

    document.body.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-open-taste-quiz]');
      if (openBtn) {
        const modeReq = openBtn.dataset.openTasteQuiz;
        if (modeReq === 'result' && pickerState.selectedIds.length >= 3) {
          openTasteModal('RESULT', null);
        } else {
          pickerState.viewingSharedIds = null;
          openTasteModal('PICKER', null);
        }
        return;
      }

      const catBtn = e.target.closest('[data-taste-cat]');
      if (catBtn) {
        pickerState.categoryKey = catBtn.dataset.tasteCat;
        renderTasteModalContent();
        return;
      }

      const pickBtn = e.target.closest('[data-taste-toggle-pick]');
      if (pickBtn) {
        const wid = Number(pickBtn.dataset.tasteTogglePick);
        const existingIdx = pickerState.selectedIds.indexOf(wid);
        if (existingIdx >= 0) {
          pickerState.selectedIds.splice(existingIdx, 1);
        } else {
          if (pickerState.selectedIds.length >= 5) {
            appBridge.showToast('최대 5편까지 선택할 수 있습니다.');
            return;
          }
          pickerState.selectedIds.push(wid);
        }
        renderTasteModalContent();
        return;
      }

      const openWorkEl = e.target.closest('[data-receipt-open-work]');
      if (openWorkEl) {
        const wid = Number(openWorkEl.dataset.receiptOpenWork);
        closeTasteModal();
        appBridge.openDetailModal(wid);
        return;
      }

      const dlBtn = e.target.closest('[data-receipt-download-png]');
      if (dlBtn) {
        const activeIds =
          pickerState.viewingSharedIds && pickerState.viewingSharedIds.length > 0
            ? pickerState.viewingSharedIds
            : pickerState.selectedIds;
        const report = analyzeTasteFromIds(activeIds);
        if (report) exportReceiptPng(report);
        return;
      }

      const shareLinkBtn = e.target.closest('[data-receipt-share-link]');
      if (shareLinkBtn) {
        const activeIds =
          pickerState.viewingSharedIds && pickerState.viewingSharedIds.length > 0
            ? pickerState.viewingSharedIds
            : pickerState.selectedIds;
        const report = analyzeTasteFromIds(activeIds);
        if (report) shareReceiptLink(activeIds, report);
      }
    });

    // 공유 링크(?taste=12,34,56) 또는 유료 광고 랜딩(?taste_start=1) 진입 시 즉시 오픈
    try {
      const params = new URLSearchParams(window.location.search);
      const rawTaste = params.get('taste');
      if (rawTaste) {
        const sharedIds = rawTaste
          .split(',')
          .map((x) => Number(x.trim()))
          .filter((id) => Boolean(appBridge.getWebtoonById(id)))
          .slice(0, 5);
        if (sharedIds.length >= 1) {
          const hasAdultShared = sharedIds.some((id) =>
            appBridge.isAdultWebtoon(appBridge.getWebtoonById(id))
          );
          if (hasAdultShared && !appBridge.isAgeVerified() && appBridge.requireAdultAgeVerification) {
            appBridge.requireAdultAgeVerification(() => openTasteModal('RESULT', sharedIds));
          } else {
            openTasteModal('RESULT', sharedIds);
          }
        }
      } else if (params.get('taste_start') === '1') {
        openTasteModal('PICKER', null);
      }
    } catch {
      // ignore URL parse error
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(initTasteReceiptFeature, 0));
  } else {
    setTimeout(initTasteReceiptFeature, 0);
  }
})();

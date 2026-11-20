# TOONINDEX 정식 서비스 배포 및 운영 가이드

본 문서는 **TOONINDEX**를 실제 도메인과 클라우드 서버(Railway, Fly.io, Render, 자체 VPS 등)에 정식 배포할 때 필요한 볼륨·환경변수·Cloudflare 설정 안내입니다.

---

## 1. 로컬 실행 및 수동 동기화

```bash
# 서버 실행 (기본 포트 4173, SQLite DB 및 12시간 주기 자동 동기화 포함)
npm start

# 웹툰 카탈로그 즉시 동기화 (서킷 브레이커 보호 적용)
npm run sync

# 플랫폼 수집 건수가 급감했더라도 강제 갱신이 필요한 경우
node scripts/sync-webtoons.mjs --force
```

---

## 2. 클라우드 컨테이너 배포 시 필수 영속 볼륨 (Persistent Volume)

컨테이너 재배포 시 사용자 한줄평·서재 백업 코드(`SQLite`)와 표지 이미지 캐시가 초기화되지 않도록 아래 경로에 볼륨을 마운트하세요.

- **필수 마운트**: `/app/data` (`toonindex.sqlite` 및 `synced-db.json` 보관)
- **권장 마운트**: `/app/covers/cache` (프록시 표지 디스크 캐시, 기본 350MB 상한 자동 LRU 정리)

---

## 3. 운영 환경변수 (`ENV`) 목록

| 환경변수명 | 기본값 | 설명 |
| :--- | :--- | :--- |
| `PORT` | `4173` | HTTP 수신 포트 |
| `SITE_ORIGIN` | 요청 `Host` 자동 감지 | 정식 도메인 주소 (예: `https://toonindex.kr`) - `sitemap.xml` 및 OG 이미지 절대경로 생성에 사용 |
| `TRUST_PROXY` | `0` | Cloudflare / Nginx / Railway 리버스 프록시 뒤에서 실행 시 `1`로 설정 (실제 클라이언트 IP 기준 도배 제한) |
| `STRICT_YOUTH_PROTECTION` | `0` | `1`로 설정 시 통신사 본인인증(PASS 등) 도입 전까지 19+ 작품 표지 블러 해제를 서버 정책으로 잠금 (국내 실서비스 권장) |
| `ADMIN_TOKEN` | *(미설정)* | 악성 한줄평 즉시 삭제용 관리자 비밀 토큰 (`DELETE /api/reviews?id=...` 호출 시 `X-Admin-Token` 헤더로 전달) |
| `CONTACT_EMAIL` | `support@toonindex.kr` | 이용약관·개인정보처리방침·저작권 게시중단 요청 안내 모달에 표시될 운영자 이메일 |
| `MAX_COVER_CACHE_MB` | `350` | 표지 이미지 디스크 캐시 최대 허용 용량(MB). 초과 시 오래된 파일부터 자동 정리 |
| `ALERT_WEBHOOK_URL` | *(미설정)* | Discord 또는 Slack Incoming Webhook URL. 12시간 주기 동기화 실패·서킷 브레이커 발동 시 즉시 알림 전송 |
| `RIDI_PARTNER_ID` | *(미설정)* | 리디북스 제휴 파라미터 ID (설정 시 상세 모달 원작 검색 링크에 자동 부착) |
| `KYOBO_PARTNER_ID` | *(미설정)* | 교보문고 제휴 파라미터 ID |

---

## 4. Cloudflare 앞단 연결 권장 설정

1. **SSL/TLS**: `Full (strict)` 모드 활성화 + `Always Use HTTPS` 켜기
2. **Caching**: 서버가 자체적으로 `Brotli`/`Gzip` 압축과 `Cache-Control` 헤더(`data.js` 및 `index.html`은 `no-cache`, 표지 캐시는 `7일`)를 내려주므로 기본 `Standard` 캐싱을 그대로 사용하면 됩니다.
3. **봇 보호**: `Security -> Bots -> Bot Fight Mode` 활성화 시 과도한 스크래핑 트래픽을 무료로 차단할 수 있습니다.

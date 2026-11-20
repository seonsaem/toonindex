-- ============================================================================
-- TOONINDEX (웹툰 통합 검색 · 큐레이션 · 내 서재) 핵심 5대 테이블 DB 스키마
-- 호환: PostgreSQL 15+ / Supabase
-- ============================================================================

-- 1. 작품 마스터 테이블 (플랫폼에 종속되지 않는 작품 고유 정보)
CREATE TABLE webtoons (
    id BIGSERIAL PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    author_story VARCHAR(100) NOT NULL,
    author_art VARCHAR(100) NOT NULL,
    summary TEXT NOT NULL,                  -- AI로 가공한 스포일러 없는 핵심 줄거리
    thumbnail_url TEXT NOT NULL,            -- 만화규장각 Open API 또는 공식 OG 이미지 URL
    age_rating VARCHAR(20) DEFAULT '전체',   -- '전체', '12세', '15세', '19세'
    avg_rating NUMERIC(3, 2) DEFAULT 0.00,  -- 우리 사이트 통합 별점 평균 (0.00 ~ 5.00)
    review_count INT DEFAULT 0,             -- 통합 리뷰/평가 수
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. 플랫폼별 연재 및 아웃링크 테이블 (1:N 구조 - 동시 연재 작품 완벽 대응)
CREATE TABLE webtoon_platforms (
    id BIGSERIAL PRIMARY KEY,
    webtoon_id BIGINT NOT NULL REFERENCES webtoons(id) ON DELETE CASCADE,
    platform VARCHAR(30) NOT NULL,          -- 'NAVER', 'KAKAO_PAGE', 'KAKAO_WEBTOON', 'RIDI', 'LEZHIN'
    outlink_url TEXT NOT NULL,              -- 클릭 시 이동할 공식 플랫폼 웹툰 상세 URL
    serial_days TEXT[] NOT NULL,            -- 연재 요일 배열 (예: ARRAY['MON', 'THU'], 완결작은 ARRAY['COMPLETED'])
    status VARCHAR(20) DEFAULT '연재중',     -- '연재중', '휴재', '완결'
    latest_episode INT NOT NULL DEFAULT 1,  -- 현재 올라온 최신 화수 (일 1회 배치로 업데이트)
    free_episode_count INT DEFAULT 0,       -- 무료 열람 가능 회차 수
    last_updated_at DATE DEFAULT CURRENT_DATE,
    UNIQUE(webtoon_id, platform)
);

-- 3. 초디테일 검색 태그 마스터 & 매핑 테이블
CREATE TABLE tags (
    id SERIAL PRIMARY KEY,
    name VARCHAR(50) UNIQUE NOT NULL,       -- 예: '회귀', '먼치킨', '후회남', '두뇌싸움', '계약결혼'
    category VARCHAR(30) NOT NULL           -- '장르', '클리셰/소재', '분위기'
);

CREATE TABLE webtoon_tags (
    webtoon_id BIGINT NOT NULL REFERENCES webtoons(id) ON DELETE CASCADE,
    tag_id INT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (webtoon_id, tag_id)
);

-- 4. 1번 기능: 통합 별점 & 클린 한줄평 테이블
CREATE TABLE reviews (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL,
    user_nickname VARCHAR(50) NOT NULL,
    webtoon_id BIGINT NOT NULL REFERENCES webtoons(id) ON DELETE CASCADE,
    rating NUMERIC(2, 1) NOT NULL CHECK (rating >= 0.5 AND rating <= 5.0),
    comment TEXT NOT NULL,
    is_spoiler BOOLEAN DEFAULT FALSE,       -- 스포일러 체크 시 UI에서 블러 처리
    like_count INT DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. 2번 기능(확장): 내 서재 & 안 본 회차 알림 관리 테이블
CREATE TABLE user_library (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL,
    webtoon_id BIGINT NOT NULL REFERENCES webtoons(id) ON DELETE CASCADE,
    preferred_platform VARCHAR(30),         -- 유저가 주로 보는 플랫폼 ('NAVER', 'KAKAO_PAGE' 등)
    watch_status VARCHAR(20) NOT NULL,      -- 'READING'(보는중), 'WISH'(보고싶어요), 'DONE'(정주행완료)
    last_read_episode INT DEFAULT 0,        -- 유저가 마지막으로 읽은 화수 (webtoon_platforms.latest_episode와 비교해 알림 생성)
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, webtoon_id)
);

-- 검색 성능 최적화를 위한 인덱스
CREATE INDEX idx_webtoon_platforms_platform ON webtoon_platforms(platform);
CREATE INDEX idx_webtoon_tags_tag_id ON webtoon_tags(tag_id);
CREATE INDEX idx_user_library_user ON user_library(user_id, watch_status);

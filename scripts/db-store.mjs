import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const REPORT_BLIND_THRESHOLD = 3;

export function createCommunityDatabase(rootDir) {
  const dataDir = path.join(rootDir, 'data');
  mkdirSync(dataDir, { recursive: true });

  const dbPath = path.join(dataDir, 'toonindex.sqlite');
  const legacyJsonPath = path.join(dataDir, 'community-store.json');

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS custom_reviews (
      id INTEGER PRIMARY KEY,
      user_nickname TEXT NOT NULL,
      webtoon_id INTEGER NOT NULL,
      rating REAL NOT NULL,
      comment TEXT NOT NULL,
      is_spoiler INTEGER NOT NULL DEFAULT 0,
      like_count INTEGER NOT NULL DEFAULT 1,
      report_count INTEGER NOT NULL DEFAULT 0,
      is_blinded INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      author_token TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_custom_reviews_webtoon
      ON custom_reviews(webtoon_id);

    CREATE TABLE IF NOT EXISTS review_reports (
      review_id INTEGER NOT NULL,
      reporter_hash TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (review_id, reporter_hash)
    );

    CREATE TABLE IF NOT EXISTS like_deltas (
      review_id INTEGER PRIMARY KEY,
      delta INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS custom_tags (
      webtoon_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (webtoon_id, tag_id)
    );

    CREATE TABLE IF NOT EXISTS library_backups (
      code TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS outlink_clicks (
      webtoon_id INTEGER NOT NULL,
      platform TEXT NOT NULL,
      clicks INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (webtoon_id, platform)
    );
  `);

  // 기존 community-store.json 데이터가 있을 경우 최초 1회 자동 이관
  try {
    const rowCount = db.prepare('SELECT COUNT(*) AS cnt FROM custom_reviews').get()?.cnt || 0;
    const backupCount = db.prepare('SELECT COUNT(*) AS cnt FROM library_backups').get()?.cnt || 0;
    if (rowCount === 0 && backupCount === 0 && existsSync(legacyJsonPath)) {
      const legacy = JSON.parse(readFileSync(legacyJsonPath, 'utf8'));
      const insertReview = db.prepare(`
        INSERT OR IGNORE INTO custom_reviews
          (id, user_nickname, webtoon_id, rating, comment, is_spoiler, like_count, created_at, author_token)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of legacy.custom_reviews || []) {
        insertReview.run(
          Number(r.id) || Date.now(),
          String(r.user_nickname || '익명'),
          Number(r.webtoon_id),
          Number(r.rating) || 5.0,
          String(r.comment || ''),
          r.is_spoiler ? 1 : 0,
          Number(r.like_count) || 1,
          String(r.created_at || new Date().toISOString().slice(0, 10)),
          String(r.author_token || crypto.randomBytes(16).toString('hex'))
        );
      }

      const upsertLike = db.prepare(`
        INSERT OR REPLACE INTO like_deltas (review_id, delta) VALUES (?, ?)
      `);
      for (const [revId, delta] of Object.entries(legacy.like_deltas || {})) {
        upsertLike.run(Number(revId), Number(delta) || 0);
      }

      const insertTag = db.prepare(`
        INSERT OR IGNORE INTO custom_tags (webtoon_id, tag_id) VALUES (?, ?)
      `);
      for (const t of legacy.custom_tags || []) {
        if (t.webtoon_id && t.tag_id) {
          insertTag.run(Number(t.webtoon_id), Number(t.tag_id));
        }
      }

      const insertBackup = db.prepare(`
        INSERT OR REPLACE INTO library_backups (code, payload_json, updated_at)
        VALUES (?, ?, ?)
      `);
      for (const [code, entry] of Object.entries(legacy.library_backups || {})) {
        insertBackup.run(
          code,
          JSON.stringify(entry.user_library || []),
          String(entry.updated_at || new Date().toISOString())
        );
      }
    }
  } catch {
    // ignore legacy migration error
  }

  const stmtListReviews = db.prepare(`
    SELECT id, user_nickname, webtoon_id, rating, comment, is_spoiler,
           like_count, report_count, is_blinded, created_at
    FROM custom_reviews
    ORDER BY id DESC
    LIMIT 1000
  `);
  const stmtGetReviewAuth = db.prepare(`
    SELECT id, author_token, report_count, is_blinded FROM custom_reviews WHERE id = ?
  `);
  const stmtInsertReview = db.prepare(`
    INSERT INTO custom_reviews
      (id, user_nickname, webtoon_id, rating, comment, is_spoiler, like_count, created_at, author_token)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  const stmtDeleteReview = db.prepare(`DELETE FROM custom_reviews WHERE id = ?`);
  const stmtDeleteReviewReports = db.prepare(`DELETE FROM review_reports WHERE review_id = ?`);
  const stmtUpdateCustomLike = db.prepare(`
    UPDATE custom_reviews SET like_count = MAX(0, like_count + ?) WHERE id = ?
  `);
  const stmtGetLikeDeltas = db.prepare(`SELECT review_id, delta FROM like_deltas`);
  const stmtUpsertLikeDelta = db.prepare(`
    INSERT INTO like_deltas (review_id, delta) VALUES (?, ?)
    ON CONFLICT(review_id) DO UPDATE SET delta = like_deltas.delta + excluded.delta
  `);
  const stmtGetCustomTags = db.prepare(`SELECT webtoon_id, tag_id FROM custom_tags`);
  const stmtHasCustomTag = db.prepare(`
    SELECT 1 FROM custom_tags WHERE webtoon_id = ? AND tag_id = ?
  `);
  const stmtInsertCustomTag = db.prepare(`
    INSERT INTO custom_tags (webtoon_id, tag_id) VALUES (?, ?)
  `);
  const stmtDeleteCustomTag = db.prepare(`
    DELETE FROM custom_tags WHERE webtoon_id = ? AND tag_id = ?
  `);
  const stmtInsertReport = db.prepare(`
    INSERT OR IGNORE INTO review_reports (review_id, reporter_hash, reason, created_at)
    VALUES (?, ?, ?, ?)
  `);
  const stmtCountReports = db.prepare(`
    SELECT COUNT(*) AS cnt FROM review_reports WHERE review_id = ?
  `);
  const stmtUpdateReviewReportState = db.prepare(`
    UPDATE custom_reviews SET report_count = ?, is_blinded = ? WHERE id = ?
  `);
  const stmtGetBackup = db.prepare(`
    SELECT code, payload_json, updated_at FROM library_backups WHERE code = ?
  `);
  const stmtUpsertBackup = db.prepare(`
    INSERT INTO library_backups (code, payload_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);
  const stmtTrackOutlink = db.prepare(`
    INSERT INTO outlink_clicks (webtoon_id, platform, clicks, updated_at)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(webtoon_id, platform) DO UPDATE SET
      clicks = outlink_clicks.clicks + 1,
      updated_at = excluded.updated_at
  `);
  const stmtTopOutlinks = db.prepare(`
    SELECT webtoon_id, platform, clicks, updated_at
    FROM outlink_clicks
    ORDER BY clicks DESC
    LIMIT 30
  `);

  function mapPublicReview(row) {
    const blinded = Boolean(row.is_blinded);
    return {
      id: row.id,
      user_nickname: blinded ? '블라인드' : row.user_nickname,
      webtoon_id: row.webtoon_id,
      rating: row.rating,
      comment: blinded
        ? '다수의 신고가 접수되어 자동 블라인드 처리된 한줄평입니다.'
        : row.comment,
      is_spoiler: Boolean(row.is_spoiler),
      is_custom: true,
      is_blinded: blinded,
      report_count: row.report_count || 0,
      like_count: row.like_count || 0,
      created_at: row.created_at
    };
  }

  return {
    getCommunitySnapshot() {
      const reviews = stmtListReviews.all().map(mapPublicReview);
      const likeRows = stmtGetLikeDeltas.all();
      const like_deltas = {};
      for (const r of likeRows) {
        like_deltas[r.review_id] = r.delta;
      }
      const custom_tags = stmtGetCustomTags.all();
      return { custom_reviews: reviews, like_deltas, custom_tags };
    },

    createReview({ user_nickname, webtoon_id, rating, comment, is_spoiler }) {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      const author_token = crypto.randomBytes(16).toString('hex');
      const created_at = new Date().toISOString().slice(0, 10);
      stmtInsertReview.run(
        id,
        user_nickname,
        webtoon_id,
        rating,
        comment,
        is_spoiler ? 1 : 0,
        created_at,
        author_token
      );
      return {
        review: {
          id,
          user_nickname,
          webtoon_id,
          rating,
          comment,
          is_spoiler: Boolean(is_spoiler),
          is_custom: true,
          is_blinded: false,
          report_count: 0,
          like_count: 1,
          created_at
        },
        author_token
      };
    },

    deleteReview(reviewId, suppliedToken, isAdmin = false) {
      const target = stmtGetReviewAuth.get(reviewId);
      if (!target) return { status: 404, error: '삭제할 한줄평을 찾을 수 없습니다.' };
      if (!isAdmin) {
        if (!suppliedToken || target.author_token !== suppliedToken) {
          return { status: 403, error: '본인이 작성한 한줄평만 삭제할 수 있습니다.' };
        }
      }
      stmtDeleteReview.run(reviewId);
      stmtDeleteReviewReports.run(reviewId);
      return { status: 200 };
    },

    reportReview(reviewId, reporterIp, reason) {
      const target = stmtGetReviewAuth.get(reviewId);
      if (!target) return { status: 404, error: '대상 한줄평을 찾을 수 없습니다.' };

      const reporterHash = crypto
        .createHash('sha256')
        .update(`toonindex-report:${reporterIp}`)
        .digest('hex')
        .slice(0, 24);

      const res = stmtInsertReport.run(
        reviewId,
        reporterHash,
        String(reason || '부적절한 내용').slice(0, 80),
        new Date().toISOString()
      );

      if (res.changes === 0) {
        return { status: 409, error: '이미 신고 접수된 한줄평입니다.' };
      }

      const count = stmtCountReports.get(reviewId)?.cnt || 1;
      const isBlinded = count >= REPORT_BLIND_THRESHOLD ? 1 : target.is_blinded ? 1 : 0;
      stmtUpdateReviewReportState.run(count, isBlinded, reviewId);

      return {
        status: 200,
        report_count: count,
        is_blinded: Boolean(isBlinded)
      };
    },

    toggleReviewLike(reviewId, delta) {
      const step = delta >= 0 ? 1 : -1;
      const target = stmtGetReviewAuth.get(reviewId);
      if (target) {
        stmtUpdateCustomLike.run(step, reviewId);
      } else {
        stmtUpsertLikeDelta.run(reviewId, step);
      }
    },

    toggleTagVote(webtoonId, tagId) {
      const exists = stmtHasCustomTag.get(webtoonId, tagId);
      if (exists) {
        stmtDeleteCustomTag.run(webtoonId, tagId);
        return false;
      }
      stmtInsertCustomTag.run(webtoonId, tagId);
      return true;
    },

    saveLibraryBackup(requestedCode, userLibrary) {
      let code = '';
      if (/^TK-[A-Z0-9]{4,10}$/.test(requestedCode) && stmtGetBackup.get(requestedCode)) {
        code = requestedCode;
      } else {
        for (let i = 0; i < 10; i++) {
          const candidate = `TK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          if (!stmtGetBackup.get(candidate)) {
            code = candidate;
            break;
          }
        }
        if (!code) {
          code = `TK-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
        }
      }

      const updated_at = new Date().toISOString();
      stmtUpsertBackup.run(code, JSON.stringify(userLibrary), updated_at);
      return { code, updated_at, count: userLibrary.length };
    },

    getLibraryBackup(code) {
      const row = stmtGetBackup.get(code);
      if (!row) return null;
      try {
        return {
          code: row.code,
          user_library: JSON.parse(row.payload_json),
          updated_at: row.updated_at
        };
      } catch {
        return null;
      }
    },

    trackOutlinkClick(webtoonId, platform) {
      stmtTrackOutlink.run(webtoonId, platform, new Date().toISOString());
    },

    getTopOutlinkStats() {
      return stmtTopOutlinks.all();
    }
  };
}

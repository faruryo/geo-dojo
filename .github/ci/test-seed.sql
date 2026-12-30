-- Deterministic offline municipality_master fixture for CI db-test job.
-- Avoids calling the external e-Stat API (E_STAT_APP_ID / api.e-stat.go.jp)
-- while satisfying all 5 dashboard DB integration test suites:
--   - Nagoya City wards in Aichi Prefecture spanning multiple difficulty tiers
--     (bc-difficulty-progress.test.ts)
--   - Tokyo special ward 13101 (千代田区) to verify Tokyo 23-ward exclusion
--   - Representative rows across all 4 difficulty tiers (easy/medium/hard/expert)
--     so getMasterPoolSize('all') > 0 (summary.test.ts)
--   - Does NOT insert synthetic test codes (T01/T02/T03/ZK001/ZK-NOPE) expected
--     to be absent by queries-parity.test.ts and kana-propagation.test.ts.

INSERT INTO municipality_master (
  code,
  name,
  prefecture,
  region,
  population,
  population_year,
  difficulty,
  kana
)
VALUES
  -- 名古屋市の区（複数難易度に跨る政令市テスト用）
  ('23101', '名古屋市', '愛知県', '中部', 166500, 2020, 'easy',   'なごやし'),
  ('23102', '名古屋市', '愛知県', '中部',  84900, 2020, 'medium', 'なごやし'),
  ('23103', '名古屋市', '愛知県', '中部', 165200, 2020, 'easy',   'なごやし'),
  ('23104', '名古屋市', '愛知県', '中部',  96400, 2020, 'medium', 'なごやし'),
  -- 東京23区（Mode A/B/C 除外検証用）
  ('13101', '千代田区', '東京都', '関東',  66680, 2020, 'medium', 'ちよだく'),
  -- 各難易度のサンプル行（easy / medium / hard / expert を網羅）
  ('01101', '札幌市',   '北海道', '北海道', 248680, 2020, 'easy',   'さっぽろし'),
  ('23201', '豊橋市',   '愛知県', '中部',   371920, 2020, 'easy',   'とよはしし'),
  ('23206', '春日井市', '愛知県', '中部',   308681, 2020, 'easy',   'かすがいし'),
  ('23212', '常滑市',   '愛知県', '中部',    58710, 2020, 'medium', 'とこなめし'),
  ('20382', '高森町',   '長野県', '中部',    12811, 2020, 'hard',   'たかもりまち'),
  ('20403', '原村',     '長野県', '中部',     7731, 2020, 'expert', 'はらむら')
ON CONFLICT (code) DO NOTHING;

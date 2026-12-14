-- Forward reconciliation migration for production drift:
-- 1. Re-run idempotent same-name municipality cleanup (previously skipped due to backdated 0003 timestamp)
-- 2. Ensure answer_time_ms exists on municipality_quiz_results (previously skipped due to backdated 0004 timestamp)
-- 3. Consolidate RLS policies on municipality_quiz_results (drop duplicate mqr_own, scope to authenticated with (select auth.uid()))
-- 4. Update RLS policy on srs_records (scope to authenticated with (select auth.uid()))
-- 5. Revoke EXECUTE on public.rls_auto_enable() from PUBLIC, anon, authenticated when present
-- 6. Drop orphaned legacy tables (ai_candidates, annotations, cards)

DELETE FROM "municipality_quiz_results"
USING "municipality_master"
WHERE "municipality_quiz_results"."municipality_code" = "municipality_master"."code"
  AND "municipality_quiz_results"."mode" IN ('A', 'B', 'C')
  AND (REGEXP_REPLACE("municipality_master"."name", '[市区町村]$', '') = REGEXP_REPLACE("municipality_master"."prefecture", '[都道府県]$', ''));--> statement-breakpoint

DELETE FROM "srs_records"
USING "municipality_master"
WHERE "srs_records"."municipality_code" = "municipality_master"."code"
  AND "srs_records"."mode" IN ('A', 'B', 'C')
  AND (REGEXP_REPLACE("municipality_master"."name", '[市区町村]$', '') = REGEXP_REPLACE("municipality_master"."prefecture", '[都道府県]$', ''));--> statement-breakpoint

ALTER TABLE "municipality_quiz_results" ADD COLUMN IF NOT EXISTS "answer_time_ms" integer;--> statement-breakpoint

ALTER TABLE "municipality_quiz_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "mqr_own" ON "municipality_quiz_results";--> statement-breakpoint
DROP POLICY IF EXISTS "Users can manage own quiz_results" ON "municipality_quiz_results";--> statement-breakpoint
CREATE POLICY "Users can manage own quiz_results"
  ON "municipality_quiz_results"
  FOR ALL
  TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));--> statement-breakpoint

ALTER TABLE "srs_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "Users can manage own srs_records" ON "srs_records";--> statement-breakpoint
CREATE POLICY "Users can manage own srs_records"
  ON "srs_records"
  FOR ALL
  TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));--> statement-breakpoint

DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END
$$;--> statement-breakpoint

DROP TABLE IF EXISTS "public"."annotations" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "public"."ai_candidates" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "public"."cards" CASCADE;

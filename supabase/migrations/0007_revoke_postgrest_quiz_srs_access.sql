-- Revoke direct PostgREST access on user-owned quiz and SRS tables so all reads and
-- writes pass exclusively through Next.js Server Actions and Drizzle ORM (DATABASE_URL).
-- Also add defense-in-depth CHECK constraints on mode, status, and answer_time_ms.
-- All statements are idempotent so re-applying migrations succeeds safely.

-- 1. Keep Row Level Security enabled and drop permissive FOR ALL policies
ALTER TABLE "municipality_quiz_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "Users can manage own quiz_results" ON "municipality_quiz_results";--> statement-breakpoint
DROP POLICY IF EXISTS "mqr_own" ON "municipality_quiz_results";--> statement-breakpoint

ALTER TABLE "srs_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "Users can manage own srs_records" ON "srs_records";--> statement-breakpoint

-- 2. Revoke all table privileges from PUBLIC, anon, and authenticated
REVOKE ALL ON TABLE "public"."municipality_quiz_results" FROM PUBLIC, anon, authenticated;--> statement-breakpoint
REVOKE ALL ON TABLE "public"."srs_records" FROM PUBLIC, anon, authenticated;--> statement-breakpoint

-- 3. Defense-in-depth CHECK constraints on municipality_quiz_results
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mqr_mode_check'
      AND conrelid = 'public.municipality_quiz_results'::regclass
  ) THEN
    ALTER TABLE "public"."municipality_quiz_results"
      ADD CONSTRAINT "mqr_mode_check" CHECK ("mode" IN ('A', 'B', 'C', 'D'));
  END IF;
END
$$;--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mqr_answer_time_ms_check'
      AND conrelid = 'public.municipality_quiz_results'::regclass
  ) THEN
    ALTER TABLE "public"."municipality_quiz_results"
      ADD CONSTRAINT "mqr_answer_time_ms_check" CHECK ("answer_time_ms" IS NULL OR "answer_time_ms" >= 0);
  END IF;
END
$$;--> statement-breakpoint

-- 4. Defense-in-depth CHECK constraints on srs_records
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'srs_mode_check'
      AND conrelid = 'public.srs_records'::regclass
  ) THEN
    ALTER TABLE "public"."srs_records"
      ADD CONSTRAINT "srs_mode_check" CHECK ("mode" IN ('A', 'B', 'C', 'D'));
  END IF;
END
$$;--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'srs_status_check'
      AND conrelid = 'public.srs_records'::regclass
  ) THEN
    ALTER TABLE "public"."srs_records"
      ADD CONSTRAINT "srs_status_check" CHECK ("status" IN ('reviewing', 'graduated'));
  END IF;
END
$$;

-- Custom migration (drizzle-kit generate --custom), AIV-P1-190: publishes the next catalogue version, a copy of the
-- latest published one with the code anchors of "Test automation design" on the qa_test_automation job type. Published
-- versions never change (ADR-013 point 4), so the anchors arrive as a new version, built as a draft and then published.
-- The anchors feed none of the AI calls the catalogue eval covers (detectDomain, draftCompetencies), so no eval gates it.
-- An open draft would publish later under a lower number, hidden behind this version, so the migration stops instead:
-- publish or discard the draft first, then deploy again. Like the version 1 seed (0017), it writes no platform audit
-- row; the version row itself records system:seed and the reason.
DO $$
DECLARE
  latest integer;
  anchored integer;
  tbl text;
  cols text;
BEGIN
  IF EXISTS (SELECT 1 FROM "jobs"."catalogue_version" WHERE status = 'draft') THEN
    RAISE EXCEPTION 'AIV-P1-190: publish or discard the open catalogue draft before this migration runs.';
  END IF;
  SELECT max(version) INTO latest FROM "jobs"."catalogue_version";
  INSERT INTO "jobs"."catalogue_version" ("version", "status", "created_by", "created_at")
  VALUES (latest + 1, 'draft', 'system:seed', now());
  -- Parents before children (foreign keys); every column but version, as a draft copies them.
  FOREACH tbl IN ARRAY ARRAY['catalogue_job_type', 'catalogue_region', 'catalogue_pack', 'catalogue_pack_competency',
      'catalogue_regional_hint'] LOOP
    SELECT string_agg(quote_ident(column_name), ', ') INTO cols FROM information_schema.columns
      WHERE table_schema = 'jobs' AND table_name = tbl AND column_name <> 'version';
    EXECUTE format('INSERT INTO jobs.%I (version, %s) SELECT $1, %s FROM jobs.%I WHERE version = $2', tbl, cols, cols, tbl)
      USING latest + 1, latest;
  END LOOP;
  UPDATE "jobs"."catalogue_job_type" SET "code_anchors" = jsonb_build_object('Test automation design', '{
    "1": [
      "Tests only check that a page loads or a call returns",
      "fixed sleeps instead of waits on a condition",
      "tests depend on each other''s order or shared state"
    ],
    "3": [
      "Assertions on behaviour (what the user sees or the API returns), not only presence",
      "each test sets up its own data in code and runs alone",
      "waits on conditions, no fixed sleeps",
      "runs in CI"
    ],
    "5": [
      "Edge and failure cases covered (invalid input, timeouts, error responses)",
      "clear structure (page objects, fixtures or helpers shared across specs)",
      "stable in CI over its history",
      "the suite catches deliberately introduced bugs (shown by mutation testing)"
    ]
  }'::jsonb)
  WHERE version = latest + 1 AND key = 'qa_test_automation' AND NOT retired
    AND 'Test automation design' = ANY (starter_competencies);
  -- Anchors on a name that is not a starter would make every later publish refuse (validCodeAnchors).
  GET DIAGNOSTICS anchored = ROW_COUNT;
  IF anchored <> 1 THEN
    RAISE EXCEPTION 'AIV-P1-190: qa_test_automation has no "Test automation design" starter in catalogue version %.', latest;
  END IF;
  -- PENDING the owner's written sign-off on #740: before merge, this reason becomes "Code anchors for Test automation
  -- design, signed off by the owner on <date>". The pull request must not merge before then.
  UPDATE "jobs"."catalogue_version"
  SET status = 'published', published_by = 'system:seed', published_at = now(),
    reason = 'Code anchors for Test automation design (AIV-P1-190), awaiting the owner''s written sign-off on #740'
  WHERE version = latest + 1;
END $$;

ALTER TABLE "approvals" ALTER COLUMN "effect_summary" SET DATA TYPE jsonb USING jsonb_build_object('en', "effect_summary", 'ar', "effect_summary");

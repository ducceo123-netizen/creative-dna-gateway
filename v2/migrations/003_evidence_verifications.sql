-- Explicit ADMIN migration for the separately authorized isolated V2 project only.
-- Adds immutable technical records; no image bytes, source URLs, or visual claims.
-- Run after 001. This file is never applied by application startup.
DO $$ BEGIN
  IF to_regclass('uid_brands_v2.jobs') IS NULL OR to_regclass('uid_brands_v2.store_usage') IS NULL
     OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f'))
     OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='uid_task_private') THEN
    RAISE EXCEPTION 'Evidence verification requires the existing isolated V2 database';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='uid_brands_v2_app')
     OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname='uid_brands_v2_app' AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
     OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='uid_brands_v2_app') THEN
    RAISE EXCEPTION 'Evidence verification requires the restricted V2 runtime role';
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS uid_brands_v2.evidence_verifications(
  job text NOT NULL REFERENCES uid_brands_v2.jobs(id) ON DELETE CASCADE,
  hash text NOT NULL CHECK(hash ~ '^[a-f0-9]{64}$'),
  document text NOT NULL,
  PRIMARY KEY(job,hash)
);
ALTER TABLE uid_brands_v2.evidence_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE uid_brands_v2.evidence_verifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_owner ON uid_brands_v2.evidence_verifications;
CREATE POLICY job_owner ON uid_brands_v2.evidence_verifications TO uid_brands_v2_app
  USING (EXISTS (SELECT 1 FROM uid_brands_v2.jobs j WHERE j.id=job AND j.owner=current_setting('uid_brands_v2.owner',true) AND j.expires>floor(extract(epoch FROM clock_timestamp())*1000)))
  WITH CHECK (EXISTS (SELECT 1 FROM uid_brands_v2.jobs j WHERE j.id=job AND j.owner=current_setting('uid_brands_v2.owner',true) AND j.expires>floor(extract(epoch FROM clock_timestamp())*1000)));
REVOKE ALL ON uid_brands_v2.evidence_verifications FROM PUBLIC,uid_brands_v2_app;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON uid_brands_v2.evidence_verifications FROM %I',r);
    END IF;
  END LOOP;
END $$;
GRANT SELECT,INSERT ON uid_brands_v2.evidence_verifications TO uid_brands_v2_app;

-- Preserve the only fixed, cross-owner cleanup operation and its quota lock.
CREATE OR REPLACE FUNCTION uid_brands_v2.prune_expired() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,uid_brands_v2 SET row_security=off AS $$
DECLARE cutoff bigint := floor(extract(epoch FROM clock_timestamp())*1000); removed integer; freed bigint;
BEGIN
  PERFORM 1 FROM uid_brands_v2.store_usage WHERE singleton FOR UPDATE;
  SELECT coalesce(sum(octet_length(j.document)),0)
    +coalesce((SELECT sum(octet_length(h.document)) FROM uid_brands_v2.history h JOIN uid_brands_v2.jobs j ON j.id=h.job WHERE j.expires<=cutoff),0)
    +coalesce((SELECT sum(octet_length(r.document)) FROM uid_brands_v2.receipts r JOIN uid_brands_v2.jobs j ON j.id=r.job WHERE j.expires<=cutoff),0)
    +coalesce((SELECT sum(octet_length(a.bytes)) FROM uid_brands_v2.artifacts a JOIN uid_brands_v2.jobs j ON j.id=a.job WHERE j.expires<=cutoff),0)
    +coalesce((SELECT sum(octet_length(e.document)) FROM uid_brands_v2.evidence_verifications e JOIN uid_brands_v2.jobs j ON j.id=e.job WHERE j.expires<=cutoff),0)
    +coalesce((SELECT sum(octet_length(t.event)) FROM uid_brands_v2.telemetry t JOIN uid_brands_v2.jobs j ON j.id=t.job WHERE j.expires<=cutoff),0)
    INTO freed FROM uid_brands_v2.jobs j WHERE j.expires<=cutoff;
  DELETE FROM uid_brands_v2.jobs WHERE expires<=cutoff;
  GET DIAGNOSTICS removed = ROW_COUNT;
  UPDATE uid_brands_v2.store_usage SET bytes=bytes-freed WHERE singleton;
  RETURN removed;
END $$;
REVOKE ALL ON FUNCTION uid_brands_v2.prune_expired() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION uid_brands_v2.prune_expired() FROM %I',r);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION uid_brands_v2.prune_expired() TO uid_brands_v2_app;

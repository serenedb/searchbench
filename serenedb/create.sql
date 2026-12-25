-- Out-of-order insert: cuts memory on the large loads.
SET preserve_insertion_order = false;

-- otel_logs_idx may be a TABLE or an INDEX; IF EXISTS does not cover the
-- wrong-kind case, so let the inapplicable DROP fail.
\set ON_ERROR_STOP off
DROP INDEX IF EXISTS otel_logs_idx;
DROP TABLE IF EXISTS otel_logs_idx;
DROP VIEW IF EXISTS otel_logs CASCADE;
\set ON_ERROR_STOP on

DROP TEXT SEARCH DICTIONARY IF EXISTS en;

-- Engine-side tokenizer, applied at index AND query time. Query-side analysis
-- is required for correctness: without it, conjoined multi-term predicates lose
-- rows ('connmmm cannection' matches levenshtein+starts_with via two different
-- tokens and must still count once).
-- frequency + norm: BM25 scoring (top_k); position: phrase queries, enlarges the index.
CREATE TEXT SEARCH DICTIONARY en AS split_by_non_alpha(case := 'lower') WITH (frequency, norm, position);

-- Ingest source only; queries read otel_logs_idx.
CREATE VIEW otel_logs AS
SELECT
    "Timestamp" as Timestamp,
    "TraceId" as TraceId,
    "SpanId" as SpanId,
    "TraceFlags" as TraceFlags,
    "SeverityText" as SeverityText,
    "SeverityNumber"::INTEGER as SeverityNumber,
    "ServiceName" as ServiceName,
    "Body" as Body,
    "ResourceSchemaUrl" as ResourceSchemaUrl,
    "ResourceAttributes" as ResourceAttributes,
    "ScopeSchemaUrl" as ScopeSchemaUrl,
    "ScopeName" as ScopeName,
    "ScopeVersion" as ScopeVersion,
    "ScopeAttributes" as ScopeAttributes,
    "LogAttributes" as LogAttributes
FROM read_parquet(:'parquet_glob');

CREATE TABLE otel_logs_idx
WITH (
    compaction_interval = 5000,
    optimize_top_k = 'bm25(1.2, 0.75)'
) AS
SELECT * FROM otel_logs WHERE false;

CREATE INDEX otel_logs_search_inv ON otel_logs_idx USING inverted(
    Body en
);

INSERT INTO otel_logs_idx SELECT * FROM otel_logs;

VACUUM (FLUSH_TABLE) otel_logs_idx;

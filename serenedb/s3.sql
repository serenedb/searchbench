-- s3 storage: the store's keys as a persistent secret scoped to the bucket
-- prefix the driver gave this engine, and a tablespace there for create.sql.
-- Keys come from the environment, so they appear on no command line.
\getenv key_id SEARCHBENCH_S3_ACCESS_KEY_ID
\getenv secret SEARCHBENCH_S3_SECRET_ACCESS_KEY
\getenv region SEARCHBENCH_S3_REGION
\getenv url_style SEARCHBENCH_S3_URL_STYLE

CREATE OR REPLACE PERSISTENT SECRET searchbench_s3 (
    TYPE S3,
    KEY_ID :'key_id',
    SECRET :'secret',
    REGION :'region',
    ENDPOINT :'endpoint',
    URL_STYLE :'url_style',
    USE_SSL :use_ssl,
    SCOPE :'location'
);

CREATE TABLESPACE searchbench_s3 LOCATION :'location';

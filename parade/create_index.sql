CREATE INDEX otel_logs_idx ON otel_logs USING paradedb (
    id,
    timestamp,
    (trace_id::pdb.literal),
    (severity_text::pdb.literal),
    severity_number,
    (service_name::pdb.literal),
    (body::pdb.simple('pnorms=true')),
    (scope_name::pdb.literal)
);

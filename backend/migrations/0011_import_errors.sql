CREATE TABLE import_errors (
    job_id BIGINT UNSIGNED NOT NULL,
    record_ordinal INT UNSIGNED NOT NULL,
    source_record_id VARCHAR(64) NULL,
    error_code VARCHAR(64) NOT NULL,
    message VARCHAR(255) NOT NULL,
    PRIMARY KEY (job_id, record_ordinal),
    CONSTRAINT fk_import_errors_job FOREIGN KEY (job_id) REFERENCES import_jobs (job_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

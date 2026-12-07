CREATE TABLE import_attempts (
    job_id BIGINT UNSIGNED NOT NULL,
    attempt_number INT UNSIGNED NOT NULL,
    started_at DATETIME(6) NOT NULL,
    finished_at DATETIME(6) NULL,
    outcome ENUM('running', 'succeeded', 'retry', 'failed', 'interrupted') NOT NULL DEFAULT 'running',
    error_code VARCHAR(64) NULL,
    PRIMARY KEY (job_id, attempt_number),
    CONSTRAINT fk_import_attempts_job FOREIGN KEY (job_id) REFERENCES import_jobs (job_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

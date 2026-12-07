CREATE TABLE match_runs (
    run_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    requested_by BIGINT UNSIGNED NOT NULL,
    status ENUM('queued', 'running', 'succeeded', 'failed') NOT NULL DEFAULT 'queued',
    claim_token CHAR(36) NULL,
    lease_until DATETIME(6) NULL,
    active_slot TINYINT GENERATED ALWAYS AS (IF(status IN ('queued', 'running'), 1, NULL)) VIRTUAL,
    source_cutoff VARCHAR(64) NULL,
    last_anchor VARCHAR(64) NOT NULL DEFAULT '',
    last_partner VARCHAR(64) NOT NULL DEFAULT '',
    compared BIGINT UNSIGNED NOT NULL DEFAULT 0,
    eligible BIGINT UNSIGNED NOT NULL DEFAULT 0,
    failure_code VARCHAR(64) NULL,
    requested_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    started_at DATETIME(6) NULL,
    finished_at DATETIME(6) NULL,
    UNIQUE KEY uq_match_active_run (active_slot),
    CONSTRAINT fk_match_run_actor FOREIGN KEY (requested_by) REFERENCES accounts (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

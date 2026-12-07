CREATE TABLE refresh_queue (
    work_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    kind ENUM('facility_day', 'patient') NOT NULL,
    entity_id VARCHAR(64) NOT NULL,
    clinical_date DATE NOT NULL,
    available_at DATETIME(6) NULL,
    attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    failure_code VARCHAR(64) NULL,
    UNIQUE KEY uq_refresh_key (kind, entity_id, clinical_date),
    KEY ix_refresh_ready (available_at, work_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

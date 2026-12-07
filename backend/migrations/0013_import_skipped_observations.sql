CREATE TABLE import_skipped_observations (
    job_id BIGINT UNSIGNED NOT NULL,
    observation_id VARCHAR(64) NOT NULL,
    PRIMARY KEY (job_id, observation_id),
    CONSTRAINT fk_skipped_observations_job FOREIGN KEY (job_id) REFERENCES import_jobs (job_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

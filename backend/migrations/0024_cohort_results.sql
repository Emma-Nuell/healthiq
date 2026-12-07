CREATE TABLE cohort_results (
    run_id BIGINT UNSIGNED NOT NULL,
    patient_id BIGINT UNSIGNED NOT NULL,
    first_name VARCHAR(255) NULL,
    last_name VARCHAR(255) NULL,
    date_of_birth DATE NULL,
    PRIMARY KEY (run_id, patient_id),
    CONSTRAINT fk_cohort_result_run FOREIGN KEY (run_id) REFERENCES cohort_runs (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

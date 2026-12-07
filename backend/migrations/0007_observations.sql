CREATE TABLE observations (
    observation_id VARCHAR(64) NOT NULL PRIMARY KEY,
    encounter_id VARCHAR(64) NOT NULL,
    test_code VARCHAR(32) NOT NULL,
    value_numeric DOUBLE NOT NULL,
    unit VARCHAR(32) NOT NULL,
    observed_at DATE NOT NULL,
    received_at DATE NULL,
    source_file_id BIGINT UNSIGNED NOT NULL,
    source_record_ordinal INT UNSIGNED NULL,
    KEY ix_observations_encounter_date (encounter_id, observed_at),
    CONSTRAINT fk_observations_encounter FOREIGN KEY (encounter_id)
        REFERENCES encounters (encounter_id),
    CONSTRAINT fk_observations_source_file FOREIGN KEY (source_file_id)
        REFERENCES source_files (source_file_id),
    CONSTRAINT chk_observations_source_ordinal CHECK (source_record_ordinal > 0),
    CONSTRAINT chk_observations_code_unit CHECK (
        (test_code = 'HBA1C' AND unit = '%')
        OR (test_code = 'HIV_VL' AND unit = 'copies/mL')
        OR (test_code = 'CREAT' AND unit = 'mg/dL')
        OR (test_code = 'HGB' AND unit = 'g/dL')
        OR (test_code = 'GLU_FAST' AND unit = 'mg/dL')
        OR (test_code = 'SYS_BP' AND unit = 'mmHg')
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

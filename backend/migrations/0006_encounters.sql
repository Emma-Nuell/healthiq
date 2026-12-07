CREATE TABLE encounters (
    encounter_id VARCHAR(64) NOT NULL PRIMARY KEY,
    patient_source_id VARCHAR(64) NOT NULL,
    encounter_at DATE NOT NULL,
    encounter_type VARCHAR(64) NOT NULL,
    received_at DATE NULL,
    source_file_id BIGINT UNSIGNED NOT NULL,
    source_record_ordinal INT UNSIGNED NULL,
    KEY ix_encounters_source_date (patient_source_id, encounter_at),
    CONSTRAINT fk_encounters_source_patient FOREIGN KEY (patient_source_id)
        REFERENCES source_patients (patient_source_id),
    CONSTRAINT fk_encounters_source_file FOREIGN KEY (source_file_id)
        REFERENCES source_files (source_file_id),
    CONSTRAINT chk_encounters_source_ordinal CHECK (source_record_ordinal > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

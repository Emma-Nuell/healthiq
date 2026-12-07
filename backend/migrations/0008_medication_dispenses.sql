CREATE TABLE medication_dispenses (
    dispense_id VARCHAR(64) NOT NULL PRIMARY KEY,
    patient_source_id VARCHAR(64) NOT NULL,
    facility_id VARCHAR(64) NOT NULL,
    medication_code VARCHAR(32) NOT NULL,
    dispense_date DATE NOT NULL,
    days_supply INT UNSIGNED NOT NULL,
    received_at DATE NULL,
    source_file_id BIGINT UNSIGNED NOT NULL,
    source_record_ordinal INT UNSIGNED NULL,
    KEY ix_dispenses_source_medication_date (patient_source_id, medication_code, dispense_date),
    CONSTRAINT fk_dispenses_source_patient FOREIGN KEY (patient_source_id)
        REFERENCES source_patients (patient_source_id),
    CONSTRAINT fk_dispenses_facility FOREIGN KEY (facility_id)
        REFERENCES facilities (facility_id),
    CONSTRAINT fk_dispenses_source_file FOREIGN KEY (source_file_id)
        REFERENCES source_files (source_file_id),
    CONSTRAINT chk_dispenses_source_ordinal CHECK (source_record_ordinal > 0),
    CONSTRAINT chk_dispenses_days_supply CHECK (days_supply > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

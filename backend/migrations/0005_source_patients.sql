CREATE TABLE source_patients (
    patient_source_id VARCHAR(64) NOT NULL PRIMARY KEY,
    facility_id VARCHAR(64) NOT NULL,
    local_patient_id VARCHAR(128) NOT NULL,
    patient_id BIGINT UNSIGNED NOT NULL,
    first_name VARCHAR(255) NULL,
    last_name VARCHAR(255) NULL,
    date_of_birth DATE NULL,
    sex VARCHAR(32) NULL,
    phone_token VARCHAR(128) NULL,
    source_created_at DATE NULL,
    source_file_id BIGINT UNSIGNED NOT NULL,
    source_record_ordinal INT UNSIGNED NULL,
    CONSTRAINT uq_source_patients_facility_local UNIQUE (facility_id, local_patient_id),
    CONSTRAINT fk_source_patients_facility FOREIGN KEY (facility_id)
        REFERENCES facilities (facility_id),
    CONSTRAINT fk_source_patients_patient FOREIGN KEY (patient_id)
        REFERENCES patients (patient_id),
    CONSTRAINT fk_source_patients_source_file FOREIGN KEY (source_file_id)
        REFERENCES source_files (source_file_id),
    CONSTRAINT chk_source_patients_source_ordinal CHECK (source_record_ordinal > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

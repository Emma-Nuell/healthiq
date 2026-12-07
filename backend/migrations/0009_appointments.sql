CREATE TABLE appointments (
    appointment_id VARCHAR(64) NOT NULL PRIMARY KEY,
    patient_source_id VARCHAR(64) NOT NULL,
    facility_id VARCHAR(64) NOT NULL,
    scheduled_at DATE NOT NULL,
    status VARCHAR(16) NOT NULL,
    completed_at DATE NULL,
    source_file_id BIGINT UNSIGNED NOT NULL,
    source_record_ordinal INT UNSIGNED NULL,
    KEY ix_appointments_source_date (patient_source_id, scheduled_at),
    CONSTRAINT fk_appointments_source_patient FOREIGN KEY (patient_source_id)
        REFERENCES source_patients (patient_source_id),
    CONSTRAINT fk_appointments_facility FOREIGN KEY (facility_id)
        REFERENCES facilities (facility_id),
    CONSTRAINT fk_appointments_source_file FOREIGN KEY (source_file_id)
        REFERENCES source_files (source_file_id),
    CONSTRAINT chk_appointments_source_ordinal CHECK (source_record_ordinal > 0),
    CONSTRAINT chk_appointments_status CHECK (
        status IN ('MISSED', 'COMPLETED', 'SCHEDULED', 'CANCELLED')
    ),
    CONSTRAINT chk_appointments_completion CHECK (
        completed_at IS NULL OR status = 'COMPLETED'
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

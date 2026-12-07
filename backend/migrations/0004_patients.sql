CREATE TABLE patients (
    patient_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    merged_into_patient_id BIGINT UNSIGNED NULL,
    CONSTRAINT fk_patients_merged_into FOREIGN KEY (merged_into_patient_id)
        REFERENCES patients (patient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

ALTER TABLE source_patients
    ADD COLUMN blocking_surname VARCHAR(255) GENERATED ALWAYS AS (NULLIF(LOWER(TRIM(last_name)), '')) VIRTUAL,
    ADD COLUMN blocking_birth_year SMALLINT UNSIGNED GENERATED ALWAYS AS (YEAR(date_of_birth)) VIRTUAL,
    ADD COLUMN blocking_contact VARCHAR(128) GENERATED ALWAYS AS (NULLIF(TRIM(phone_token), '')) VIRTUAL,
    ADD INDEX ix_patient_surname_year (blocking_surname, blocking_birth_year, patient_source_id),
    ADD INDEX ix_patient_contact (blocking_contact, patient_source_id);

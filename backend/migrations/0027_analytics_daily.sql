CREATE TABLE analytics_daily (
    facility_id VARCHAR(64) NOT NULL,
    clinical_date DATE NOT NULL,
    encounters BIGINT UNSIGNED NOT NULL,
    observations BIGINT UNSIGNED NOT NULL,
    appointments BIGINT UNSIGNED NOT NULL,
    missed_appointments BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (facility_id, clinical_date),
    KEY ix_analytics_daily_date (clinical_date, facility_id),
    CONSTRAINT fk_analytics_facility FOREIGN KEY (facility_id) REFERENCES facilities (facility_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

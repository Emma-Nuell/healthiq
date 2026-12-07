CREATE TABLE facilities (
    facility_id VARCHAR(64) NOT NULL PRIMARY KEY,
    facility_name VARCHAR(255) NOT NULL,
    region VARCHAR(128) NOT NULL,
    facility_type VARCHAR(64) NOT NULL,
    source_file_id BIGINT UNSIGNED NOT NULL,
    source_record_ordinal INT UNSIGNED NULL,
    CONSTRAINT fk_facilities_source_file FOREIGN KEY (source_file_id)
        REFERENCES source_files (source_file_id),
    CONSTRAINT chk_facilities_source_ordinal CHECK (source_record_ordinal > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

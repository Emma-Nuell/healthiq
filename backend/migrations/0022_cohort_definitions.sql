CREATE TABLE cohort_definitions (
    definition_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    owner_account_id BIGINT UNSIGNED NOT NULL,
    name VARCHAR(120) NOT NULL,
    expression JSON NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    KEY ix_cohort_definition_owner (owner_account_id, definition_id),
    CONSTRAINT fk_cohort_definition_owner FOREIGN KEY (owner_account_id) REFERENCES accounts (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

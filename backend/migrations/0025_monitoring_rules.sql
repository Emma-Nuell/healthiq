CREATE TABLE monitoring_rules (
    rule_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    test_code VARCHAR(32) NOT NULL,
    comparison ENUM('>=', '<=') NOT NULL,
    threshold DOUBLE NOT NULL,
    minimum_matches INT UNSIGNED NOT NULL,
    window_days INT UNSIGNED NOT NULL,
    created_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(6) NOT NULL,
    CONSTRAINT fk_monitoring_rule_creator FOREIGN KEY (created_by) REFERENCES accounts (account_id),
    CONSTRAINT chk_monitoring_rule_counts CHECK (minimum_matches > 0 AND window_days > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

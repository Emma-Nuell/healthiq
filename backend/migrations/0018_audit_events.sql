CREATE TABLE audit_events (
    audit_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    actor_account_id BIGINT UNSIGNED NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    target_key VARCHAR(255) NOT NULL,
    details JSON NOT NULL,
    occurred_at DATETIME(6) NOT NULL,
    KEY ix_audit_target (event_type, target_key, audit_id),
    CONSTRAINT fk_audit_actor FOREIGN KEY (actor_account_id) REFERENCES accounts (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

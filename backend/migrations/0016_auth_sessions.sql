CREATE TABLE auth_sessions (
    session_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    account_id BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    revoked_at DATETIME(6) NULL,
    CONSTRAINT fk_auth_session_account FOREIGN KEY (account_id) REFERENCES accounts (account_id)
) ENGINE=InnoDB;

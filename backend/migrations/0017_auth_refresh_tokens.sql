CREATE TABLE auth_refresh_tokens (
    token_sha256 BINARY(32) NOT NULL PRIMARY KEY,
    session_id BIGINT UNSIGNED NOT NULL,
    used_at DATETIME(6) NULL,
    CONSTRAINT fk_auth_refresh_session FOREIGN KEY (session_id) REFERENCES auth_sessions (session_id)
) ENGINE=InnoDB;

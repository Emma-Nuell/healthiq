CREATE TABLE account_invitations (
    email VARCHAR(254) NOT NULL PRIMARY KEY,
    token_sha256 BINARY(32) NOT NULL UNIQUE,
    invited_by BIGINT UNSIGNED NOT NULL,
    issued_at DATETIME(6) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    accepted_at DATETIME(6) NULL,
    CONSTRAINT fk_account_invitation_admin FOREIGN KEY (invited_by) REFERENCES accounts (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

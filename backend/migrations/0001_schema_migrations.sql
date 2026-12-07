CREATE TABLE IF NOT EXISTS schema_migrations (
    version CHAR(4) NOT NULL PRIMARY KEY,
    filename VARCHAR(255) NOT NULL,
    checksum CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    applied_at DATETIME(6) NULL
) ENGINE=InnoDB;

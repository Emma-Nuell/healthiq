CREATE TABLE match_candidates (
    candidate_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    left_source_id VARCHAR(64) NOT NULL,
    right_source_id VARCHAR(64) NOT NULL,
    score DECIMAL(6, 3) NOT NULL,
    priority ENUM('standard', 'dob_conflict') NOT NULL,
    evidence JSON NOT NULL,
    eligible BOOLEAN NOT NULL DEFAULT TRUE,
    status ENUM('pending', 'confirmed', 'rejected') NOT NULL DEFAULT 'pending',
    reviewed_by BIGINT UNSIGNED NULL,
    reviewed_at DATETIME(6) NULL,
    review_reason VARCHAR(1000) NULL,
    CONSTRAINT uq_match_pair UNIQUE (left_source_id, right_source_id),
    KEY ix_match_review (status, eligible, priority, score DESC, candidate_id),
    CONSTRAINT fk_match_left FOREIGN KEY (left_source_id) REFERENCES source_patients (patient_source_id),
    CONSTRAINT fk_match_right FOREIGN KEY (right_source_id) REFERENCES source_patients (patient_source_id),
    CONSTRAINT fk_match_reviewer FOREIGN KEY (reviewed_by) REFERENCES accounts (account_id),
    CONSTRAINT chk_match_order CHECK (left_source_id < right_source_id),
    CONSTRAINT chk_match_review CHECK (
        (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL AND review_reason IS NULL)
        OR (status <> 'pending' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_reason IS NOT NULL)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

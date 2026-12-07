CREATE TABLE monitoring_alerts (
    alert_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    rule_id BIGINT UNSIGNED NOT NULL,
    patient_id BIGINT UNSIGNED NOT NULL,
    trigger_date DATE NOT NULL,
    window_start DATE NOT NULL,
    match_count INT UNSIGNED NOT NULL,
    evidence JSON NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at DATETIME(6) NOT NULL,
    acknowledged_at DATETIME(6) NULL,
    acknowledged_by BIGINT UNSIGNED NULL,
    UNIQUE KEY uq_monitoring_alert (rule_id, patient_id, trigger_date),
    KEY ix_monitoring_alert_patient (patient_id, active),
    KEY ix_monitoring_alert_list (active, alert_id),
    CONSTRAINT fk_monitoring_alert_rule FOREIGN KEY (rule_id) REFERENCES monitoring_rules (rule_id),
    CONSTRAINT fk_monitoring_alert_patient FOREIGN KEY (patient_id) REFERENCES patients (patient_id),
    CONSTRAINT fk_monitoring_alert_reviewer FOREIGN KEY (acknowledged_by) REFERENCES accounts (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

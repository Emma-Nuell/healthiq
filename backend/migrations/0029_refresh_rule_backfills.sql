ALTER TABLE refresh_queue
    MODIFY kind ENUM('facility_day', 'patient', 'rule') NOT NULL;

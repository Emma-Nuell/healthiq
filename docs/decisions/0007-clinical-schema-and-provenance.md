# 0007. Clinical schema and source provenance

- Status — Accepted
- Date — 2026-11-25
- Approval — Owner approved the D4 clinical schema
- Requirements — SYS-02, DATA-03, DATA-04, DATA-05, DATA-06, BE-07

Keep HealthIQ patient IDs and source patient records in separate tables. The same local patient number may occur at multiple facilities. A source patient has one current HealthIQ patient, and encounters keep their original source-patient foreign key. Derive an encounter's facility through that source patient after validating the incoming facility during ingestion. The dispense and appointment tables retain the facility supplied in those exports.

Store earlier HealthIQ IDs in the patient table with an optional reference to the active ID. This supports exact lookups using one ID namespace. A separate alias table was considered and would introduce another lookup path. The transactional match review will maintain direct references and record who confirmed the match.

Every record from the six source tables references file metadata and retains its supplied ID. The metadata stores the original filename and SHA-256 digest. A data-record ordinal can pinpoint a row within a file. The upload storage and job design will determine how the original bytes and import history are retained.

Verify migration history, uniqueness, foreign keys, date ordering, exact observation units, and valid dispense and appointment values on the isolated MySQL test database. [Clinical schema](../architecture/clinical-schema.md)

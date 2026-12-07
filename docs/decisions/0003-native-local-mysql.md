# 0003. Native MySQL for local development

- Status — Accepted
- Date — 2026-11-25
- Approval — Owner approved M1 as proposed
- Requirements — SYS-01, SUB-01

Use the installed MySQL 8.4 service. The development and integration test databases each have a loopback-only, non-root account scoped to their own schema. The services run independently on the host.

A MySQL-only Compose setup could improve reproducibility across machines and require Docker and volume management. The native service already runs on this workstation. Verify the server version with SQL and verify that each account can connect only to its own schema. Revisit Compose if clean-machine setup or environment parity becomes difficult.

# 0009. Import administrator access

- Status — Accepted for M3
- Date — 2026-11-26
- Approval — Owner authorized the M3 import workflow with authenticated import administrator access
- Requirements — API-01, API-02

Protect job submission, job status, and row-error inspection with an administrator credential. For the M3 API and local sample CLI, a separately configured bearer credential maps to one named import administrator. Keep it in server or CLI environment configuration. Record the administrator ID on the job.

Healthcare dashboard sign-in, multi-user provisioning, and additional roles are later D6 decisions. Verify that missing credentials receive HTTP 401 and that authorized access can submit and inspect a job.

# 0010. Individual accounts and patient permissions

- Status — Accepted for M4
- Date — 2026-11-26
- Approval — Owner agreed to individual accounts with separate viewer, reviewer, and import administrator permissions
- Requirements — API-02, UI-02, UI-04, UI-05

Use individual accounts for patient access and review. Viewers can search for patients and open timelines. Reviewers can also confirm or reject match candidates under their own account identity. Import administrators can submit files and inspect import jobs and rejected rows.

Account administrators can grant or revoke reviewer and import permissions under the invite-only workflow. One account can hold both account and import administrator permissions. [Invite-only accounts](0011-invite-only-accounts.md), [JWT access tokens](0012-jwt-access-tokens.md)

Verify that viewer access cannot change match decisions, reviewer actions record the reviewer’s account ID, and import permissions are checked separately. Include a reviewer whose permission was removed after their token was issued. [M3 import administrator access](0009-import-administrator-access.md)

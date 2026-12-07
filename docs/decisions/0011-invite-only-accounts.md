# 0011. Invite-only HealthIQ accounts

- Status — Accepted for M4
- Date — 2026-11-26
- Approval — Owner approved invite-only access and copy-and-share invitation links
- Requirements — API-02, UI-02, UI-04, UI-05

Provision the first account administrator during setup. After setup, an account administrator invites each new user, who accepts the invitation and sets their own password. New accounts start with viewer access. Account administrators can grant or revoke reviewer and import permissions.

The account administrator copies the invite link and shares it privately with the intended recipient. The link expires 24 hours after issuance and can be accepted once. An administrator can issue a new link after expiry.

Verify that accepting a valid invitation creates a viewer account, that expired and previously accepted links are rejected, and that ordinary viewers cannot invite users or change roles. Attribute role changes to the administrator who made them. [Individual account permissions](0010-individual-accounts-and-patient-permissions.md)

# 0012. JWT access tokens for HealthIQ accounts

- Status — Access-token, renewal, and write authorization policy accepted for M4
- Date — 2026-11-26
- Approval — Owner chose JWT access tokens and set their lifetime to 45 minutes. The three-day sign-in window follows the renewal proposal.
- Requirements — API-02, UI-02, UI-04

Use signed JWT access tokens for authenticated account requests. An API instance can verify a token's signature and expiration locally. The token identifies the individual account. Roles carried in the token represent the permissions granted when it was issued.

Issue access tokens that expire after 45 minutes. A refresh credential keeps the user signed in for up to three days from sign-in. On refresh, check the account's current status and permissions before issuing a new access token. A route that relies on token claims may continue honoring an earlier permission for the remainder of that token's lifetime. [OWASP JWT guidance](https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_Cheat_Sheet.html)

Use the JWT's claims for ordinary reads. Before a sensitive write, verify the account is active and has the required permission in MySQL. Perform the check in the transaction that records the change. This applies to confirming or rejecting a match, changing roles, issuing invitations, and registering an import through a named account.

Verify invalid signatures, expiry, role changes, and account deactivation. Exercise a still-valid token after its reviewer permission was revoked and verify that it cannot record a match decision.

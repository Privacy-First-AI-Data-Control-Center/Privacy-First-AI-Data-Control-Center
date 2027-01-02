# Member 1 API handover

The 36 operations on pages 26 and 27 of the project guide use the /api/v1 prefix. The existing singular /user and /workspace routes remain as aliases for /users and /workspaces. Workspace, user and device identifiers are positive PostgreSQL integers. Session identifiers are UUIDs. In member routes, memberId means the target user's ID, as used by Settings.

## Rollout

1. Back up the target database and check for duplicate usernames, emails, installation IDs, credential hashes, enrollment hashes and active workspace/user pairs. The migration fails on duplicates so an operator can resolve them without automatic deletion.
2. In backend, set DATABASE_URL for the intended database, leave TYPEORM_SYNCHRONIZE disabled and run `npm run migration:run` before switching traffic. Alternatively use TYPEORM_MIGRATIONS_RUN=true at startup. Schema synchronization alone does not install the identity tables.
3. Keep JWT_SECRET private and consistent across instances. Users must sign in again after upgrading because older tokens have no session ID.
4. Configure GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI and GOOGLE_REFRESH_TOKEN for Gmail delivery. Verify delivery with a test mailbox before release. The smoke test captures emails in memory.

## Client behavior

- Register with email, username, displayName and password. Role defaults to MEMBER. Workspace roles come from ownership and membership. Pending users can still log in for compatibility. Suspended, deactivated and deleted accounts cannot use sessions.
- POST /auth/forgot-password and POST /auth/resend-verification accept an email field. Both return 202 with a generic message. Tokens expire after 30 minutes. Requests are limited to one issuance per account and purpose per minute. Use the emailed token in POST /auth/verify-email or send token and newPassword to POST /auth/reset-password. Email changes clear verification and require a resend.
- Access tokens last 15 minutes. POST /auth/refresh rotates the refresh token and extends the session by seven days. Save both returned tokens. GET /auth/sessions returns id, createdAt, expiresAt and current for the authenticated account only. DELETE /auth/sessions/:sessionId revokes one session. Changing or resetting a password ends all sessions.
- POST /workspaces/:workspaceId/members directly adds an existing user and sends a notification. To require consent, POST an email and role to /workspaces/:workspaceId/invitations instead. GET lists pending invitations. DELETE /workspaces/:workspaceId/invitations/:invitationId withdraws one. GET /users/me/invitations lists invitations for the verified email of the signed-in account. POST /users/me/invitations/:invitationId/accept joins the workspace atomically. Invitations expire after seven days. Only owners and admins manage or list members. Ownership cannot be granted or removed through membership edits. Close owned workspaces before deleting an account.
- Device list, details and status require MEMBER or higher. Installations and device writes require ADMIN or OWNER. Enroll a device, issue its enrollment code, then exchange it at POST /agent/enrollments/complete. Agent requests require the returned device credential. Diagnostics retain only severity and bound identity in audit history.

## Web controls

Use Forgot password on Login, then Use a reset token. Login also offers Verify email and Resend verification. Under Settings, admins and owners can open Members & RBAC and choose Invite by email. Recipients open Account & Workspace and expand Invitations and active sessions to verify their email, join a workspace or revoke another session. Changing a password signs out all sessions immediately.

## Verification

Run `npm run build` and `npm test` in backend. For HTTP checks with the frontend TypeScript client, use Node 24 or newer and create a disposable local PostgreSQL database named m1_endpoint_tests. Set MEMBER1_TEST_DATABASE_URL to its PostgreSQL URL using 127.0.0.1, then run `node test/member1.smoke.mjs`. This applies migrations, creates synthetic records, starts the API twice on ephemeral loopback ports and leaves the records in that test database. It does not need real email credentials.

# SiteDrop Security Specification (Phase 0 — Payload-First Security TDD)

## 1. Data Invariants

1. **Workspace Ownership & Master Gate**: Every `FileTransfer` document under `/offices/{officeId}/transfers/{transferId}` belongs to an existing `/offices/{officeId}` document. Read and write access requires verified email authentication (`email_verified == true`) and active membership in `/offices/{officeId}/members/{uid}`.
2. **Atomic Office Bootstrap**: Creating a new office at `/offices/{officeId}` requires `officeId == request.auth.uid`, `ownerId == request.auth.uid`, and an atomic creation of the owner's admin membership document at `/offices/{officeId}/members/{uid}` in the same write batch (`existsAfter`).
3. **Identity Integrity & Immutability**: On creation, `FileTransfer.ownerId` must strictly equal `request.auth.uid`, `FileTransfer.officeId` must equal the path `{officeId}`, and `FileTransfer.status` must start as `'pending'`. After creation, `officeId`, `ownerId`, `fileId`, and `createdAt` are strictly immutable.
4. **Temporal Integrity**: `createdAt` and `updatedAt` (and `joinedAt` on members) must match server `request.time`. Client-forged timestamps are rejected.
5. **Terminal State Locking**: Once a transfer's `status` transitions from `'pending'` to `'done'`, regular office members cannot modify or revert it. Only an office `admin` (verified via `/offices/{officeId}/members/{uid}.role == 'admin'`) or global admin may reopen a `'done'` transfer back to `'pending'`.
6. **Zero PII Exposure**: Neither `Office`, `OfficeMember`, nor `FileTransfer` stores personal email addresses, phone numbers, or street addresses.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Class | Target Path | Adversarial Payload / Condition | Expected Result |
|---|--------------|-------------|---------------------------------|-----------------|
| 1 | Unauthenticated Write | `/offices/u1/transfers/t1` | `auth: null` | `PERMISSION_DENIED` |
| 2 | Unverified Email Spoof | `/offices/u1/transfers/t1` | `auth.token.email = "shehzadrajri@gmail.com"`, `email_verified: false` | `PERMISSION_DENIED` |
| 3 | Identity Spoofing | `/offices/u1/transfers/t1` | `ownerId: "victim_uid"` while `auth.uid == "attacker_uid"` | `PERMISSION_DENIED` |
| 4 | Shadow / Ghost Field Injection | `/offices/u1/transfers/t1` | Valid fields + `isApproved: true` | `PERMISSION_DENIED` |
| 5 | ID Poisoning (1.5KB doc ID) | `/offices/u1/transfers/<1500-char-id>` | Oversized or symbol-injected `transferId` | `PERMISSION_DENIED` |
| 6 | Cross-Office Unauthorized Read | `/offices/u2/transfers/t1` | Member of `u1` attempting `get` or `list` on `u2` | `PERMISSION_DENIED` |
| 7 | Client-Forged Timestamp | `/offices/u1/transfers/t1` | `createdAt: Timestamp(2020-01-01)` != `request.time` | `PERMISSION_DENIED` |
| 8 | State Shortcutting on Create | `/offices/u1/transfers/t1` | Creating transfer with `status: "done"` directly | `PERMISSION_DENIED` |
| 9 | Terminal State Bypass | `/offices/u1/transfers/t1` | Non-admin member updating `status: "done"` -> `"pending"` | `PERMISSION_DENIED` |
| 10 | Immutable Field Tampering | `/offices/u1/transfers/t1` | Update changing `ownerId` or `fileId` | `PERMISSION_DENIED` |
| 11 | Value Poisoning (Oversized Note / Invalid Enum) | `/offices/u1/transfers/t1` | `taskTag: "DeleteAll"` or `note` > 300 chars or `fileSize: 999999999` | `PERMISSION_DENIED` |
| 12 | Self-Assigned Admin Escalation | `/offices/u2/members/attacker` | Non-admin creating own member doc with `role: "admin"` in another user's office | `PERMISSION_DENIED` |

# Poket Star POS — Firestore Security Architecture & Payload-First TDD Spec

## 1. Data Invariants & Master Source of Truth
- **Master Source of Truth:** `/organizations/{orgId}` (`ownerUid` identifies the verified store owner).
- **Verified Identity Gate:** All database reads and writes require `request.auth != null && request.auth.token.email_verified == true`, except `/test/connection` single-doc `get` connectivity probe.
- **Admin Bootstrap:** Runtime owner email `victoriastevie75@gmail.com` (with `email_verified == true`) or explicit `/admins/{request.auth.uid}` document.
- **PII & Credential Isolation:** User emails/phones reside in `/users/{userId}/private/{docId}`; operator phones, emails, and hashed PINs reside in `/organizations/{orgId}/staff/{staffId}/private/{docId}` — never inside public or shared roster docs.
- **Subcollection Master Gate:** Every write/read under `/organizations/{orgId}/...` verifies parent `/organizations/{orgId}` exists and `ownerUid == request.auth.uid` (or `isAdmin()`), preventing orphaned documents or cross-tenant reads.
- **Immutability & Terminal State Locking:** `createdAt`, `ownerUid`, and `orgId` are immutable after creation; `createdAt == request.time` on create and `updatedAt == request.time` on update; voided sales, cancelled/paid invoices, and discarded held carts cannot be mutated by non-admins.
- **Query Enforcer:** Every `allow list` rule explicitly enforces `resource.data.ownerUid == request.auth.uid || isAdmin()` rather than delegating filtering to client queries.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Organization Read:** Anonymous or unverified request listing `/organizations` -> `PERMISSION_DENIED`.
2. **Email Spoof Admin Escalation:** Token with `email: "victoriastevie75@gmail.com"` and `email_verified: false` attempting admin write -> `PERMISSION_DENIED`.
3. **Self-Assigned Role Escalation:** User creating `/users/{uid}` with `role: "admin"` -> `PERMISSION_DENIED` (must be `"cashier"` or `"clerk"` unless created by `isAdmin()`).
4. **Shadow Ghost Field Injection:** Creating a `Product` with an extra undocumented field `isFeatured: true` -> `PERMISSION_DENIED` (`hasOnly` check rejects).
5. **Cross-Tenant Ownership Spoof:** User B creating a `Sale` under User A's `/organizations/{orgId}/sales/{saleId}` with `ownerUid: userA` or mismatched `ownerUid` -> `PERMISSION_DENIED`.
6. **Orphaned Subcollection Write:** Writing `/organizations/nonexistent-org/products/PROD-1` when parent org does not exist -> `PERMISSION_DENIED`.
7. **ID Path Poisoning:** Writing `/organizations/{orgId}/products/..%2F..%2F1500chars` -> `PERMISSION_DENIED` (`isValidId` regex & `size <= 128` rejects).
8. **Denial-of-Wallet Oversized String:** Updating `Product.name` to a 5,000-character string -> `PERMISSION_DENIED` (`size() <= 160` rejects).
9. **Client Timestamp Tampering:** Creating a `Sale` with backdated `createdAt` not equal to `request.time` -> `PERMISSION_DENIED`.
10. **Immutable Owner Tampering:** Updating `Organization.ownerUid` or `Product.createdAt` -> `PERMISSION_DENIED`.
11. **Terminal State Mutation:** Non-admin updating a `Sale` whose `status == "voided"` or `Invoice` whose `status == "PAID"` -> `PERMISSION_DENIED`.
12. **PII Blanket Read:** Non-owner authenticated user attempting `get` on `/users/{otherUid}/private/info` -> `PERMISSION_DENIED`.

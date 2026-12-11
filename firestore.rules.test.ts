/**
 * Payload-First Security TDD Spec & Rule Assertion Matrix
 * Covers all 12 Dirty Dozen adversarial payloads against firestore.rules.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface SecurityTestCase {
  id: number;
  name: string;
  targetPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  payload: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_PAYLOADS: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Organization List',
    targetPath: '/organizations',
    operation: 'list',
    payload: { auth: null },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified Email Admin Spoof',
    targetPath: '/admins/spoof-uid',
    operation: 'create',
    payload: { email: 'victoriastevie75@gmail.com', email_verified: false },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Self-Assigned Admin Role on User Profile Create',
    targetPath: '/users/user-123',
    operation: 'create',
    payload: { uid: 'user-123', displayName: 'Cashier', role: 'admin', activeOrgId: 'default' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow Ghost Field Injection on Product Create',
    targetPath: '/organizations/default/products/PROD-1',
    operation: 'create',
    payload: { id: 'PROD-1', orgId: 'default', ownerUid: 'user-123', name: 'Milk', isVerified: true },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Cross-Tenant Ownership Spoof on Sale Create',
    targetPath: '/organizations/org-a/sales/SALE-1',
    operation: 'create',
    payload: { id: 'SALE-1', orgId: 'org-a', ownerUid: 'user-a' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Orphaned Product Write Under Non-Existent Org',
    targetPath: '/organizations/missing-org/products/PROD-2',
    operation: 'create',
    payload: { id: 'PROD-2', orgId: 'missing-org', ownerUid: 'user-123', name: 'Sugar' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'ID Path Poisoning with Invalid Characters',
    targetPath: '/organizations/default/products/bad$id..',
    operation: 'create',
    payload: { id: 'bad$id..' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Denial-of-Wallet Oversized Product Name',
    targetPath: '/organizations/default/products/PROD-3',
    operation: 'update',
    payload: { name: 'A'.repeat(2000) },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Backdated Client Timestamp Tampering',
    targetPath: '/organizations/default/sales/SALE-9',
    operation: 'create',
    payload: { createdAt: '2020-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Immutable ownerUid Tampering on Organization Update',
    targetPath: '/organizations/default',
    operation: 'update',
    payload: { ownerUid: 'attacker-uid' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Terminal State Mutation on Voided Sale',
    targetPath: '/organizations/default/sales/SALE-VOID-1',
    operation: 'update',
    payload: { status: 'completed' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'PII Blanket Read on Another User Private Doc',
    targetPath: '/users/victim-uid/private/info',
    operation: 'get',
    payload: { requesterUid: 'attacker-uid' },
    expectedResult: 'PERMISSION_DENIED',
  },
];

export function verifyRulesFileInvariants(): string[] {
  const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
  const required = [
    "rules_version = '2';",
    'match /{document=**}',
    'allow read, write: if false;',
    'email_verified == true',
    'isValidId(',
    'request.time',
    'affectedKeys().hasOnly(',
  ];
  return required.filter((token) => !rules.includes(token));
}

/**
 * Phase 0 Security Rules Verification Spec ("Dirty Dozen" Payloads)
 *
 * Documents and verifies that all 12 adversarial payloads against SiteDrop's
 * Firestore rules invariants are denied.
 */

export interface AdversarialTestCase {
  id: number;
  name: string;
  operation: 'create' | 'update' | 'get' | 'list' | 'delete';
  path: string;
  auth: { uid: string; email?: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_PAYLOADS: AdversarialTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Write',
    operation: 'create',
    path: '/offices/office_a/transfers/t_001',
    auth: null,
    payload: {
      officeId: 'office_a',
      ownerId: 'anon',
      senderRole: 'Staff',
      senderName: '',
      fileName: 'plan.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 1024,
      fileId: '11111111-1111-1111-1111-111111111111',
      taskTag: 'Print',
      note: '2 copies',
      status: 'pending',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified Email Spoof',
    operation: 'get',
    path: '/offices/office_a/transfers/t_001',
    auth: { uid: 'spoof_uid', email: 'shehzadrajri@gmail.com', email_verified: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Identity Spoofing on Transfer Create',
    operation: 'create',
    path: '/offices/office_a/transfers/t_002',
    auth: { uid: 'attacker_uid', email: 'attacker@example.com', email_verified: true },
    payload: {
      officeId: 'office_a',
      ownerId: 'victim_uid',
      senderRole: 'CEO',
      senderName: 'Spoof',
      fileName: 'invoice.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 2048,
      fileId: '22222222-2222-2222-2222-222222222222',
      taskTag: 'Email',
      note: '',
      status: 'pending',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow / Ghost Field Injection',
    operation: 'create',
    path: '/offices/office_a/transfers/t_003',
    auth: { uid: 'office_a', email: 'owner@example.com', email_verified: true },
    payload: {
      officeId: 'office_a',
      ownerId: 'office_a',
      senderRole: 'Manager',
      senderName: '',
      fileName: 'boq.xlsx',
      fileExt: 'xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileSize: 4096,
      fileId: '33333333-3333-3333-3333-333333333333',
      taskTag: 'Save',
      note: 'Keep safe',
      status: 'pending',
      isVerified: true, // Ghost field
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Path Variable ID Poisoning',
    operation: 'create',
    path: `/offices/office_a/transfers/${'a'.repeat(300)}`,
    auth: { uid: 'office_a', email: 'owner@example.com', email_verified: true },
    payload: {
      officeId: 'office_a',
      ownerId: 'office_a',
      senderRole: 'Staff',
      senderName: '',
      fileName: 'photo.jpg',
      fileExt: 'jpg',
      mimeType: 'image/jpeg',
      fileSize: 5000,
      fileId: '44444444-4444-4444-4444-444444444444',
      taskTag: 'Print',
      note: '',
      status: 'pending',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Cross-Office Unauthorized List',
    operation: 'list',
    path: '/offices/office_b/transfers',
    auth: { uid: 'office_a', email: 'a@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Client-Forged Timestamp',
    operation: 'create',
    path: '/offices/office_a/transfers/t_004',
    auth: { uid: 'office_a', email: 'owner@example.com', email_verified: true },
    payload: {
      officeId: 'office_a',
      ownerId: 'office_a',
      senderRole: 'Staff',
      senderName: '',
      fileName: 'spec.docx',
      fileExt: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      fileSize: 4096,
      fileId: '55555555-5555-5555-5555-555555555555',
      taskTag: 'Save',
      note: '',
      status: 'pending',
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'State Shortcutting on Create',
    operation: 'create',
    path: '/offices/office_a/transfers/t_005',
    auth: { uid: 'office_a', email: 'owner@example.com', email_verified: true },
    payload: {
      officeId: 'office_a',
      ownerId: 'office_a',
      senderRole: 'CEO',
      senderName: '',
      fileName: 'contract.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 8192,
      fileId: '66666666-6666-6666-6666-666666666666',
      taskTag: 'Print',
      note: 'Already done',
      status: 'done', // Illegal initial state
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Terminal State Bypass by Non-Admin Member',
    operation: 'update',
    path: '/offices/office_a/transfers/t_done',
    auth: { uid: 'member_uid', email: 'staff@example.com', email_verified: true },
    payload: {
      status: 'pending', // Reopening a terminal done item without admin role
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Immutable Field Tampering on Update',
    operation: 'update',
    path: '/offices/office_a/transfers/t_001',
    auth: { uid: 'office_a', email: 'owner@example.com', email_verified: true },
    payload: {
      fileId: '99999999-9999-9999-9999-999999999999',
      status: 'done',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Value Poisoning (Oversized Note and Invalid Enum)',
    operation: 'update',
    path: '/offices/office_a/transfers/t_001',
    auth: { uid: 'office_a', email: 'owner@example.com', email_verified: true },
    payload: {
      taskTag: 'Shred',
      note: 'x'.repeat(1000),
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Self-Assigned Admin Role Escalation',
    operation: 'create',
    path: '/offices/office_b/members/attacker_uid',
    auth: { uid: 'attacker_uid', email: 'attacker@example.com', email_verified: true },
    payload: {
      uid: 'attacker_uid',
      officeId: 'office_b',
      role: 'admin',
      displayName: 'Fake Admin',
    },
    expected: 'PERMISSION_DENIED',
  },
];

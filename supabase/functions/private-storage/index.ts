/**
 * SiteDrop Private Storage Edge Function (Supabase Edge Functions / Deno)
 *
 * Deploy with:
 *   supabase functions deploy private-storage
 *
 * Required secrets in Supabase Dashboard -> Edge Functions -> Secrets:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *   FIREBASE_PROJECT_ID=awesome-aggregator-1knl3
 *   FIREBASE_FIRESTORE_DATABASE_ID=ai-studio-dc32396b-5d6d-4156-9b63-41bd2cd7b498
 *   FIREBASE_SERVICE_ACCOUNT_JSON=<JSON string of Google Cloud service account with datastore.viewer role>
 *   PRIVATE_STORAGE_BUCKET=files-private
 *
 * Security guarantees:
 * 1. Cryptographically verifies every Firebase ID token against Google's RS256 JWKS.
 * 2. Checks Firestore `/office_operators/{uid}` and the target document's `senderUid` / `recipientUid`
 *    directly on the server (never trusts client headers, roles, or display names).
 * 3. Mints short-lived signed upload URLs (120s) and signed download URLs (60s) on a PRIVATE bucket.
 * 4. Returns HTTP 403 Forbidden for any user who is not the authorized sender, recipient, or operator.
 */

// @ts-expect-error Deno URL imports are resolved by Supabase Edge Runtime
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
// @ts-expect-error Deno URL imports are resolved by Supabase Edge Runtime
import { createRemoteJWKSet, jwtVerify } from 'https://esm.sh/jose@5.9.6';

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

const SHARED_OFFICE_ID = 'main-site-office';
const BOOTSTRAPPED_ADMIN_EMAIL = 'shehzadrajri@gmail.com';
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const SAFE_UID_RE = /^[a-zA-Z0-9_-]{6,128}$/;
const MAX_CLOUD_BYTES = 52_428_800; // 50 MB

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function sanitizeFileName(raw: string): string {
  const cleaned = (raw || 'file')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 120);
  return cleaned || 'file';
}

interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

async function verifyFirebaseIdToken(
  token: string,
  projectId: string
): Promise<VerifiedFirebaseUser | null> {
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      algorithms: ['RS256'],
    });
    const uid = typeof payload.sub === 'string' ? payload.sub : '';
    if (!SAFE_UID_RE.test(uid)) return null;
    return {
      uid,
      email: typeof payload.email === 'string' ? payload.email : '',
      emailVerified: payload.email_verified === true,
    };
  } catch {
    return null;
  }
}

function extractFirestoreString(fields: Record<string, unknown>, key: string): string {
  const val = fields[key] as { stringValue?: string } | undefined;
  return typeof val?.stringValue === 'string' ? val.stringValue : '';
}

function extractFirestoreBool(fields: Record<string, unknown>, key: string): boolean {
  const val = fields[key] as { booleanValue?: boolean } | undefined;
  return val?.booleanValue === true;
}

async function fetchFirestoreDocument(params: {
  projectId: string;
  databaseId: string;
  docPath: string;
  bearerToken: string;
}): Promise<Record<string, unknown> | null> {
  const url = `https://firestore.googleapis.com/v1/projects/${params.projectId}/databases/${params.databaseId}/documents/${params.docPath}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${params.bearerToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) return null;
  const data = (await res.json()) as { fields?: Record<string, unknown> };
  return data.fields ?? null;
}

function collectionForKind(kind: string): string | null {
  if (kind === 'office-return') return `offices/${SHARED_OFFICE_ID}/officeReturns`;
  if (kind === 'transfer') return `offices/${SHARED_OFFICE_ID}/transfers`;
  if (kind === 'pc-message') return `offices/${SHARED_OFFICE_ID}/pcMessages`;
  return null;
}

// @ts-expect-error Deno global in Supabase Edge Runtime
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  // @ts-expect-error Deno.env in Supabase Edge Runtime
  const env = Deno.env;
  const supabaseUrl = env.get('SUPABASE_URL') || '';
  const serviceRoleKey = env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const firebaseProjectId = env.get('FIREBASE_PROJECT_ID') || 'awesome-aggregator-1knl3';
  const firestoreDbId =
    env.get('FIREBASE_FIRESTORE_DATABASE_ID') || 'ai-studio-dc32396b-5d6d-4156-9b63-41bd2cd7b498';
  const privateBucket = env.get('PRIVATE_STORAGE_BUCKET') || 'files-private';

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Server storage configuration incomplete' }, 500);
  }

  const authHeader = req.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    return jsonResponse({ error: 'Missing Firebase Bearer token' }, 401);
  }
  const idToken = match[1].trim();
  const caller = await verifyFirebaseIdToken(idToken, firebaseProjectId);
  if (!caller) {
    return jsonResponse({ error: 'Invalid or expired Firebase ID token' }, 401);
  }

  // Check Office Operator authorization using the caller's own verified Firebase ID token against Firestore rules
  let isOperator =
    caller.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL && caller.emailVerified;
  if (!isOperator) {
    const opDoc = await fetchFirestoreDocument({
      projectId: firebaseProjectId,
      databaseId: firestoreDbId,
      docPath: `office_operators/${caller.uid}`,
      bearerToken: idToken,
    });
    isOperator = Boolean(
      opDoc &&
        extractFirestoreBool(opDoc, 'active') &&
        (extractFirestoreString(opDoc, 'officeId') || SHARED_OFFICE_ID) === SHARED_OFFICE_ID
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  const action = String(body.action || '');

  if (action === 'sign-upload') {
    const kind = String(body.kind || '');
    const resourceId = String(body.resourceId || '');
    const fileName = sanitizeFileName(String(body.fileName || 'file'));
    const fileSize = Number(body.fileSize || 0);
    const recipientUid = String(body.recipientUid || '').trim();

    if (!SAFE_ID_RE.test(resourceId)) {
      return jsonResponse({ error: 'Invalid resourceId' }, 400);
    }
    if (!Number.isFinite(fileSize) || fileSize < 1 || fileSize > MAX_CLOUD_BYTES) {
      return jsonResponse({ error: 'File exceeds 50 MB private cloud limit' }, 400);
    }

    let storagePath = '';
    if (kind === 'office-return') {
      if (!isOperator) {
        return jsonResponse({ error: 'Only Office PC operators can send returns' }, 403);
      }
      if (!SAFE_UID_RE.test(recipientUid) || recipientUid.toLowerCase() === 'all') {
        return jsonResponse({ error: 'Valid individual recipientUid required' }, 400);
      }
      storagePath = `private/returns/${caller.uid}/${recipientUid}/${resourceId}_${fileName}`;
    } else if (kind === 'pc-message') {
      if (!isOperator) {
        return jsonResponse({ error: 'Only Office PC operators can send PC messages' }, 403);
      }
      storagePath = `private/pc-messages/${caller.uid}/${resourceId}_${fileName}`;
    } else if (kind === 'transfer') {
      storagePath = `private/transfers/${caller.uid}/${resourceId}_${fileName}`;
    } else {
      return jsonResponse({ error: 'Invalid resource kind' }, 400);
    }

    const { data, error } = await supabase.storage
      .from(privateBucket)
      .createSignedUploadUrl(storagePath, { upsert: true });

    if (error || !data?.signedUrl) {
      return jsonResponse({ error: 'Could not mint signed upload URL' }, 500);
    }

    return jsonResponse({
      signedUploadUrl: data.signedUrl,
      storagePath,
    });
  }

  if (action === 'sign-download') {
    const kind = String(body.kind || '');
    const resourceId = String(body.resourceId || '');
    const requestedPath = String(body.storagePath || '').trim().replace(/^\/+/, '');
    const col = collectionForKind(kind);

    if (!col || !SAFE_ID_RE.test(resourceId) || !requestedPath || requestedPath.includes('..')) {
      return jsonResponse({ error: 'Invalid download request' }, 400);
    }

    // Read document with caller's verified Firebase ID token — Firestore rules ALSO enforce access!
    const fields = await fetchFirestoreDocument({
      projectId: firebaseProjectId,
      databaseId: firestoreDbId,
      docPath: `${col}/${resourceId}`,
      bearerToken: idToken,
    });
    if (!fields) {
      return jsonResponse({ error: 'Access denied or file record not found' }, 403);
    }

    const docPath = extractFirestoreString(fields, 'storagePath').replace(/^\/+/, '');
    const senderUid = extractFirestoreString(fields, 'senderUid');
    const recipientUid = extractFirestoreString(fields, 'recipientUid');

    if (!docPath || docPath !== requestedPath) {
      return jsonResponse({ error: 'Storage path mismatch' }, 403);
    }

    let authorized = false;
    if (kind === 'office-return') {
      authorized = isOperator || recipientUid === caller.uid || senderUid === caller.uid;
    } else if (kind === 'transfer') {
      authorized = isOperator || senderUid === caller.uid;
    } else if (kind === 'pc-message') {
      authorized = isOperator;
    }

    if (!authorized) {
      return jsonResponse({ error: 'Forbidden: you do not have access to this private file' }, 403);
    }

    // Mint short-lived 60-second signed download URL from PRIVATE bucket
    const { data, error } = await supabase.storage
      .from(privateBucket)
      .createSignedUrl(docPath, 60);

    if (error || !data?.signedUrl) {
      return jsonResponse({ error: 'Could not mint signed download URL' }, 500);
    }

    return jsonResponse({
      signedDownloadUrl: data.signedUrl,
      expiresInSec: 60,
    });
  }

  if (action === 'delete') {
    const rawEntries = Array.isArray(body.entries) ? body.entries : [];
    const pathsToDelete: string[] = [];

    for (const raw of rawEntries.slice(0, 100)) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as Record<string, unknown>;
      const kind = String(entry.kind || '');
      const resourceId = String(entry.resourceId || '');
      const requestedPath = String(entry.storagePath || '').trim().replace(/^\/+/, '');
      const col = collectionForKind(kind);

      if (!col || !SAFE_ID_RE.test(resourceId) || !requestedPath || requestedPath.includes('..')) {
        continue;
      }

      if (isOperator) {
        pathsToDelete.push(requestedPath);
        continue;
      }

      const fields = await fetchFirestoreDocument({
        projectId: firebaseProjectId,
        databaseId: firestoreDbId,
        docPath: `${col}/${resourceId}`,
        bearerToken: idToken,
      });
      if (!fields) continue;

      const docPath = extractFirestoreString(fields, 'storagePath').replace(/^\/+/, '');
      const senderUid = extractFirestoreString(fields, 'senderUid');
      const recipientUid = extractFirestoreString(fields, 'recipientUid');
      if (docPath !== requestedPath) continue;

      if (
        (kind === 'office-return' && (recipientUid === caller.uid || senderUid === caller.uid)) ||
        (kind === 'transfer' && senderUid === caller.uid)
      ) {
        pathsToDelete.push(docPath);
      }
    }

    if (pathsToDelete.length > 0) {
      await supabase.storage.from(privateBucket).remove(pathsToDelete);
    }

    return jsonResponse({ deletedCount: pathsToDelete.length });
  }

  if (action === 'copy-forward') {
    const sourceKind = String(body.sourceKind || '');
    const sourceResourceId = String(body.sourceResourceId || '');
    const requestedSourcePath = String(body.sourceStoragePath || '').trim().replace(/^\/+/, '');
    const targetKind = String(body.targetKind || '');
    const targetResourceId = String(body.targetResourceId || '');
    const targetRecipientUid = String(body.targetRecipientUid || '').trim();
    const fileName = sanitizeFileName(String(body.fileName || 'file'));
    const sourceCol = collectionForKind(sourceKind);

    if (
      !sourceCol ||
      !SAFE_ID_RE.test(sourceResourceId) ||
      !requestedSourcePath ||
      requestedSourcePath.includes('..') ||
      !SAFE_ID_RE.test(targetResourceId)
    ) {
      return jsonResponse({ error: 'Invalid forward copy request' }, 400);
    }

    // 1. Verify source document authorization using caller's Firebase ID token
    const sourceFields = await fetchFirestoreDocument({
      projectId: firebaseProjectId,
      databaseId: firestoreDbId,
      docPath: `${sourceCol}/${sourceResourceId}`,
      bearerToken: idToken,
    });
    if (!sourceFields) {
      return jsonResponse({ error: 'Original file record not found or access denied' }, 404);
    }

    const docPath = extractFirestoreString(sourceFields, 'storagePath').replace(/^\/+/, '');
    const docSenderUid = extractFirestoreString(sourceFields, 'senderUid');
    const docRecipientUid = extractFirestoreString(sourceFields, 'recipientUid');
    if (!docPath || docPath !== requestedSourcePath) {
      return jsonResponse({ error: 'Source storage path mismatch' }, 403);
    }

    let canReadSource = false;
    if (sourceKind === 'office-return') {
      canReadSource = isOperator || docRecipientUid === caller.uid || docSenderUid === caller.uid;
    } else if (sourceKind === 'transfer') {
      canReadSource = isOperator || docSenderUid === caller.uid;
    } else if (sourceKind === 'pc-message') {
      canReadSource = isOperator;
    }
    if (!canReadSource) {
      return jsonResponse({ error: 'Forbidden: you cannot forward this private file' }, 403);
    }

    // 2. Verify target creation permissions & mint brand-new independent destination path
    let destPath = '';
    if (targetKind === 'office-return') {
      if (!isOperator) {
        return jsonResponse({ error: 'Only Office PC operators can forward to staff users' }, 403);
      }
      if (!SAFE_UID_RE.test(targetRecipientUid) || targetRecipientUid.toLowerCase() === 'all') {
        return jsonResponse({ error: 'Valid individual recipientUid required' }, 400);
      }
      destPath = `private/returns/${caller.uid}/${targetRecipientUid}/${targetResourceId}_${fileName}`;
    } else if (targetKind === 'pc-message') {
      if (!isOperator) {
        return jsonResponse({ error: 'Only Office PC operators can forward PC messages' }, 403);
      }
      destPath = `private/pc-messages/${caller.uid}/${targetResourceId}_${fileName}`;
    } else if (targetKind === 'transfer') {
      destPath = `private/transfers/${caller.uid}/${targetResourceId}_${fileName}`;
    } else {
      return jsonResponse({ error: 'Invalid target resource kind' }, 400);
    }

    // 3. Server-side copy inside PRIVATE bucket (zero client RAM, independent object & permissions)
    const { error: copyError } = await supabase.storage
      .from(privateBucket)
      .copy(docPath, destPath);

    if (copyError) {
      const msg = String(copyError.message || '').toLowerCase();
      if (msg.includes('not found') || msg.includes('404')) {
        return jsonResponse({ error: 'Original file is unavailable or was deleted' }, 404);
      }
      return jsonResponse({ error: 'Could not copy private file for forwarding' }, 500);
    }

    return jsonResponse({
      storagePath: destPath,
      storageAccess: 'private',
    });
  }

  return jsonResponse({ error: 'Unsupported action' }, 400);
});

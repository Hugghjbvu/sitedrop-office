import type { OfficePc } from '../types';
import { isValidUid, sanitizeUid } from './validation';

const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SAFE_PC_ID_PATTERN = /^[a-zA-Z0-9_-]{2,80}$/;

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // Final avalanche mix (Murmur3 fmix32) for uniform bit distribution
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * Derives a permanent, deterministic, human-readable SiteDrop ID (e.g. `SD-7K4M-9P2X`)
 * strictly from the immutable Firebase Auth UID.
 *
 * Guarantees:
 * - DISPLAY ONLY: never used for authentication, Firestore paths, or conversation keys.
 * - Deterministic & immutable: identical across logins, reinstalls, devices, network changes,
 *   and profile/display-name edits.
 * - Uses 40 bits of Crockford Base32 (no ambiguous I/L/O/U characters) from dual avalanched hashes.
 */
export function formatSiteDropDisplayId(uid: string | undefined | null): string {
  const cleanUid = sanitizeUid(uid);
  if (!cleanUid || !isValidUid(cleanUid)) return '';

  const h1 = fnv1a32(`sitedrop:uid:v1:${cleanUid}`, 0x811c9dc5);
  const h2 = fnv1a32(`sitedrop:uid:v1:salt:${cleanUid}`, 0x9e3779b1);

  // Combine 40 bits (32 from h1 + low 8 from h2) into 8 Base32 chars (8 * 5 = 40 bits)
  const chars: string[] = [];
  let low = h1 >>> 0;
  let high = h2 & 0xff;
  for (let i = 0; i < 8; i++) {
    chars.push(CROCKFORD_BASE32[low & 31]);
    // Logical 40-bit right shift by 5
    low = ((low >>> 5) | ((high & 31) << 27)) >>> 0;
    high = high >>> 5;
  }

  return `SD-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
}

/**
 * Normalizes an Office PC destination name so casing or extra spacing differences
 * between LAN UDP discovery and Firestore `office_pcs` never split a conversation.
 */
export function normalizeDestinationPcKey(pcName: string | undefined | null): string {
  if (typeof pcName !== 'string') return '';
  return pcName.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function sanitizeDestinationPcId(pcId: string | undefined | null): string {
  if (typeof pcId !== 'string') return '';
  const trimmed = pcId.trim();
  if (!trimmed || !SAFE_PC_ID_PATTERN.test(trimmed)) return '';
  return trimmed;
}

/**
 * Resolves the canonical, stable destination Office PC ID (`office_pcs/{id}`).
 *
 * Resolution order:
 * 1. Explicit valid `explicitPcId` (e.g. `pc_nisar_sahab`) when provided.
 * 2. Matching `officePcs` document ID by normalized PC name (survives future renames).
 * 3. Deterministic fallback slug `pc_<normalized_name>` matching default Office PC IDs
 *    so offline/pre-hydration clients resolve to the exact same stable ID.
 */
export function resolveStableDestinationPcId(
  pcName: string | undefined | null,
  officePcs?: readonly Pick<OfficePc, 'id' | 'name'>[],
  explicitPcId?: string | null
): string {
  const cleanExplicit = sanitizeDestinationPcId(explicitPcId);
  if (cleanExplicit) {
    if (officePcs && officePcs.length > 0) {
      const byId = officePcs.find((pc) => pc.id === cleanExplicit);
      if (byId) return byId.id;
    }
    return cleanExplicit;
  }

  const normalizedName = normalizeDestinationPcKey(pcName);
  if (!normalizedName || normalizedName === 'all pcs') return '';

  if (officePcs && officePcs.length > 0) {
    const matched = officePcs.find(
      (pc) => normalizeDestinationPcKey(pc.name) === normalizedName
    );
    if (matched && sanitizeDestinationPcId(matched.id)) {
      return matched.id;
    }
  }

  const slug = normalizedName
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return slug ? `pc_${slug}` : '';
}

/**
 * Builds the canonical one-user-one-chat conversation identity strictly from:
 * - Verified immutable Firebase Auth UID
 * - Stable destination Office PC ID
 *
 * NEVER derives a conversation ID from display names, roles, IP addresses,
 * filenames, or network transport types.
 */
export function buildCanonicalConversationId(
  verifiedUid: string | undefined | null,
  destinationPcId: string | undefined | null
): string {
  const cleanUid = sanitizeUid(verifiedUid);
  const cleanPcId = sanitizeDestinationPcId(destinationPcId);
  if (!cleanUid || !isValidUid(cleanUid) || !cleanPcId) return '';
  return `conv:${cleanUid}::${cleanPcId}`;
}

/**
 * Matches an item's destination/source Office PC against the active Office PC
 * using stable PC ID first (surviving PC renames!) and normalized PC name fallback.
 * Legacy items without any recorded PC name/ID remain visible so historical data is never lost.
 */
export function matchesDestinationPcIdentity(params: {
  itemPcName?: string | null;
  itemPcId?: string | null;
  activePcName?: string | null;
  activePcId?: string | null;
  officePcs?: readonly Pick<OfficePc, 'id' | 'name'>[];
}): boolean {
  const { itemPcName, itemPcId, activePcName, activePcId, officePcs } = params;

  const cleanActiveId = sanitizeDestinationPcId(activePcId) ||
    resolveStableDestinationPcId(activePcName, officePcs);
  const cleanActiveName = normalizeDestinationPcKey(activePcName);

  if (!cleanActiveId && !cleanActiveName) {
    return true;
  }

  const explicitItemId = sanitizeDestinationPcId(itemPcId);
  const cleanItemName = normalizeDestinationPcKey(itemPcName);

  // Legacy records with neither PC ID nor PC name remain visible
  if (!explicitItemId && !cleanItemName) {
    return true;
  }

  // Primary check: explicit stable PC ID match (immune to PC renames)
  if (explicitItemId && cleanActiveId) {
    return explicitItemId === cleanActiveId;
  }

  // Secondary check: resolve item PC name against current officePcs registry
  if (cleanItemName && cleanActiveId && officePcs && officePcs.length > 0) {
    const itemByName = officePcs.find(
      (pc) => normalizeDestinationPcKey(pc.name) === cleanItemName
    );
    if (itemByName) {
      return itemByName.id === cleanActiveId;
    }
  }

  // Fallback check: normalized PC name match (handles offline/legacy items)
  if (cleanItemName && cleanActiveName) {
    return cleanItemName === cleanActiveName;
  }

  return false;
}

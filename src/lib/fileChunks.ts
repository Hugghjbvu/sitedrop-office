/**
 * Pure client-side Base64 chunking and reassembly helpers for Cloud Firestore.
 *
 * Raw slice size is 450 KiB (460,800 bytes — divisible by 3), which encodes to
 * 614,400 Base64 characters (~600 KB), comfortably under the 700 KB chunk cap
 * and Firestore's 1 MiB document size limit.
 */

export const RAW_CHUNK_BYTES = 450 * 1024; // 460,800 bytes -> 614,400 Base64 chars (~600 KB)
export const MAX_BASE64_CHUNK_LENGTH = 700000;

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const blockSize = 0x8000; // 32 KB blocks prevent call-stack overflow
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    const slice = bytes.subarray(offset, Math.min(offset + blockSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function sliceFileToBase64Chunks(file: File): Promise<string[]> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];

  for (let offset = 0; offset < bytes.length; offset += RAW_CHUNK_BYTES) {
    const slice = bytes.subarray(offset, Math.min(offset + RAW_CHUNK_BYTES, bytes.length));
    const encoded = uint8ArrayToBase64(slice);
    if (encoded.length > MAX_BASE64_CHUNK_LENGTH) {
      throw new Error('Encoded file chunk exceeded the 700 KB limit.');
    }
    chunks.push(encoded);
  }

  return chunks;
}

export function reassembleChunksToBlob(
  chunks: Array<{ index: number; data: string }>,
  mimeType: string
): Blob {
  const sorted = [...chunks].sort((a, b) => a.index - b.index);
  const parts: BlobPart[] = sorted.map((chunk) => {
    const decoded = base64ToUint8Array(chunk.data);
    return decoded.buffer as ArrayBuffer;
  });
  return new Blob(parts, { type: mimeType || 'application/octet-stream' });
}

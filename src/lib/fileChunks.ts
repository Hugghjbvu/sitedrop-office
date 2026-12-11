function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Reassembles legacy Firestore Base64 chunks into a single Blob. */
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

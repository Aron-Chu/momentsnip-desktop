/**
 * Collects an MP4 writer's positioned writes into Blob pieces, so the finished
 * file never sits in page memory as one ArrayBuffer. A Blob's bytes belong to
 * the browser's blob store, which can keep them outside the page and page them
 * to disk. Writes usually land at the end; the few that land earlier (the MP4
 * header patched at the end) replace the bytes they cover.
 */

type Piece = { start: number; blob: Blob };

export type BlobOutput = {
  /** For mediabunny's StreamTarget. */
  writable: WritableStream<{ type: 'write'; data: Uint8Array; position: number }>;
  /** The file as written so far. */
  toBlob(type: string): Blob;
  /** Bytes written so far, counting each byte once. */
  size(): number;
  /** Drops every piece: for a cancelled or failed export. */
  clear(): void;
};

export function createBlobOutput(): BlobOutput {
  let pieces: Piece[] = [];
  let end = 0;

  const write = (data: Uint8Array, position: number) => {
    // A Blob copies its bytes now, so the writer may reuse `data` afterwards.
    const blob = new Blob([data as Uint8Array<ArrayBuffer>]);
    const stop = position + blob.size;
    if (position === end) {
      pieces.push({ start: position, blob });
      end = stop;
      return;
    }
    if (position > end) {
      // A gap is zeros, as it would be in a file.
      pieces.push({ start: end, blob: new Blob([new Uint8Array(position - end)]) });
      pieces.push({ start: position, blob });
      end = stop;
      return;
    }
    // An overwrite: keep what lies before and after it, and put it between.
    const next: Piece[] = [];
    for (const piece of pieces) {
      const pieceEnd = piece.start + piece.blob.size;
      if (pieceEnd <= position || piece.start >= stop) {
        next.push(piece);
        continue;
      }
      if (piece.start < position) next.push({ start: piece.start, blob: piece.blob.slice(0, position - piece.start) });
      if (pieceEnd > stop) next.push({ start: stop, blob: piece.blob.slice(stop - piece.start) });
    }
    next.push({ start: position, blob });
    next.sort((a, b) => a.start - b.start);
    pieces = next;
    end = Math.max(end, stop);
  };

  return {
    writable: new WritableStream({
      write(chunk) {
        write(chunk.data, chunk.position);
      },
    }),
    toBlob: (type) => new Blob(pieces.map((p) => p.blob), { type }),
    size: () => end,
    clear: () => {
      pieces = [];
      end = 0;
    },
  };
}

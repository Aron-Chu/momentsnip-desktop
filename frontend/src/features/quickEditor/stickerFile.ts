import { WHO } from './here';

export const MAX_STICKER_BYTES = 40 * 1024 * 1024;
/** The longest side a sticker keeps: more than the widest one a saved video can show. */
const LONGEST = 1600;
/** Every save writes the sticker again, so a small file is what keeps saving quick. */
const AS_IT_IS_BYTES = 2 * 1024 * 1024;

export function stickerSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, LONGEST / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const storesAsItIs = (type: string, bytes: number, width: number, height: number): boolean =>
  ['image/png', 'image/jpeg', 'image/webp'].includes(type) && bytes <= AS_IT_IS_BYTES && Math.max(width, height) <= LONGEST;

const asDataUrl = (file: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

/** A kept sticker's picture, or null when this browser can't draw it. Only what is inside the edit is read: an address is never fetched. */
export const stickerPicture = (dataUrl: string) => new Promise<HTMLImageElement | null>((done) => {
  if (!dataUrl.startsWith('data:')) { done(null); return; }
  const img = new Image();
  img.onload = () => done(img.naturalWidth ? img : null);
  img.onerror = () => done(null);
  img.src = dataUrl;
});

/** A picture for a sticker, or why it can't be one. Only what this browser has drawn goes in, so a sticker is never there without being seen. */
export async function readSticker(file: File): Promise<{ dataUrl: string } | { problem: string }> {
  if (file.size > MAX_STICKER_BYTES) return { problem: `“${file.name}” is too big for a sticker. Use a picture under 40 MB.` };
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h) throw new Error('no size');
    if (storesAsItIs(file.type, file.size, w, h)) return { dataUrl: await asDataUrl(file) };
    const canvas = Object.assign(document.createElement('canvas'), stickerSize(w, h));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    // A browser that can't write WebP writes a PNG instead.
    const dataUrl = canvas.toDataURL('image/webp', 0.92);
    if (!dataUrl.startsWith('data:image/')) throw new Error('not drawn');
    return { dataUrl };
  } catch {
    return { problem: `${WHO} can’t show “${file.name}” as a picture, so it wasn’t added. Use a PNG, JPG or WebP.` };
  } finally {
    URL.revokeObjectURL(url);
  }
}

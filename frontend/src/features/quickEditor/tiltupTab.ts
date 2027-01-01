/** /editor is Tiltup: its tab says so. The hosted pages keep their own name and icon. */
export const TILTUP_TITLE = 'Tiltup';
export const TILTUP_ICON = '/tiltup-favicon.svg';

/** The page's own title and icon, read once: a second call never takes Tiltup's for them. */
let own: { title: string; icon: string | null } | null = null;

/**
 * Names the tab Tiltup and shows its icon; the returned function puts the page's own back.
 * Called as the app starts on /editor, before the editor's code has loaded, and by the editor.
 */
export function showTiltupTab(doc: Pick<Document, 'title' | 'querySelector'> = document): () => void {
  const icon = doc.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  own ??= { title: doc.title, icon: icon?.getAttribute('href') ?? null };
  const page = own;
  doc.title = TILTUP_TITLE;
  icon?.setAttribute('href', TILTUP_ICON);
  return () => {
    doc.title = page.title;
    if (icon && page.icon !== null) icon.setAttribute('href', page.icon);
  };
}

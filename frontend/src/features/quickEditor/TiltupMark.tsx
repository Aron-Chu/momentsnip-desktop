/**
 * Tiltup's mark, the Cutline T, in the brand's own violet. Decorative: the name
 * beside it says where you are. The tab icon is the same mark on its tile,
 * public/tiltup-favicon.svg.
 */
export function TiltupMark({ size = 26 }: { size?: number }) {
  return (
    <svg className="cd-tiltup-mark" viewBox="0 0 96 96" width={size} height={size} aria-hidden="true" focusable="false">
      <path fill="#B599FF" fillRule="evenodd" d="M6 14H46L31 35H2Z M55 14H94L90 35H64L55 82H29L38 37Z" />
    </svg>
  );
}

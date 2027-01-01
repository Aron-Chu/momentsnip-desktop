import { memo, useRef, useState } from 'react';
import { clearSavedEdits, recoveryEnabled, setRecovery } from './editStore';
import { Link } from 'react-router-dom';
import { setSingleKeys, singleKeysOn } from './singleKeys';
import { StageIcon } from './StageIcons';
import { TiltupMark } from './TiltupMark';

export type DeckMode = 'simple' | 'pro';

type Props = {
  hasSource: boolean;
  /** The open clip's name, or null before one is open. */
  fileName: string | null;
  /** The built-in sample is open, not a file from this device. */
  isSample: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Opens the review, where the MP4 and the other files are made. */
  onReview: () => void;
  onDescribe?: () => void;
  onTemplates?: () => void;
  workspace?: React.ReactNode;
  canPreview?: boolean;
};

/** A long name gives way in the middle, so its start and its extension both show. */
function FileName({ name }: { name: string }) {
  const dot = name.lastIndexOf('.');
  const extAt = dot > 0 && name.length - dot <= 6 ? dot : name.length;
  const stem = name.slice(0, extAt);
  // Keep the source id and precise endpoints in the title, out of the working label.
  const capture = /^(YouTube|Twitch|Instagram|TikTok|Reddit|X)-[\w-]+-((?:\d+h)?(?:\d+m)?\d+)(?:\.\d+)?s-(?:\d+h)?(?:\d+m)?\d+(?:\.\d+)?s$/.exec(stem);
  const label = capture ? capture[1] + ' · from ' + capture[2] + 's' : stem;
  return (
    <strong className="st-file__name" title={name} aria-label={name}>
      <bdi className="st-file__head">{label}</bdi>
      {!capture && extAt < name.length ? <bdi className="st-file__ext">{name.slice(extAt)}</bdi> : null}
    </strong>
  );
}

const buildMode = import.meta.env?.MODE ?? 'production';
const local = ['desktop', 'showcase', 'beta'].includes(buildMode);
const projects = buildMode === 'desktop' ? '/editor.html?projects#choose' :
  buildMode === 'beta' ? '/editor.html?projects' : undefined;

function HeaderTools({ editing }: { editing: boolean }) {
  const box = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState('');
  const [recover, setRecover] = useState(recoveryEnabled);
  const [singleKeys, setKeys] = useState(singleKeysOn);
  const pending = status === 'Deleting saved edits…';
  const title = editing ? 'Keyboard shortcuts' : 'Saved edits';
  async function clear() {
    if (pending || !window.confirm('Delete all Tiltup edits in this browser profile at this address? This cannot be undone. Close other Tiltup tabs first. Original files, downloads and presets will stay.')) return;
    setStatus('Deleting saved edits…');
    const cleared = await clearSavedEdits();
    if (cleared) window.dispatchEvent(new Event('tiltup:edits-cleared'));
    setStatus(cleared ? 'Saved edits deleted. Presets and files are unchanged.' : 'Couldn’t delete saved edits. Check storage access and try again.');
  }
  return <>
    <button className="tu-utility" type="button" aria-label={title} title={title} aria-haspopup="dialog"
      onClick={() => { setStatus(''); box.current?.showModal(); }}>
      <svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden="true">
        {editing ? <><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8"/></>
          : <path d="M3 5v5h5M3.5 10a9 9 0 1 1 1.6 8M12 7v5l3 2"/>}
      </svg>
      {!editing && title}
    </button>
    <dialog className="tu-sheet" ref={box} aria-label={title} onCancel={e => { if (pending) e.preventDefault(); }}>
      <div><h2>{title}</h2><button type="button" disabled={pending} aria-label="Close" onClick={() => box.current?.close()}>×</button></div>
      {editing ? <dl>
        {[['Play or pause','Space'],['Step one frame',', / .'],['Set start or end','I / O'],['Split at playhead','S'],['Open or close Pro timeline','P'],['Add an effect, with Effects open','1 – 5'],['Undo','Ctrl / ⌘ Z'],['Redo','Ctrl / ⌘ Shift Z or Ctrl Y']].map(([label, key]) =>
          <div key={key}><dt>{label}</dt><dd><kbd>{key}</kbd></dd></div>)}
      </dl> : null}
      {editing ? <>
        <label className="st-recover"><input type="checkbox" checked={singleKeys} onChange={event => {
          const on = event.currentTarget.checked;
          if (setSingleKeys(on)) { setKeys(on); setStatus(''); }
          else setStatus('This browser couldn’t remember that choice.');
        }} />Use one-key shortcuts</label>
        <p>Turn off if letters and numbers set off edits by accident. Space, Undo and Redo keep working.</p>
      </> : <>
        <p>Choose the original video again to resume an edit. Tiltup can restore changes for 30 days after your last edit.</p>
        <p>Edits stay on this device. Video files and music stay out of saved edits. Expired edits are cleaned up when you open a clip.</p>
        <button type="button" className="tu-clear" disabled={pending} onClick={clear}>Delete saved edits…</button>
      </>}
      {projects && <>
        <label className="st-recover"><input type="checkbox" checked={recover} onChange={event => {
          const enabled = event.currentTarget.checked;
          if (setRecovery(enabled)) { setRecover(enabled); setStatus(''); }
          else setStatus('This tab couldn’t change undo storage.');
        }} />Keep Undo when I leave a project</label>
        <p>Keep up to 10 recent steps, including caption text, for the last project in this tab. Stops at stickers or music. Turn off to erase these steps.</p>
      </>}
      <p role="status">{status}</p>
    </dialog>
  </>;
}

function EditorTopBar({ hasSource, fileName, isSample, canUndo, canRedo, onUndo, onRedo, onReview, onDescribe, onTemplates, workspace, canPreview }: Props) {
  return (
    <header className="cd-top st-top" data-editing={hasSource || undefined}>
      {/* Home is this page: the editor needs no account, so its mark never leads to a sign-in. */}
      <h1 className="cd-brand">
        <Link to={buildMode === 'showcase' ? '/' : projects ?? '/editor'}
          reloadDocument={buildMode === 'showcase' || (!!projects && hasSource)}
          title={projects && hasSource ? 'Back to projects' : undefined}
          target={buildMode === 'showcase' && hasSource ? '_blank' : undefined}
          rel={buildMode === 'showcase' && hasSource ? 'noopener noreferrer' : undefined}
          className="cd-brand__home" aria-label="Tiltup">
          <span className="cd-brand__mark" aria-hidden="true">
            <TiltupMark />
          </span>
          <span className="cd-brand__name">Tiltup</span>
        </Link>
        {local && !hasSource && <span className="tu-build">Private beta</span>}
      </h1>

      {hasSource && fileName ? (
        <>
          <div className="st-file" data-sample={isSample ? 'true' : undefined}>
            {projects && <a href={projects} className="tu-projects-link" aria-label="Projects" title="Back to projects">
              <StageIcon name="projects" /><span>Projects</span>
            </a>}
            <div className="st-project-title">
              {!projects && <StageIcon name="film" />}
              <FileName name={fileName} />
              {isSample ? <span className="st-file__tag">Sample edit</span> : null}
            </div>
          </div>
          {workspace}
          <nav className="st-top__actions" aria-label="Clip actions">
            {local && <HeaderTools editing />}
            <div className="st-tool-dock">
              {onTemplates && <button type="button" className="st-icon-btn st-templates" aria-label="Templates" title="Try a ready-made look"
                aria-haspopup="dialog" disabled={!canPreview} onClick={onTemplates}>
                <StageIcon name="templates" /><span className="st-dock-label">Templates</span>
              </button>}
              {onDescribe && <button type="button" className="st-icon-btn st-prompt-tool" aria-label="Describe edit" title="Type simple edit commands"
                aria-haspopup="dialog" disabled={!canPreview} onClick={onDescribe}>
                <svg className="st-ico" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M10 4q0 9 9 9-9 0-9 9 0-9-9-9 9 0 9-9ZM19 2v6m-3-3h6" />
                </svg><span className="st-dock-label">Describe</span>
              </button>}
            </div>
            <div className="st-history" role="group" aria-label="Edit history">
              <button
                type="button"
                className="st-icon-btn"
                aria-label="Undo"
                title="Undo (Ctrl+Z)"
                aria-keyshortcuts="Control+Z"
                disabled={!canUndo}
                onClick={onUndo}
              >
                <StageIcon name="undo" /><span>Undo</span>
              </button>
              <button
                type="button"
                className="st-icon-btn"
                aria-label="Redo"
                title="Redo (Ctrl+Shift+Z or Ctrl+Y)"
                aria-keyshortcuts="Control+Shift+Z Control+Y"
                disabled={!canRedo}
                onClick={onRedo}
              >
                <StageIcon name="redo" /><span>Redo</span>
              </button>
            </div>
            <button type="button" className="st-main st-review-btn" aria-label="Review clip" onClick={onReview}
              disabled={!canPreview} title={canPreview ? undefined : 'Checking the video…'}
              aria-describedby={canPreview ? undefined : 'st-checking'}>
              <span>Review<span className="st-review-tail"> clip</span></span>
              <StageIcon name="play" />
            </button>
          </nav>
        </>
      ) : local ? (
        <div className="tu-top-actions"><HeaderTools editing={false} /></div>
      ) : (
        <p className="cd-top__note">Stays on this device</p>
      )}
    </header>
  );
}

export default memo(EditorTopBar);

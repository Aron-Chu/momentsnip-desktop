import { useEffect, useRef, useState, type ComponentProps } from 'react';
import type StandardDropzone from '../features/quickEditor/Dropzone';
import RecentEdits from './RecentEdits';
import otterPoster from './media/otter-232.webp';
import { loadExample } from './localExample';

// USGS public-domain sea otter excerpt. Attribution and source are in the
// companion MEDIA-NOTICE.txt.
export default function LocalDropzone({ onChooseFile, onDropFile, error }: ComponentProps<typeof StandardDropzone>) {
  const [over, setOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  // A normal paste supplies only what the user pasted. Do not request
  // clipboard access, look at text/paths or replace a project in progress.
  useEffect(() => {
    function paste(event: ClipboardEvent) {
      if (event.defaultPrevented || document.querySelector('dialog[open]') ||
          (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))) return;
      const files = event.clipboardData?.files;
      if (!files?.length) return;
      event.preventDefault();
      const file = files[0];
      if (files.length !== 1 || !file || (!file.type.startsWith('video/') && !/\.(mp4|mov|m4v|webm)$/i.test(file.name))) {
        setProblem('Paste one video file, or use Choose a clip.');
        return;
      }
      cancelExample();
      onDropFile(file);
    }
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [onDropFile]);

  function cancelExample() {
    pending.current?.abort();
    setLoading(false);
    setProblem('');
  }
  async function example() {
    const task = new AbortController();
    pending.current = task;
    setLoading(true);
    setProblem('');
    try {
      const file = await loadExample(task.signal);
      if (!task.signal.aborted) onDropFile(file);
    } catch {
      if (!task.signal.aborted) setProblem('The example didn’t load. Try again or choose your own clip.');
    } finally {
      if (!task.signal.aborted) setLoading(false);
    }
  }

  return (
    <main className="tu-start tu-library" data-over={over}
      onDragOver={event => { event.preventDefault(); setOver(true); }}
      onDragLeave={event => {
        const to = event.relatedTarget;
        if (!(to instanceof Node && event.currentTarget.contains(to))) setOver(false);
      }}
      onDrop={event => {
        event.preventDefault();
        setOver(false);
        const file = event.dataTransfer.files[0];
        if (file) { cancelExample(); onDropFile(file); }
      }}>
      <RecentEdits open={file => { cancelExample(); onDropFile(file); }} />
      <section className="tu-import" aria-label="New edit">
        <div className="tu-finder">
          <button type="button" className="tu-open" onClick={() => { cancelExample(); onChooseFile(); }}>
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 17V6a2 2 0 0 1 2-2h4l3 3H19a2 2 0 0 1 2 2v1M3 19l2-7a1.5 1.5 0 0 1 1.5-1h14.2a1 1 0 0 1 1 1.3l-1.8 6A2.3 2.3 0 0 1 17.7 20H4a1.1 1.1 0 0 1-1-1Z"/>
            </svg>
            {over ? 'Release to open' : 'Choose a clip'}
          </button>
          <p>{over ? 'Start editing this video' : 'Drop or paste a video file here'}</p>
          {import.meta.env.MODE === 'beta' && (
            <button type="button" className="tu-sample" disabled={loading} onClick={() => void example()}>
              <img src={otterPoster} alt="" width="53" height="32" />
              {loading ? 'Opening…' : 'Edit an example'} <span>0:08</span>
            </button>
          )}
        </div>
        {(problem || error) && <p className="tu-failure" role="alert">{problem || error}</p>}
      </section>
      <footer className="tu-foot">
        <span><svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true" stroke="currentColor" fill="none" strokeWidth="1.5"><rect x="4" y="8" width="12" height="9" rx="2"/><path d="M6.5 8V6a3.5 3.5 0 0 1 7 0v2"/></svg>Video stays on this device</span>
        <span>Sky © ESO/C. Malin · CC BY 4.0 · cropped{import.meta.env.MODE === 'beta' && ' · Sea otter by USGS'}
          {import.meta.env.MODE === 'beta' && <a href="./MEDIA-NOTICE.txt" target="_blank" rel="noopener noreferrer">Credits</a>}
        </span>
      </footer>
    </main>
  );
}

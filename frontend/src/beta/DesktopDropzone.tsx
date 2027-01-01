import { useEffect, useRef, useState, type ComponentProps } from 'react';
import LocalDropzone from './LocalDropzone';
import { receiveClip } from './transfer';

type Props = ComponentProps<typeof LocalDropzone>;
export default function DesktopDropzone(props: Props) {
  // Home opens an empty editor without consuming a pending or previous export.
  if (window.location.hash === '#choose') return <LocalDropzone {...props} />;
  return <TransferDropzone {...props} />;
}

function TransferDropzone(props: Props) {
  const [state, setState] = useState<'opening' | 'failed' | 'done'>('opening');
  const [percent, setPercent] = useState(0);
  const promise = useRef<Promise<File> | null>(null);
  const drop = useRef(props.onDropFile);
  drop.current = props.onDropFile;
  useEffect(() => {
    let current = true;
    promise.current ??= receiveClip(setPercent);
    promise.current.then(file => {
      if (current) {
        setState('done');
        drop.current(file);
      }
    }).catch(() => { if (current) setState('failed'); });
    return () => { current = false; };
  }, []);
  if (state === 'opening') return (
    <main className="tu-start">
      <div className="tu-transfer">
        <p role="status">{percent === 100 ? 'Preparing your preview…' : 'Opening your saved clip from Momentsnip…'}</p>
        <progress aria-label="Clip transfer" value={percent} max={100} />
      </div>
    </main>
  );
  return <LocalDropzone {...props} error={props.error || (state === 'failed'
    ? 'No clip could be opened automatically. Choose your saved MP4 to continue.'
    : props.error)} />;
}

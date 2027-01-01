import { useMemo, useState } from 'react';

export function useWorkspace() {
  const [source, setSource] = useState(true);
  const [inspector, setInspector] = useState(true);
  const [scale, setScale] = useState(100);
  return useMemo(
    () => ({ source, inspector, scale, setSource, setInspector, setScale }),
    [source, inspector, scale],
  );
}

type Props = {
  view: ReturnType<typeof useWorkspace>;
  output?: string;
  cropping: boolean;
};

export function WorkspaceControls({ view, output, cropping }: Props) {
  const panel = (name: string, isOpen: boolean, toggle: () => void, locked = false) => (
    <button
      type="button"
      className="tu-panel-toggle"
      aria-expanded={isOpen}
      title={locked ? 'Finish adjusting boxes first' : (isOpen ? 'Hide ' : 'Show ') + name.toLowerCase()}
      disabled={locked}
      onClick={event => {
        const desk = event.currentTarget.closest('.st-app');
        toggle();
        if (!isOpen && matchMedia('(max-width: 960px)').matches) {
          requestAnimationFrame(() => {
            const target = desk?.querySelector(name === 'Source' ? '.st-source' : '.st-inspector, .st-pro');
            target?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
          });
        }
      }}
    >
      <svg aria-hidden="true" className="st-ico" viewBox="0 0 24 24">
        <rect x="2" y="4" width="20" height="16" rx="3" />
        <path d={name === 'Source' ? 'M9 4v16' : 'M15 4v16'} />
        {isOpen && (
          <rect
            x={name === 'Source' ? 4.5 : 17.5}
            y="7"
            width="2"
            height="10"
            rx="1"
            fill="currentColor"
            stroke="none"
          />
        )}
      </svg>
      <span>{name}</span>
    </button>
  );
  return (
    <div className="tu-workspace" role="group" aria-label="Workspace view">
      {panel('Source', view.source || cropping, () => view.setSource(!view.source), cropping)}
      <div className="tu-scale">
        {output && (
          <span className="st-project-output" title="Output shape and length">
            {output}
          </span>
        )}
        <input
          type="range"
          min="50"
          max="100"
          step="5"
          aria-label="Preview size"
          aria-valuetext={view.scale + '% of available space'}
          value={view.scale}
          onChange={(event) => view.setScale(event.currentTarget.valueAsNumber)}
        />
        <button type="button" aria-label="Fit preview" title="Fit preview" onClick={() => view.setScale(100)}>
          {view.scale === 100 ? 'Fit' : view.scale + '%'}
        </button>
      </div>
      {panel('Inspector', view.inspector, () => view.setInspector(!view.inspector))}
    </div>
  );
}

import type { CSSProperties } from 'react';
import { LABEL, type SegOption } from './Segmented';

const SELECT: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: '.5px solid var(--line)',
  borderRadius: 0,
  background: 'var(--inset)',
  color: 'var(--fg)',
  fontFamily: 'inherit',
  fontSize: '10.5px',
  fontWeight: 700,
  padding: '4px 6px',
};

export interface SelectRowProps<V extends string> {
  label: string;
  act: string;
  opts: readonly SegOption<V>[];
  cur: V;
  onPick: (v: V) => void;
}

/** A dropdown behind the same fixed-width caption as `SegRow`. */
export function SelectRow<V extends string>({ label, act, opts, cur, onPick }: SelectRowProps<V>) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={LABEL}>{label}</span>
      <select
        aria-label={label}
        data-act={act}
        value={cur}
        title={opts.find((o) => o.v === cur)?.title || undefined}
        style={SELECT}
        onChange={(e) => onPick(e.currentTarget.value as V)}
      >
        {opts.map((o) => (
          <option key={o.v} value={o.v} disabled={o.disabled} title={o.title || undefined}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

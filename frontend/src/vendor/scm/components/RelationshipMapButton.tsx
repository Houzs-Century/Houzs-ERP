
import { useState } from 'react';
import { DocumentFlowModal } from './DocumentFlowModal';
import type { FlowNodeType } from '../lib/flow-queries';

type Props = { type: FlowNodeType; id: string | null | undefined; style?: React.CSSProperties };

export function RelationshipMapButton({ type, id, style }: Props) {
  const [open, setOpen] = useState(false);
  if (!id) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, height: 36, padding: '0 14px',
          borderRadius: 999, border: '1px solid var(--c-line)', background: 'var(--hz-dk-surface, #fff)',
          color: 'var(--c-ink)', font: 'inherit', cursor: 'pointer', ...style,
        }}
      >
        Relationship Map
      </button>
      {open && <DocumentFlowModal type={type} id={id} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}

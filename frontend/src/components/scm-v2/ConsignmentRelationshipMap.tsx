import { useState } from 'react';
import { DocumentRelationshipMapModal, DocumentChoiceDialog } from './DocumentRelationshipMapModal';
import { useConsignmentRelationshipMap, type ConsignmentMapType } from '../../pages/scm-v2/consignment-relationship-map';

type Props = { type: ConsignmentMapType; id: string | null | undefined; docLabel: string };

const ROW_LABEL: Record<ConsignmentMapType, string> = {
  cso: 'Consignment sales chain', cdo: 'Consignment sales chain', cdr: 'Consignment sales chain',
  pco: 'Consignment purchase chain', pcr: 'Consignment purchase chain', pcrn: 'Consignment purchase chain',
};

export function ConsignmentRelationshipMapButton({ type, id, docLabel }: Props) {
  const [open, setOpen] = useState(false);
  const map = useConsignmentRelationshipMap(type, open && id ? id : null, docLabel);
  if (!id) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, height: 36, padding: '0 14px',
          borderRadius: 999, border: '1px solid var(--c-line)', background: 'var(--hz-dk-surface, #fff)',
          color: 'var(--c-ink)', font: 'inherit', cursor: 'pointer',
        }}
      >
        Relationship Map
      </button>
      <DocumentRelationshipMapModal
        open={open}
        onClose={() => setOpen(false)}
        nodes={map.nodes}
        onNodeClick={(n) => { if (map.onNodeClick(n)) setOpen(false); }}
        rowLabels={{ primary: ROW_LABEL[type], secondary: '' }}
        fullMap={id ? { type, id } : null}
      />
      <DocumentChoiceDialog prompt={map.choice} onClose={map.closeChoice} onPick={map.pickChoice} />
    </>
  );
}

import { PageHeader } from '../../components/Layout';
import { useAuth } from '../../auth/AuthContext';
import { CommissionTab } from '../../vendor/pos2990/components/opex/CommissionTab';
import { SetupKpiItems } from '../../vendor/pos2990/components/opex/SetupKpiItems';
import { SetupRates } from '../../vendor/pos2990/components/opex/SetupRates';
import { SetupSalespeople } from '../../vendor/pos2990/components/opex/SetupSalespeople';
import styles from '../../vendor/pos2990/components/opex/Opex.module.css';
import { Pos2990CommissionExport } from './Pos2990CommissionExportDialog';

/** owner 2026-12-09: 2990's commission report is the POS's own screen over the
 *  one copy of the settings in 2990's database, so the ERP and the POS show the
 *  same figures. The ERP adds its Excel and PDF export (owner 2026-12-15). */
export const Pos2990Commission = () => {
  const { can } = useAuth();
  const canManage = can('scm.hr.manage');
  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="HR"
        title="Commission"
        description={`2990's scheme, the same one the POS shows${canManage ? '' : ' · view only'}`}
      />
      <CommissionTab canManage={canManage} toolbar={(view) => <Pos2990CommissionExport view={view} />} />
    </div>
  );
};

/** 2990's commission settings: rates and showroom targets, KPI items and
 *  salespeople. A save here is a save in the POS. */
export const Pos2990Settings = () => {
  const { can } = useAuth();
  const canManage = can('scm.hr.manage');
  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="HR"
        title="HR Settings"
        description={`2990's scheme, kept in 2990's POS: a change here shows there too${canManage ? '' : ' · view only'}`}
      />
      <div className={styles.stack}>
        <SetupRates canManage={canManage} />
        <SetupKpiItems canManage={canManage} />
        <SetupSalespeople canManage={canManage} />
      </div>
    </div>
  );
};

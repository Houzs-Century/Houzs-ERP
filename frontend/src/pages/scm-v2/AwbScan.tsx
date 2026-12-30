import { useAuth } from '../../auth/AuthContext';
import { Forbidden } from '../ForbiddenLazy';
import { capability } from '../../auth/capabilities';
import { canScanAwb } from '../../auth/salesAccess';
import { PostageNotInUse } from '../../components/PostageNotInUse';
import { MobileAwbScan } from '../../mobile/MobileAwbScan';

/** Courier Packing on a computer: the phone's page, with a scanner gun or by typing. */
export function AwbScan() {
  const { user } = useAuth();
  if (!canScanAwb(user)) return <Forbidden page="Courier Packing" />;
  if (!capability(user, 'scm.postage.on')) return <PostageNotInUse />;
  return <div className="mx-auto h-full min-h-[640px] w-full max-w-md"><MobileAwbScan onBack={null} /></div>;
}

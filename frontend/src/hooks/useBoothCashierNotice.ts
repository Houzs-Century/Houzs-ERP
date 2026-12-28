import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { boothCashierWords } from "../lib/boothCashierNotice";
import { useDialog } from "./useDialog";

export function useBoothCashierNotice() {
  const { can } = useAuth();
  const dialog = useDialog();
  const navigate = useNavigate();
  return async (...responses: unknown[]) => {
    const words = boothCashierWords(responses, can("pos.manage"));
    if (!words) return;
    const open = await dialog.confirm({ title: words.title, message: words.message, confirmLabel: words.openId ? "Open cashier" : "OK", cancelLabel: "Close" });
    if (open && words.openId) navigate(`/pos-admin?tab=cashiers&cashier=${words.openId}`);
  };
}

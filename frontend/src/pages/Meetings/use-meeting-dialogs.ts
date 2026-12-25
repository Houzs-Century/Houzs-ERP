import { useState, type Dispatch, type SetStateAction } from "react";
import type { ConflictReply, Draft, Meeting } from "../../lib/meetings";
import type { MeetingFile } from "./MeetingsDialogs";
import type { RoomForm } from "./MeetingsAdmin";
import type { LogEntry } from "./use-admin-tab-data";

export type DetailState = { m: Meeting; x: number; y: number; history: LogEntry[] | null; files: MeetingFile[] };
export type EditorState = { draft: Draft; isNew: boolean };
export type ConflictState = { reply: ConflictReply; draft: Draft; isNew: boolean };
export type ScopeAskState = { act: "save" | "cancel"; draft: Draft; m: Meeting };
export type RoomEditState = { form: RoomForm; future: number };

export type MeetingDialogs = {
  detail: DetailState | null;
  setDetail: Dispatch<SetStateAction<DetailState | null>>;
  quick: Draft | null;
  setQuick: Dispatch<SetStateAction<Draft | null>>;
  editor: EditorState | null;
  setEditor: Dispatch<SetStateAction<EditorState | null>>;
  pendingFiles: File[];
  setPendingFiles: Dispatch<SetStateAction<File[]>>;
  conflict: ConflictState | null;
  setConflict: Dispatch<SetStateAction<ConflictState | null>>;
  scopeAsk: ScopeAskState | null;
  setScopeAsk: Dispatch<SetStateAction<ScopeAskState | null>>;
  roomEdit: RoomEditState | null;
  setRoomEdit: Dispatch<SetStateAction<RoomEditState | null>>;
  linkEdit: boolean;
  setLinkEdit: Dispatch<SetStateAction<boolean>>;
  dialogError: string | null;
  setDialogError: Dispatch<SetStateAction<string | null>>;
};

export function useMeetingDialogs(): MeetingDialogs {
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [quick, setQuick] = useState<Draft | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [scopeAsk, setScopeAsk] = useState<ScopeAskState | null>(null);
  const [roomEdit, setRoomEdit] = useState<RoomEditState | null>(null);
  const [linkEdit, setLinkEdit] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  return { detail, setDetail, quick, setQuick, editor, setEditor, pendingFiles, setPendingFiles, conflict, setConflict, scopeAsk, setScopeAsk, roomEdit, setRoomEdit, linkEdit, setLinkEdit, dialogError, setDialogError };
}

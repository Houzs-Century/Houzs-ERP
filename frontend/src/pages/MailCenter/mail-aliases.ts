import { api } from "../../api/client";

export type MailAlias = { id: string; addressId: string; alias: string; createdAt: string };

export const ALIASES_KEY = "/api/mail-center/aliases";

/** Every alias of the active company's mailboxes. Mail admins only. */
export function fetchAliases(): Promise<MailAlias[]> {
  return api.get<MailAlias[]>(ALIASES_KEY);
}

/** Makes `alias` an alias address of the mailbox, so mail sent to it shows in that mailbox. */
export function addAlias(addressId: string, alias: string): Promise<MailAlias> {
  return api.post<MailAlias>(`/api/mail-center/addresses/${encodeURIComponent(addressId)}/aliases`, { alias });
}

/** Removes one alias from the mailbox. Stored mail is not changed. */
export function removeAlias(addressId: string, aliasId: string): Promise<unknown> {
  return api.del(`/api/mail-center/addresses/${encodeURIComponent(addressId)}/aliases/${encodeURIComponent(aliasId)}`);
}

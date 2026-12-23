import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from '../../types';
import { tmsInternalApp } from './tms-internal-app';

/**
 * Named entrypoint for the TMS Worker's service binding
 * (`services = [{ binding, service = <ERP Worker>, entrypoint = "TmsInternalEntrypoint" }]`).
 * Public routes, custom domains and workers.dev reach only the default export,
 * so /internal/tms is not on the public internet at all.
 */
export class TmsInternalEntrypoint extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return Promise.resolve(tmsInternalApp.fetch(request, this.env, this.ctx));
  }
}

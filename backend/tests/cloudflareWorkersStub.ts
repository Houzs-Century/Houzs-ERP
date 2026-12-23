/**
 * Stand-in for the Workers runtime module `cloudflare:workers`, which plain node
 * cannot load. vitest.light.config.mts aliases the module here so tests that
 * import src/index.ts still run; the Workers-pool project uses the real one.
 */
export class WorkerEntrypoint<Env = unknown> {
  protected ctx: ExecutionContext;
  protected env: Env;
  constructor(ctx: ExecutionContext, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

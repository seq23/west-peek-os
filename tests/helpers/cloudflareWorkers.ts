/**
 * `cloudflare:workers` exists only inside the Workers runtime. Tests that import the Worker in node
 * get this: the one class it takes from there, with the same two fields.
 */
export class WorkerEntrypoint<E = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: E,
  ) {}
}

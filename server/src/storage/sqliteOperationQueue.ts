import { AsyncLocalStorage } from "node:async_hooks";

interface Operation { owner: object; active: boolean }
const current = new AsyncLocalStorage<Operation>();
const tail = new WeakMap<object, Promise<unknown>>();

/** Serialize public adapter operations, keeping nested calls within their owner. */
export function sqliteOperation<This extends object, Args extends unknown[], Result>(
  implementation: (this: This, ...args: Args) => Promise<Result>,
  _context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Promise<Result>>,
) {
  return function (this: This, ...args: Args): Promise<Result> {
    return runSqliteOperation(this, () => implementation.apply(this,args));
  };
}

export function runSqliteOperation<Result>(owner: object, run: () => Promise<Result>): Promise<Result> {
  const existing = current.getStore();
  if (existing?.owner === owner && existing.active) return run();
  const operation = { owner, active: true };
  const queued = (tail.get(owner) ?? Promise.resolve()).then(() =>
    current.run(operation, async () => {
      try { return await run(); }
      finally { operation.active = false; }
    }));
  tail.set(owner,queued.then(() => undefined, () => undefined));
  return queued;
}

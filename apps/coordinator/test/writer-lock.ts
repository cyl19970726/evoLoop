/** A made-up writer's lock for the tests: lost and back when told. Not a test file itself. */
export function writerLock() {
  let can = true, leaving = false; const waiting = new Set<(can: boolean) => void>(), listeners = new Set<(can: boolean) => void>();
  const answer = () => { for (const done of [...waiting]) { waiting.delete(done); done(can); } }, tell = () => { for (const listener of [...listeners]) listener(can); };
  return {
    canWrite: () => can,
    whenWritable: (withinMs?: number): Promise<boolean> => can || leaving ? Promise.resolve(can) : new Promise(resolve => {
      const late = withinMs === undefined ? undefined : setTimeout(() => done(false), withinMs), done = (now: boolean) => { clearTimeout(late); waiting.delete(done); resolve(now); };
      waiting.add(done);
    }),
    onChange: (listener: (can: boolean) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    lose() { can = false; tell(); }, back() { can = true; answer(); tell(); }, leave() { leaving = true; answer(); },
    get waiting() { return waiting.size; }, get listening() { return listeners.size; },
  };
}

import { existsSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { persist } from "./pipeline.mjs";
import { Deferred } from "./process.mjs";

// The marker is a request to fetch the latest main, never a SHA from the sender.
// A push arriving during fetch, deployment or rollback creates a new pending marker.
export function durableQueue(state, perform, failed) {
  const pending = join(state, "pending");
  const running = join(state, "running");
  const deferred = join(state, "deferred");
  let active, stopped = false;
  async function drain() {
    while (!stopped && (existsSync(pending) || existsSync(running))) {
      if (existsSync(pending)) renameSync(pending, running);
      if (existsSync(deferred)) unlinkSync(deferred);
      try { await perform(); }
      catch (error) {
        failed(error);
        if (error instanceof Deferred && !stopped) {
          renameSync(running, deferred);
          continue;
        }
      }
      unlinkSync(running);
    }
  }
  function resume() {
    active ??= Promise.resolve().then(drain).finally(() => {
      active = undefined;
      if (!stopped && existsSync(pending)) resume();
    });
    return active;
  }
  function enqueue() {
    if (stopped) throw new Error("stopping");
    persist(pending, true);
    resume();
  }
  function stop() {
    stopped = true;
    return active;
  }
  function retryDeferred(available) {
    if (!stopped && existsSync(deferred) && available()) enqueue();
  }
  return { enqueue, resume, stop, retryDeferred };
}

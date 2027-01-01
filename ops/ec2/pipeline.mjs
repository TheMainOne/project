import {
  existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { repository, components, localNpmConfig } from "./repository.mjs";
import { planChanges } from "./plan.mjs";
import { Deferred, DeployError, ensure, safeMessage } from "./process.mjs";

const keys = Object.keys(components);
const dir = (base, key) => join(base, components[key]);
const modules = (base, key) => join(dir(base, key), "node_modules");
const read = path => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;

export function persist(path, value) {
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flush: true });
  renameSync(tmp, path);
}

// All calls (CLI and webhook) are serialized under the same kernel lock in run.sh.
export function pipeline(host, report) {
  const { root, state, home } = host;
  const repo = repository(root);
  const build = join(state, "build");
  const tree = join(build, "tree");
  const journal = join(state, "transaction.json");
  const previous = join(state, "previous.json");
  function backup(tx) {
    ensure(/^[a-f0-9-]{36}$/.test(tx.id), "повреждён идентификатор транзакции");
    return join(state, "backup-" + tx.id);
  }

  async function clearBuild() {
    if (!existsSync(build)) return;
    await host.idle();
    ensure(lstatSync(build).isDirectory() && existsSync(join(build, ".staging")),
      "неизвестный каталог build, требуется проверка");
    rmSync(build, { recursive: true });
  }

  // The presence of backup/<component> tells us that the first rename succeeded.
  // A retry is safe even after a crash in between the two renames, in either direction.
  async function recover({ automatic = false } = {}) {
    const tx = read(journal);
    if (!tx) return;
    ensure(!automatic || !tx.recoveryFailed, "предыдущий откат не прошёл проверку, нужен ручной recover");
    ensure(/^[a-f0-9]{40}$/.test(tx.from) && /^[a-f0-9]{40}$/.test(tx.to), "повреждён SHA в журнале");
    report("Откат на " + tx.from.slice(0, 12));
    try {
      const head = await repo.cleanHead();
      ensure(head === tx.to || head === tx.from, "неожиданный HEAD при откате");
      if (head !== tx.from) await repo.checkout(tx.to, tx.from);
      for (const key of keys) {
        const saved = join(backup(tx), key);
        if (!tx.plan[key].install || !existsSync(saved)) continue;
        const live = modules(root, key);
        if (existsSync(live)) renameSync(live, saved + ".rejected");
        renameSync(saved, live);
      }
      await host.restart(tx.plan, true, tx.before);
      await host.health({ legacy: tx.legacy });
      if (read(previous)?.id === tx.id) unlinkSync(previous);
      unlinkSync(journal);
      report("Откат завершён, проверки пройдены");
      rmSync(backup(tx), { recursive: true, force: true });
    } catch (error) {
      if (existsSync(journal)) persist(journal, { ...tx, recoveryFailed: true });
      report("Ошибка отката, проверьте вручную: " + safeMessage(error));
      throw error;
    }
  }

  async function rollback() {
    ensure(!existsSync(journal), "сначала выполните recover");
    const tx = read(previous);
    ensure(tx && await repo.cleanHead() === tx.to, "нет подходящего отката");
    for (const key of keys) {
      if (tx.plan[key].install) ensure(existsSync(join(backup(tx), key)), "нет резервной копии зависимостей");
    }
    persist(journal, tx);
    await recover();
  }

  async function deploy({ dry = false, legacy = false, expected } = {}) {
    ensure(!existsSync(journal), "есть незавершённая транзакция, выполните recover");
    await host.idle();
    await clearBuild();
    await host.resources([]);
    const from = await repo.cleanHead();
    const last = read(previous);
    ensure(!last || last.to === from, "HEAD не совпадает с последней успешной поставкой");
    const to = await repo.fetchMain(from);
    if (expected) ensure(to === expected, "origin/main изменился после согласования");
    report(`main ${from.slice(0, 12)} → ${to.slice(0, 12)}`);
    mkdirSync(build, { mode: 0o700 });
    writeFileSync(join(build, ".staging"), "");
    try {
      const diff = await repo.stage(from, to, build);
      const config = localNpmConfig(root, tree, home, diff);
      let plan;
      try { plan = planChanges(diff, tree, root); }
      catch (error) {
        if (error instanceof DeployError) throw error;
        throw new DeployError("проверьте манифесты, lock-файлы и локальные зависимости");
      }
      for (const key of keys) {
        if ((last?.config[key] ?? null) !== config[key]) plan[key] = { install: true, restart: true };
        const { install, restart } = plan[key];
        report(`${key}: ${install ? "нужен npm ci" : "npm ci пропущен"}, ${restart
          ? key === "agent" ? "обновление агента с учётом расписания" : "перезапуск myapp"
          : "без перезапуска"}`);
      }
      const changed = keys.filter(k => plan[k].restart);
      const installing = keys.filter(k => plan[k].install);
      function checkWindow() {
        if (plan.agent.restart && !host.agentWindow())
          throw new Deferred("обновление агента требует рабочего окна для проверки запуска");
      }
      if (dry) {
        if (plan.agent.restart && !host.agentWindow()) report("Ожидание рабочего окна агента");
        await host.resources(installing.map(k => dir(root, k)));
        return plan;
      }
      if (from === to && !changed.length) {
        report("Уже актуально");
        return plan;
      }
      checkWindow();
      const device = lstatSync(build).dev;
      ensure(lstatSync(root).dev === device, "staging на другом диске");
      for (const key of keys) {
        const live = lstatSync(modules(root, key));
        ensure(live.isDirectory() && live.dev === device, "нужны локальные каталоги node_modules на том же диске");
      }
      for (const [i, key] of installing.entries()) {
        await host.resources(installing.slice(i).map(k => dir(root, k)));
        await host.install(key);
        ensure(lstatSync(modules(tree, key)).isDirectory(), "npm ci не создал node_modules");
        await host.validate(key, tree);
      }
      await host.resources([]);
      if (legacy || plan.agent.restart) await host.agentCheck();
      const before = await host.health({ legacy, window: 0, deadline: 15000 });
      checkWindow();
      const tx = { from, to, id: randomUUID(), plan, config, legacy, before };
      mkdirSync(backup(tx), { mode: 0o700 });
      persist(journal, tx);
      let switched = false;
      try {
        if (from !== to) await repo.checkout(from, to);
        switched = true;
        for (const key of installing) {
          renameSync(modules(root, key), join(backup(tx), key));
          renameSync(modules(tree, key), modules(root, key));
        }
        for (const key of changed) await host.validate(key, root);
        if (plan.agent.restart) await host.agentCheck();
        checkWindow();
        await host.restart(plan, false, before);
        const result = await host.health({
          before, restarted: plan.main.restart, agentRestarted: plan.agent.restart, window: changed.length ? 20000 : 0,
        });
        report("PM2, MongoDB, HTTPS, JARVIS OK. Агент: " + (result.agent ? "активен" : "вне расписания"));
        renameSync(journal, previous);
      } catch (error) {
        report("Сбой при переключении: " + safeMessage(error));
        if (!switched && await repo.cleanHead() === from) {
          // A refused checkout (for example an ignored file collision) changed nothing.
          unlinkSync(journal);
          rmSync(backup(tx), { recursive: true });
        } else await recover();
        throw error;
      }
      report("Успешно обновлено до " + to.slice(0, 12));
      if (last) rmSync(backup(last), { recursive: true, force: true });
      return plan;
    } finally {
      await clearBuild();
    }
  }
  return { deploy, recover, rollback, interrupted: () => existsSync(journal) };
}

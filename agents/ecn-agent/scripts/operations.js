import { loadConfig } from "../src/config.js";
import { connectOperations } from "../src/operations/repository.js";
import { counts, migrate, readLegacy, signature, validate, verifyNumbering } from "../src/operations/import.js";
import { emptyTables, families } from "../src/operations/model.js";

const mode = process.argv[2] || "--migrate";
let source, repo;
try {
  if (!["--migrate", "--verify", "--dry-run"].includes(mode))
    throw new Error("Используй --migrate, --verify или --dry-run.");
  const config = loadConfig();
  if (!config.knowledgeMongo) throw new Error("Укажи настройки общей MongoDB в .env агента.");
  source = readLegacy(config, { lock: mode === "--migrate" });
  validate(source.tables);
  repo = await connectOperations(config.knowledgeMongo, config.sheetId);
  if (mode === "--migrate") {
    const result = await migrate(repo, source.tables);
    console.log(result.changed ? "Рабочие базы перенесены и проверены." : "Эта копия уже перенесена.");
  }
  if (mode === "--dry-run") console.log("Локальные записи", JSON.stringify(counts(source.tables)));
  else {
    const head = await repo.head();
    if (!head) throw new Error("Рабочее хранилище ещё не инициализировано.");
    const check = await repo.snapshot();
    if (head.dataset !== check.dataset)
      throw new Error("Набор данных сменился во время сверки. Повтори npm run ops:verify.");
    const tables = Object.fromEntries(families.map(f => [f, emptyTables(f)]));
    for (const f of families) for (const { table, row } of check.changes[f]) tables[f][table].push(row);
    validate(tables);
    for (const receipt of head.imports) {
      const original = await repo.readBackup(receipt.backup);
      if (signature(original) !== receipt.signature) throw new Error("Нарушена целостность резервной копии импорта.");
      verifyNumbering(tables.numbering, original.numbering);
      if (
        head.imports.length === 1 &&
        Object.values(check.revisions).every(v => v === 0) &&
        signature(tables) !== receipt.signature
      )
        throw new Error("Рабочие записи отличаются от исходной копии импорта.");
    }
    console.log("Рабочее хранилище", config.knowledgeMongo.database, JSON.stringify(counts(tables)));
    if (
      Object.values(counts(source.tables)).some(Boolean) &&
      !head.imports.some(r => r.signature === signature(source.tables))
    )
      throw new Error("MongoDB проверена. Эта версия локальных данных ещё не импортирована.");
    console.log("Целостность записей, связей и исходных копий подтверждена.");
  }
} catch (error) {
  if (error.status === 409)
    console.error("Другой агент занят или изменил рабочие данные. Останови оба экземпляра и повтори перенос.");
  else
    console.error(
      error.name?.startsWith("Mongo")
        ? "Операция MongoDB завершилась ошибкой. Проверь подключение и права пользователя (код " +
            (error.code ?? "соединения") +
            ")."
        : error.message,
    );
  process.exitCode = 1;
} finally {
  source?.close();
  await repo?.close();
}

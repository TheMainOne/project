import { cliText, cliError, initializeCliLanguage } from "./cli-language.js";
import { loadConfig } from "../src/config.js";
import { connectOperations } from "../src/operations/repository.js";
import { counts, migrate, readLegacy, signature, validate, verifyNumbering } from "../src/operations/import.js";
import { emptyTables, families } from "../src/operations/model.js";

const mode = process.argv[2] || "--migrate";
let source, repo;
try {
  initializeCliLanguage();
  if (!["--migrate", "--verify", "--dry-run"].includes(mode))
    throw new Error(cliText("Используй --migrate, --verify или --dry-run.","Use --migrate, --verify or --dry-run."));
  const config = loadConfig();
  if (!config.knowledgeMongo) throw new Error(cliText("Укажи настройки общей MongoDB в .env агента.","Configure the shared MongoDB connection in the agent’s .env file."));
  source = readLegacy(config, { lock: mode === "--migrate" });
  validate(source.tables);
  repo = await connectOperations(config.knowledgeMongo, config.sheetId);
  if (mode === "--migrate") {
    const result = await migrate(repo, source.tables);
    console.log(result.changed ? cliText("Рабочие базы перенесены и проверены.","Operational databases migrated and verified.") : cliText("Эта копия уже перенесена.","This copy was already migrated."));
  }
  if (mode === "--dry-run") console.log(cliText("Локальные записи","Local records"), JSON.stringify(counts(source.tables)));
  else {
    const head = await repo.head();
    if (!head) throw new Error(cliText("Рабочее хранилище ещё не инициализировано.","Operational storage has not been initialized."));
    const check = await repo.snapshot();
    if (head.dataset !== check.dataset)
      throw new Error(cliText("Набор данных сменился во время сверки. Повтори npm run ops:verify.","The dataset changed during verification. Run npm run ops:verify again."));
    const tables = Object.fromEntries(families.map(f => [f, emptyTables(f)]));
    for (const f of families) for (const { table, row } of check.changes[f]) tables[f][table].push(row);
    validate(tables);
    for (const receipt of head.imports) {
      const original = await repo.readBackup(receipt.backup);
      if (signature(original) !== receipt.signature) throw new Error(cliText("Нарушена целостность резервной копии импорта.","The import backup failed its integrity check."));
      verifyNumbering(tables.numbering, original.numbering);
      if (
        head.imports.length === 1 &&
        Object.values(check.revisions).every(v => v === 0) &&
        signature(tables) !== receipt.signature
      )
        throw new Error(cliText("Рабочие записи отличаются от исходной копии импорта.","Operational records differ from the original import."));
    }
    console.log(cliText("Рабочее хранилище","Operational storage"), config.knowledgeMongo.database, JSON.stringify(counts(tables)));
    if (
      Object.values(counts(source.tables)).some(Boolean) &&
      !head.imports.some(r => r.signature === signature(source.tables))
    )
      throw new Error(cliText("MongoDB проверена. Эта версия локальных данных ещё не импортирована.","MongoDB verified. This version of the local data has not been imported yet."));
    console.log(cliText("Целостность записей, связей и исходных копий подтверждена.","Records, links and original backups passed integrity checks."));
  }
} catch (error) {
  if (error.status === 409)
    console.error(cliText("Другой агент занят или изменил рабочие данные. Останови оба экземпляра и повтори перенос.","Another agent is busy or has changed the operational data. Stop both instances and retry the migration."));
  else
    console.error(
      error.name?.startsWith("Mongo")
        ? cliText("Операция MongoDB завершилась ошибкой. Проверь подключение и права пользователя (код ","MongoDB operation failed. Check the connection and user permissions (error code ") +
            (error.code ?? cliText("соединения","connection")) +
            ")."
        : await cliError(error),
    );
  process.exitCode = 1;
} finally {
  source?.close();
  await repo?.close();
}

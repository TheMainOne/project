# Cloud Compliance и JARVIS на EC2

Инструкция для `ec2-user` на Amazon Linux 2023. **Сейчас оставь прежний deploy-hook остановленным.** Сначала сверь [аудит и пороги](AUDIT_RU.md). Публикация в GitHub, изменение служб, production-деплой, активация webhook, изменение AWS и перезагрузка требуют согласования. Команды ниже предназначены для применения после соответствующего согласования. При ошибке остановись на текущем шаге.

## Как проходит обновление

1. Nginx передаёт `POST /deploy` на `127.0.0.1:4000`. Обработчик проверяет [HMAC SHA-256 GitHub](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) по исходным байтам JSON и принимает только push в `TheMainOne/project` на `refs/heads/main`. Ответ 202 означает запись в очередь. Подписанный ping получает 200, другие события и ветки 204, неверная подпись 401. Лимит тела 1 MiB.
2. Общая [блокировка flock](https://man7.org/linux/man-pages/man1/flock.1.html) действует всё время работы listener или одной ручной команды. Повторные push объединяются. Каждая итерация заново получает `origin/main` и сравнивает его с реальным HEAD. Поздняя доставка старого события не возвращает старый код. Расхождение истории, локальные изменения tracked-файлов и конфликт с локальным файлом прерывают обновление. Секрет, тело, имена файлов, команды из push и произвольные ошибки в уведомления не попадают.
3. В `~/.local/state/cloud-deploy/build/tree` Git выгружает только отслеживаемые файлы через временный индекс. Два npm-проекта проверяются раздельно. Учитываются манифесты, lock-файлы, `.npmrc`, локальные зависимости, patches, binding.gyp и install-скрипты. При первом обнаружении локального `.npmrc` потребуется установка. После неё сохраняется лишь отпечаток конфигурации. Неподдерживаемые workspaces, подмодули, отслеживаемые символические ссылки и приватные пути требуют ручного разбора.
4. [npm ci](https://docs.npmjs.com/cli/v10/commands/npm-ci/) запускается по очереди только в staging, через Node и npm из одной NVM-версии. У группы сборки [лимиты systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html) в 288 MiB RAM, 512 MiB swap и 50% CPU. У V8 отдельный лимит 384 MiB. Сценарий проверяет фактические ограничения cgroup v2, следит за диском и ограничивает время. После сбоя живые зависимости остаются на месте. Эти меры сдерживают нагрузку. Сборка выполняется с правами ec2-user и рассчитана на доверенный код. Доступ на запись в main должен быть ограничен, пакеты и lifecycle-скрипты требуют ревью.
5. Проверяется текущая версия. Журнал `transaction.json` записывается до переключения. В `/home/ec2-user/project` используется [checkout с защитой ignored-файлов](https://git-scm.com/docs/git-checkout#Documentation/git-checkout.txt---no-overwrite-ignore). Новые каталоги `node_modules` подменяются переименованием на том же диске. На этом коротком этапе одновременная смена всех файлов не атомарна. Один процесс PM2 означает короткий перерыв при его рестарте. Файлы пользователя, `.env`, uploads и локальные данные остаются на своих местах. В `node_modules` должны находиться только воспроизводимые зависимости.
6. При изменении рабочего кода перезапускаются нужные процессы. Планировщик отслеживает общие модули по строковым относительным импортам обеих версий. При добавлении динамически вычисляемых путей проверь правила и тесты. Только документация, тесты или шаблоны установки обновляют Git без перезапусков. Код самих средств деплоя устанавливается отдельно.
7. Расписанием управляет действующий `jarvis-hours.timer`. Агент работает по будням с 08:00 до 18:00 в `America/New_York`. Для обновления агента оставлены две минуты после открытия и десять минут до закрытия на остановку, проверку и возможный откат. За пределами этого окна listener сохраняет `deferred`, раз в минуту сверяет время и в рабочее окно снова получает всю актуальную main. При смешанном изменении весь накопленный diff ждёт вместе с агентом. Ручная команда завершится с ошибкой без постановки на будущее. Изменения только сайта могут применяться в любое время.
8. После рестарта проверяются PM2, фактические интерпретаторы, PID и счётчик рестартов, HTTP на 3000, MongoDB, HTTPS, вход в JARVIS, защита рабочего стола, таймер и статус службы. Нужны 20 секунд стабильности, бюджет ожидания 90 секунд. Только при активном агенте в рабочее время читается статический `/jarvis.css` на 4310. При ошибке восстанавливаются старые SHA и зависимости, повторяются проверки. Откат покрывает файлы приложения и пакеты. Он не отменяет операции MongoDB, Smartsheet, отправки и изменения серверных настроек. Несовместимые миграции проводи отдельно.

## 1. Доставить проверенный комплект отдельно от production

Перед публикацией убедись, что старый автоматический hook остановлен и GitHub не вызовет старый скрипт. На машине разработки запусти `node --test test/*.test.js agents/ecn-agent/tests/ec2-deploy.test.js ops/ec2/tests/*.test.mjs` с Node 24. Тесты деплоя используют временные локальные репозитории и заглушки.

После ревью и публикации получи согласованный полный SHA main. Выполни в одной сессии Bash. Проверь заранее актуальность резервных копий пользовательских файлов, обеих `.env`, внешнего webhook и MongoDB. Вывод PM2 с окружением и файлы резервных копий должны оставаться приватными.

```bash
umask 077
export P=/home/ec2-user/project H=/home/ec2-user/deploy-webhook
export D="$H/ec2" S=/home/ec2-user/.local/state/cloud-deploy
export N22=/home/ec2-user/.nvm/versions/node/v22.20.0/bin/node
export N24=/home/ec2-user/.nvm/versions/node/v24.24.0/bin/node
read -r -p 'Согласованный SHA main: ' SHA
export SHA
(
  set -euo pipefail
  test "$(id -un)" = ec2-user
  test "$("$N22" -v)" = v22.20.0
  test "$("$N24" -v)" = v24.24.0
  for n in "$N22" "$N24"; do "$n" "$(dirname "$n")/../lib/node_modules/npm/bin/npm-cli.js" -v; done
  test -r "$H/telegramNotify.js"
  test -r "$HOME/myapp-recovery.config.cjs"
  test -d "$P/node_modules"
  test -d "$P/agents/ecn-agent/node_modules"
  test ! -e "$D"
  cd "$P"
  test "$(git branch --show-current)" = main
  test -z "$(git status --porcelain --untracked-files=no)"
  [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]
  git fetch --no-tags --no-recurse-submodules origin refs/heads/main:refs/remotes/origin/main
  test "$(git rev-parse origin/main)" = "$SHA"
  git merge-base --is-ancestor HEAD "$SHA"
  git diff --stat HEAD "$SHA"
  mkdir -p "$S"
  mkdir "$D"
  git archive "$SHA" ops/ec2 | tar -x -C "$D" --strip-components=2
  mkdir "$D/systemd"
  git archive "$SHA" agents/ecn-agent/deploy/systemd | tar -x -C "$D/systemd" --strip-components=4
  printf '%s\n' "$SHA" > "$D/installed-sha"
  bash "$D/audit.sh"
)
```

Для обновления уже установленного комплекта сначала останови новый listener, убедись, что нет незавершённой транзакции и активной сборки. Сохрани старый каталог `mv -T "$D" "$H/ec2.backup.$(date +%s)"`, затем повтори установку отдельно от обновления кода. Не смешивай разные версии скриптов. Оригинальные `deploy.js`, `telegramNotify.js`, их зависимости и приватное окружение остаются в `$H`. Проверь совместимость default export уведомителя с Node 22 и источники его настроек. Для него используется рабочий каталог `$H`. Отдельный процесс ограничен шестью секундами, его stdout и stderr не публикуются.

## 2. Проверить сервер и подготовить службы

Выполни [аудит](AUDIT_RU.md), затем сверку [расписания и защиту запуска](../../agents/ecn-agent/deploy/EC2_RU.md#расписание). До первого деплоя нужен `ExecCondition` из раздела «Защита запуска». Существующие units таймера и его обработчика оставь без изменений. Старый `install.sh` из рабочего дерева не запускай. Проверь в защищённом терминале, что origin указывает на TheMainOne/project и доступен для чтения без диалога из окружения PM2, в том числе после перезагрузки. Не включай токен в URL.

```bash
(
  set -euo pipefail
  cd "$P/agents/ecn-agent"
  "$N24" --use-system-ca scripts/check-ec2.js --mongo
  cd "$D"
  test -x /usr/bin/flock
  grep -qw memory /sys/fs/cgroup/cgroup.controllers
  PATH=/usr/bin:/usr/local/bin:/bin command -v pm2
  test "$(stat -c %d "$S")" = "$(stat -c %d "$P")"
  systemd-analyze verify "$D/cloud-deps@.service"
  target=/etc/systemd/system/cloud-deps@.service
  if test -f "$target"; then sudo cp -a "$target" "$target.bak.$(date +%s)"; fi
  sudo install -o root -g root -m 0644 "$D/cloud-deps@.service" "$target"
  sudo systemctl daemon-reload
  for name in main agent; do
    unit="cloud-deps@$name.service"
    test "$(systemctl show --value -p LoadState "$unit")" = loaded
    sudo -n -l /usr/bin/systemctl start "$unit" >/dev/null
  done
  sudo -n -l /usr/bin/systemctl try-restart jarvis-ecn.service >/dev/null
  sudo -n -l /usr/bin/systemctl restart jarvis-ecn.service >/dev/null
  bash "$D/run.sh" plan
)
```

Это oneshot-шаблон, включать в автозагрузку его не надо. При нехватке прав согласуй точечный доступ через `visudo` только для четырёх проверенных выше команд без пароля. `restart` нужен лишь для восстановления ранее активного агента в рабочие часы. Не выдавай право на произвольный systemctl. `plan` получает Git и временно разворачивает кандидата без установки, смены HEAD, Telegram и рестартов. Не продолжай при отказе по ресурсам. Проверь отсутствие параллельных ручных Git/npm-задач в crontab.

## 3. Перенести myapp в постоянную конфигурацию

Проверь `pm2 list` и `systemctl show pm2-ec2-user.service -p User -p UnitFileState -p ActiveState -p FragmentPath`. Сохрани приватный снимок. При работающем PM2 под другим пользователем или нестандартном PM2_HOME остановись и уточни пути. В этих командах ожидается стандартный `~/.pm2`.

```bash
export BACKUP=$(mktemp -d "$HOME/deploy-backup.XXXXXXXX")
(
  set -euo pipefail
  test -n "$BACKUP"
  cd "$P"
  git rev-parse HEAD > "$BACKUP/head"
  pm2 jlist > "$BACKUP/processes.json"
  if test -f "$HOME/.pm2/dump.pm2"; then cp "$HOME/.pm2/dump.pm2" "$BACKUP/"; fi
  cp "$HOME/myapp-recovery.config.cjs" "$BACKUP/"
  cp "$H/deploy.js" "$H/telegramNotify.js" "$BACKUP/"
  "$N22" -e 'require(process.argv[1])' "$D/myapp.config.cjs"
  printf 'Backup %s\n' "$BACKUP"
)
```

Сверь приватный recovery config и снимок. В файле ожидается `apps` с единственным `myapp`. Новый конфиг наследует его параметры, `env` и аргументы, сохраняет рабочую `.env` и фиксирует Node 22, порт 3000, один fork, heap 512 MiB, autorestart, паузу 5 с и предел 4 нестабильных запуска при min_uptime 60 с. Если важные переменные существуют только в памяти PM2 или шелле, перенеси их в приватную локальную конфигурацию перед переключением. Проверь отсутствие конфликтов с `NODE_OPTIONS`, watch и сторонними заданиями перезапуска. Не публикуй снимок и не копируй внутренние поля PM2 в env.

Если recovery запускал бинарный файл Node напрямую с `interpreter: "none"`, его `args` могли включать `--max-old-space-size=512` и `app.js`. Шаблон распознаёт этот запуск, переносит лимит в `node_args`, задаёт `script: "app.js"` и сохраняет только аргументы после пути к приложению. Если исходный запуск состоял только из этих двух аргументов, проверь установленную вне Git копию перед остановкой процесса.

```bash
"$N22" - "$D/myapp.config.cjs" <<'NODE'
const app = require(process.argv[2]).apps[0];
const heap = app.node_args.filter(a => /^--max[-_]old[-_]space[-_]size/.test(a));
if (app.script !== "app.js" || app.args?.length || heap.length !== 1 || heap[0] !== "--max-old-space-size=512")
  throw new Error("Review installed PM2 config before restarting myapp");
console.log("PM2 arguments OK");
NODE
```

При ошибке оставь действующий процесс запущенным. Обновление Git в проекте не обновляет шаблон в `$D`. Проверь отдельно, что в приватном снимке работающего процесса нет дополнительных переменных приложения.

**Окно обслуживания.** Следующий блок снимает только старую регистрацию процесса myapp в PM2 и регистрирует тот же код с новым конфигом. Убедись, что доступна команда восстановления из раздела 7. Дождись завершения текущих отправок. В текущем приложении рестарт обнуляет сессии JARVIS и может сбросить ожидающие обновления Telegram бота через `drop_pending_updates`. Учитывай это при выборе окна.

```bash
(
  set -euo pipefail
  cd "$P"
  pm2 delete myapp
  pm2 start "$D/myapp.config.cjs" --only myapp
  sleep 20
  pm2 list
  test "$(readlink -f "/proc/$(pm2 pid myapp)/exe")" = "$N22"
  curl -fsS --max-time 5 http://127.0.0.1:3000/api/auth/health
  curl -fsS --max-time 10 https://cloudcompliance.duckdns.org/api/jarvis/ -o /dev/null
)
```

Убедись, что PID стабилен и локальный ответ равен `OK`. Не сохраняй PM2 при любой ошибке.

## 4. Первый согласованный деплой

Выполняй с остановленным listener. `bootstrap` допускает прежнюю проверку `/api/auth/health` и чтение метаданных агента только для старой версии, где ещё нет `/api/ready`. Кандидат обязан пройти новую проверку. Если накопились изменения агента, выбери рабочее окно. Сравни SHA из шага 1 с согласованной версией.

```bash
(
  set -euo pipefail
  test "$(cat "$D/installed-sha")" = "$SHA"
  bash "$D/run.sh" bootstrap "$SHA"
  bash "$D/run.sh" verify
  curl -fsS --max-time 5 http://127.0.0.1:3000/api/ready
  pm2 list
  systemctl list-timers --all jarvis-hours.timer --no-pager
)
```

Ожидается `{"ok":true}`. Вручную проверь вход в [панель мониторинга](https://cloudcompliance.duckdns.org/api/jarvis/?monitor=1). Вне смены доступны вход и последний снимок из MongoDB. Полный рабочий стол и операции требуют работающего агента. Для проверки не инициируй синхронизацию, отправку или запуск агента. Проверь доставку уведомлений в настроенный Telegram. Если оповещения не дошли, сверь конфигурацию внешнего помощника, не публикуя токены.

## 5. Отдельное согласование активации webhook

Пока не получено согласование, не выполняй этот раздел. Для listener понадобится случайный секрет из менеджера паролей длиной от 32 символов, например 64 случайных шестнадцатеричных символа. Сохрани его в GitHub и на EC2 через защищённый терминал. GitHub webhook пока оставь неактивным. Старый код не проверяет подпись, даже ping может запустить реальный деплой. Перед любой HTTP-проверкой убедись, что старый listener остановлен, не зарегистрирован на автозапуск и не обслуживает домен.

```bash
(
  set -euo pipefail
  set +x
  umask 077
  install -d -m 0700 "$HOME/.config/cloud-deploy"
  file="$HOME/.config/cloud-deploy/secret"
  test ! -e "$file"
  read -rs -p 'Webhook secret: ' value
  printf '\n'
  [[ "$value" =~ ^[[:xdigit:]]{64}$ ]]
  (set -C; printf '%s\n' "$value" > "$file")
  unset value
  chmod 0600 "$file"
  test -z "$(ss -H -ltn 'sport = :4000')"
  test ! -e "$S/transaction.json"
  test ! -e "$S/pending"
  test ! -e "$S/running"
  test ! -e "$S/deferred"
  pm2 list
)
```

Определи файл действующего HTTPS server из `sudo nginx -T` в приватном терминале. Не копируй полный вывод в чат или логи. Сохрани резервную копию вне каталогов, подключаемых Nginx. В блок `http` один раз добавь `limit_req_zone $binary_remote_addr zone=cloud_hook:1m rate=2r/s;`. В блоке `server` для `cloudcompliance.duckdns.org` замени **только** прежний маршрут деплоя на `include /etc/nginx/cloud-hook.locations;`. Сохрани существующие маршруты `/api/` к myapp, HTTPS и разрешения на загрузки. Проверь [передачу исходных заголовков и тела](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_pass_request_body), отсутствие `proxy_set_body` и журналирования тел или подписей. Учти права файлов после checkout с umask 077, если Nginx обслуживает статику напрямую.

```bash
(
  set -euo pipefail
  test -d "$BACKUP"
  read -r -p 'Абсолютный путь к HTTPS vhost: ' VHOST
  test -f "$VHOST"
  sudo cp -a /etc/nginx/nginx.conf "$BACKUP/nginx.conf"
  sudo cp -aL "$VHOST" "$BACKUP/https-vhost"
  test ! -e /etc/nginx/cloud-hook.locations
  sudo install -o root -g root -m 0644 "$D/nginx.locations.conf" /etc/nginx/cloud-hook.locations
  sudoedit /etc/nginx/nginx.conf
  if test "$VHOST" != /etc/nginx/nginx.conf; then sudoedit "$VHOST"; fi
  sudo nginx -t
  sudo nginx -T 2>/dev/null | bash "$D/audit.sh" --nginx-stdin
)
```

Ожидается ровно один маршрут `/deploy` на loopback 4000, без прямого доступа к 4310. Если в `pm2 list` всё ещё есть **остановленный старый** deploy-hook и его конфигурация сохранена, сними эту регистрацию командой `pm2 delete deploy-hook`. Проверь, что необходимые переменные для Telegram останутся доступны новому процессу. Не затрагивай pm2-listener и другие процессы.

```bash
(
  set -euo pipefail
  pm2 start "$D/hook.config.cjs" --only deploy-hook
  sleep 5
  pid=$(pm2 pid deploy-hook)
  test "$pid" -gt 0
  test "$(readlink -f "/proc/$pid/exe")" = "$N22"
  ss -H -ltnp 'sport = :4000' | grep -F '127.0.0.1:4000' | grep -F "pid=$pid,"
  sudo nginx -t
  sudo systemctl reload nginx
  "$N22" "$D/smoke.mjs"
  bash "$D/run.sh" verify
  bash "$D/audit.sh"
)
```

`smoke.mjs` посылает только ping на loopback и домен, ожидает пары 401 и 200. Проверь помимо этого границы Security Group и firewall. Порты 3000, 4000 и 4310 нельзя выставлять в интернет. В GitHub → Settings → Webhooks укажи `https://cloudcompliance.duckdns.org/deploy`, JSON, тот же секрет, SSL verification, только push. Включи Active после этих проверок и согласования. Проверь доставку ping. Не повторяй push для теста на production. Убедись, что main не изменился за время установки.

При ответах 413, 429 или 503 проверь лимиты и очередь. После устранения причины повторно доставь событие из GitHub либо согласуй ручное применение. Отказ по ресурсам, ошибку сборки или неудачное обновление listener не повторяет непрерывно. Следующий push опять учтёт весь diff. После сбоя GitHub-событие само по себе не доказывает успешный деплой.

## 6. Автозагрузка и сохранение PM2

`pm2 save` не вызывается из webhook. Проверь все нужные процессы и исключи старый deploy-hook из сохраняемого списка. Если уже настроен startup, сверь его пользователя, стандартный PM2_HOME и вызов resurrect. Если его нет, только после согласования выполни `PATH=/usr/bin:/usr/local/bin:/bin pm2 startup systemd -u ec2-user --hp /home/ec2-user` и проверь предложенную самим PM2 привилегированную команду перед выполнением. Не меняй Node 18 действующего демона и cron без их отдельной проверки.

```bash
(
  set -euo pipefail
  systemctl is-enabled pm2-ec2-user.service
  test "$(systemctl show --value -p User pm2-ec2-user.service)" = ec2-user
  systemctl show --value -p ExecStart pm2-ec2-user.service | grep -q resurrect
  bash "$D/run.sh" verify
  "$N22" "$D/smoke.mjs"
  pm2 list
  read -r -p 'Все необходимые процессы и конфигурации проверены? Введите SAVE: ' confirmation
  test "$confirmation" = SAVE
  pm2 save
  chmod 0600 "$HOME/.pm2/dump.pm2"
  "$N22" --input-type=module -e '
    import { readFileSync } from "node:fs";
    const apps = JSON.parse(readFileSync(process.env.HOME + "/.pm2/dump.pm2", "utf8"));
    for (const [name,path] of [["myapp",process.env.P + "/app.js"], ["deploy-hook",process.env.D + "/run.sh"]]) {
      const rows = apps.filter(a => a.name === name);
      if (rows.length !== 1 || rows[0].pm_exec_path !== path || !rows[0].autorestart) process.exit(1);
    }
    console.log("PM2 dump OK");'
)
```

Если активация hook отложена, не применяй блок сохранения для двух процессов. Старая копия dump может вернуть опасный listener после перезагрузки. Для отдельного сохранения только проверенного myapp и остальных согласованных служб сначала исключи прежнюю регистрацию deploy-hook, проверь `pm2 list` и `bash "$D/run.sh" verify`, затем выполни `pm2 save` и проверь отсутствие deploy-hook в дампе. После активации повтори общую проверку.

При следующей **отдельно согласованной** загрузке дай пройти OnBootSec и инициализации служб, проверь `systemctl is-active pm2-ec2-user.service jarvis-hours.timer nginx.service`, `pm2 list`, `bash "$D/audit.sh"`, `bash "$D/run.sh" verify` и, если новый hook активен, `"$N22" "$D/smoke.mjs"`. Сравни число процессов, их интерпретаторы, swap и состояние агента с расписанием. Проверь вход и мониторинг JARVIS. Состояние enabled и файл дампа сами по себе не подтверждают успешный reboot. См. [PM2 startup](https://pm2.keymetrics.io/docs/usage/startup/) и [параметры рестарта](https://pm2.keymetrics.io/docs/usage/application-declaration/).

## 7. Ручное восстановление

В новой сессии повторно задай переменные `P H D S N22 N24` из раздела 1. Приостанови доставку в GitHub и останови только **новый** listener `pm2 stop deploy-hook`, если он запущен. Он прекращает приём, даёт завершиться текущей операции и освобождает блокировку. Код 75 от `run.sh` означает занятость. Файл блокировки удалять не нужно. Не запускай `deploy.mjs` напрямую. Для диагностики доступны следующие команды.

```bash
git -C "$P" status --short --branch --untracked-files=no
git -C "$P" rev-parse HEAD
ls -la "$S"
pm2 list
systemctl show -p ActiveState -p Result cloud-deps@main.service cloud-deps@agent.service
systemctl show -p ActiveState -p NRestarts jarvis-ecn.service
bash "$D/audit.sh"
```

- При ошибке до переключения проверь текущий HEAD и зависимости. Если рабочая версия здорова, откат не нужен. После устранения причины повтори `bash "$D/run.sh" plan` и согласованную команду `bash "$D/run.sh" apply`. При первом переходе вместо apply используй `bootstrap "$SHA"`.
- Если остался `transaction.json`, проверь отсутствие активной сборки и локальных правок, затем выполни `bash "$D/run.sh" recover`. При прерывании восстанавливаются только сохранённые каталоги. Первый автоматический запуск listener также пробует recover. После неудачной проверки восстановления повтор требует ручного вмешательства. При конфликте с локальным файлом сначала защити и согласуй перенос этого файла, не применяй принудительный checkout.
- После **успешного** обновления для возврата ровно на один шаг выполни `bash "$D/run.sh" rollback`. При автоматическом откате предыдущий успешный шаг остаётся доступен, второй откат обычно не нужен. Не трогай каталог `backup-<id>` до завершения восстановления. Зафиксируй исправление или revert в main до возобновления webhook. Следующий push снова берёт текущую main.
- Если сбоит PM2, останови цикл `pm2 stop myapp` и проверь `"$N22" --check "$P/app.js"`, зависимости и конфигурацию. При исправных файлах и старом recovery config используй аварийный блок ниже. Если регистрации myapp уже нет, пропусти только `pm2 delete myapp`. Этот путь временно возвращает `autorestart: false`. Не сохраняй эту конфигурацию и не восстанавливай весь старый PM2 dump вслепую.

```bash
(
  set -euo pipefail
  cd "$P"
  "$N22" --input-type=module -e "await import('mongoose')"
  pm2 delete myapp
  pm2 start "$HOME/myapp-recovery.config.cjs" --only myapp
  sleep 20
  pm2 list
  test "$(readlink -f "/proc/$(pm2 pid myapp)/exe")" = "$N22"
  curl -fsS --max-time 5 http://127.0.0.1:3000/api/auth/health
  curl -fsS --max-time 10 https://cloudcompliance.duckdns.org/api/jarvis/ -o /dev/null
)
```

После возврата к старому коду без `/api/ready` проверяй его как в разделе 3 и выполни `scripts/check-ec2.js --mongo` через Node 24 из каталога агента. В штатной конфигурации повтори `bash "$D/run.sh" verify`. Не запускай агент для диагностики. Вне рабочих часов дождись таймера. Для возврата Nginx восстанови сохранённые nginx.conf и HTTPS vhost на исходные места в закрытом терминале, проверь `sudo nginx -t` перед `sudo systemctl reload nginx`. Не поднимай старый обработчик без HMAC. При проблемах с unit используй его резервную копию по инструкции JARVIS.

Перед повторным включением проверь файлы `pending`, `running` и `deferred`. При наличии маркера после рестарта может последовать обработка последней main. Если версия ещё не исправлена, оставь hook остановленным. При изменении состава процессов ещё раз выполни проверки перед сохранением PM2.

# JARVIS на Amazon Linux 2023

Для текущего сервера используй [процедуру деплоя и отката Cloud Compliance](../../../ops/ec2/README_RU.md). Здесь описана проверка существующего расписания и отдельная настройка службы перед включением webhook. Команды рассчитаны на `ec2-user`. Изменения на EC2 требуют предварительного согласования.

## Круглосуточный доступ

[Вход](https://cloudcompliance.duckdns.org/api/jarvis/) и [мониторинг](https://cloudcompliance.duckdns.org/api/jarvis/?monitor=1) обслуживает `myapp` с Node.js 22.20.0. Когда агент остановлен, открывается обычный рабочий стол в режиме «Только просмотр». На нём видны карточки ECN, обсуждения, список файлов, задачи, уведомления, согласования и [результаты Follow-up Agent](https://cloudcompliance.duckdns.org/api/jarvis/app/jarvis/followup-agent). Статусы поручений отражают последний снимок. На панели указано время синхронизации. В мониторинге можно отдельно найти комментарии по автору или тексту.

Страница просмотра обращается только к защищённым GET-маршрутам `/api/jarvis/saved/api/`. Сервер читает активную версию данных из MongoDB, временно открывает их в SQLite в памяти и освобождает её через две минуты простоя. Просмотр не запускает службу, не отмечает комментарии прочитанными и не вызывает ИИ. После запуска агента перезагрузи страницу для перехода в рабочий режим.

Чат, изменение данных, открытие самих файлов, новый анализ и отправки требуют работающего `jarvis-ecn.service`. Основное приложение проксирует их на `127.0.0.1:4310`. Пароль JARVIS даёт доступ к разрешённым действиям, включая отправку данных в Smartsheet. Если раньше его использовали только для просмотра, смени его.

### HTTPS и Nginx

Передавай `/api/jarvis/` со всеми вложенными путями в `myapp` через существующий маршрут `/api/`. Сохрани заголовки запроса `Origin`, `Cookie`, `X-ECN-UI` и ответа `Set-Cookie`. Оставь порт 4310 закрытым извне. Прямое подключение Nginx к нему обойдёт вход по паролю.

Если Nginx отклоняет вложения с кодом 413 или прерывает долгие операции с кодом 504, проверь лимиты для маршрута JARVIS. Для файла до 30 МБ с полями формы и долгого анализа можно использовать `client_max_body_size 32m;`, `proxy_read_timeout 300s;` и `proxy_send_timeout 300s;`. Перед повторной отправкой проверь результат первой попытки в журнале.

## Расписание

На действующем EC2 управление остаётся за `jarvis-hours.timer` и `jarvis-hours.service`. Отдельный автозапуск агента выключен. Эталонные файлы таймера и его обработчика из коммита `f191f67` приведены для сверки. Копировать их поверх действующей конфигурации не нужно.

- По будням в 08:00 по Нью-Йорку таймер запускает агент, в 18:00 останавливает. При остановке служба может завершать текущие операции до 300 секунд. Часовой пояс сервера менять не нужно.
- `OnBootSec=30s` запускает повторную сверку после загрузки. [Persistent=true](https://man7.org/linux/man-pages/man5/systemd.timer.5.html) учитывает пропущенные срабатывания. Обработчик заново проверяет время Нью-Йорка при каждом вызове, включая смену летнего времени.
- В репозитории раньше была инструкция отключить таймер и включить службу постоянно. Эту процедуру больше не применяй. Прежняя строка `workspace 24/7` в журнале приложения сообщает о режиме программы и не подтверждает состояние таймера.

После распаковки проверенных шаблонов в `/home/ec2-user/deploy-webhook/ec2/systemd` по основной инструкции сверь установленную конфигурацию. Скрипт `install.sh` новой версии выполняет только проверки после обновления проекта. При первой настройке не вызывай старый установщик из рабочего дерева.

```bash
(
  set -eu
  cd /home/ec2-user/deploy-webhook/ec2/systemd
  TZ=America/New_York date
  systemctl list-timers --all jarvis-hours.timer --no-pager
  systemctl show -p FragmentPath -p DropInPaths -p UnitFileState -p ActiveState \
    jarvis-hours.timer jarvis-hours.service jarvis-ecn.service
  for name in jarvis-hours.timer jarvis-hours.service; do
    cmp "$name" "$(systemctl show -p FragmentPath --value "$name")"
    test -z "$(systemctl show -p DropInPaths --value "$name")"
  done
  systemd-analyze verify "$PWD/jarvis-ecn.service" "$PWD/jarvis-hours.service" "$PWD/jarvis-hours.timer"
  test "$(systemctl is-enabled jarvis-hours.timer)" = enabled
  systemctl is-active jarvis-hours.timer
)
```

При любом расхождении останови процедуру и проверь локальные настройки в защищённом терминале. Вывод `systemctl cat` может содержать секреты. Сохрани назначение и параметры действующих файлов. Если в момент сверки агент работает, дождись завершения отправок. Не вызывай `jarvis-hours.service` вручную для проверки.

## Защита запуска

Перед активацией webhook проверь `jarvis-ecn.service`. Шаблон задаёт Node.js 24.24.0, `JARVIS_WORK_HOURS_ONLY=true` и [ExecCondition](https://man7.org/linux/man-pages/man5/systemd.service.5.html). При попытке запуска вне рабочего времени условие возвращает 1, и systemd пропускает запуск. Это защищает и от отложенного автоматического рестарта после 18:00. Таймер по-прежнему отвечает за остановку.

Если действующий файл совпадает с шаблоном и нет переопределений, пропусти замену. Иначе сначала просмотри оба файла локально на сервере, особенно `User`, `WorkingDirectory`, `Environment`, `ExecStartPre`, `ExecStart` и параметры остановки. При наличии дополнительных настроек перенеси защиту в локальный вариант после отдельной проверки. Следующие команды подходят только для стандартного файла без локальных настроек после согласования замены. Они сохраняют копию и загружают конфигурацию systemd без запуска или перезапуска агента.

```bash
(
  set -eu
  cd /home/ec2-user/deploy-webhook/ec2/systemd
  unit=/etc/systemd/system/jarvis-ecn.service
  test "$(systemctl show -p FragmentPath --value jarvis-ecn.service)" = "$unit"
  test -f "$unit" && test ! -L "$unit" || exit 1
  test -z "$(systemctl show -p DropInPaths --value jarvis-ecn.service)"
  test "$(systemctl is-enabled jarvis-hours.timer)" = enabled
  systemctl is-active --quiet jarvis-hours.timer
  case "$(systemctl show -p UnitFileState --value jarvis-ecn.service)" in
    static|disabled) ;;
    *) exit 1 ;;
  esac
  grep -q '^ExecCondition=.*TZ=America/New_York' jarvis-ecn.service
  systemd-analyze verify "$PWD/jarvis-ecn.service"
  backup=$(sudo mktemp -d /root/jarvis-ecn.XXXXXXXX)
  sudo cp -a "$unit" "$backup/"
  printf 'Backup %s\n' "$backup"
  sudo install -o root -g root -m 0644 jarvis-ecn.service "$unit"
  sudo systemctl daemon-reload
  cmp jarvis-ecn.service "$unit"
  systemctl show -p ExecCondition --value jarvis-ecn.service | grep -Fq 'TZ=America/New_York'
  systemctl is-active jarvis-hours.timer
)
```

Если проверка не прошла, оставь webhook отключённым. Для восстановления файла укажи сохранённый путь вместо `XXXXXXXX` и выполни согласованный возврат. Затем проверь таймер и состояние агента по расписанию.

```bash
sudo cp -a /root/jarvis-ecn.XXXXXXXX/jarvis-ecn.service /etc/systemd/system/jarvis-ecn.service &&
sudo systemctl daemon-reload &&
systemctl is-active jarvis-hours.timer
```

## Проверки без запуска агента

```bash
cd /home/ec2-user/project/agents/ecn-agent
NODE24=/home/ec2-user/.nvm/versions/node/v24.24.0/bin/node
"$NODE24" --use-system-ca scripts/check-ec2.js
"$NODE24" --use-system-ca scripts/check-ec2.js --mongo
```

Первая команда проверяет зависимости и настройки. Вторая дополнительно читает метаданные базы знаний и рабочей очереди. Она не выполняет синхронизацию, миграцию или отправку. Проверь, что сохранены `agents/ecn-agent/.env` с правами 0600, `JARVIS_ENABLED=true`, хранилища `ECN_KNOWLEDGE_STORAGE=mongo`, `ECN_OPERATIONS_STORAGE=mongo` и база `ECN_KNOWLEDGE_MONGO_DB=jarvis_ecn`. Агент читает `ECN_KNOWLEDGE_MONGO_URI` или `DATABASE_URL`, при их отсутствии использует `DATABASE_URL` из корневого `.env`. Содержимое файлов не публикуй.

После согласованного обновления проверь публичные ответы без пароля. Ожидаемые коды по порядку — 200, 401, 401.

```bash
for route in '' snapshot app/api/state; do
  curl --max-time 10 -sS -o /dev/null -w '%{http_code}\n' "https://cloudcompliance.duckdns.org/api/jarvis/$route"
done
systemctl show -p ActiveState -p SubState -p NRestarts jarvis-ecn.service
```

При 404 проверь маршрутизацию Nginx. При 503 проверь права на файл пароля и доступ к MongoDB. Вне смены ожидается `inactive`, во время смены — `active`. В случае сбоя просматривай журнал только на защищённом терминале. Не запускай отдельный экземпляр через PM2 или `npm start`.

## Пароль при первом включении

Для нового сервера или плановой смены пароля под `ec2-user` используй Node.js 22.20.0. При обычном деплое повторная настройка не требуется.

```bash
cd /home/ec2-user/project &&
/home/ec2-user/.nvm/versions/node/v22.20.0/bin/node script/jarvisPassword.js --custom
```

Ввод скрыт. Минимум 8 символов, максимум 72 байта в UTF-8. Файл `~/.config/jarvis/dashboard.json` хранит хеш с солью и должен читаться только владельцем. Для замены существующего пароля добавь `--rotate`. Смена завершает действующие сессии. Не передавай пароль в командной строке, Git, URL или логах.

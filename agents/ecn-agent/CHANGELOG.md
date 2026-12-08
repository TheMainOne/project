# История изменений ECN Agent

## v0.9.2 · Архив ECN

В Command Center появился ручной разбор закрытых ECN по площадке и дате. В карточке показаны результаты согласования, разделы процедур и примеры с другим исходом. Проверенные выводы можно отредактировать, опубликовать группой и отозвать. На странице согласования похожей заявки теперь видны опубликованные прецеденты со ссылками на оригиналы. Новый переключатель — `JARVIS_ARCHIVE_ENABLED`. [Включение и порядок работы](README_RU.md#архив-ecn)

| Часть выпуска | Файлы |
| --- | --- |
| Чтение архива, сравнение с процедурой, публикация и история | `src/archive/reader.js`, `src/archive/analysis.js`, `src/archive/service.js` |
| Ручной запуск, политика и API Command Center | `src/server.js`, `src/config.js`, `src/http.js`, `src/core/dashboard-api.js`, `src/core/orchestrator.js`, `src/core/policy-engine.js` |
| Поиск прецедентов и работа с процедурами | `src/ai/knowledge.js`, `src/ai/context.js`, `src/approvals.js`, `src/routing/evidence.js`, `src/smartsheet.js`, `src/sap/service.js` |
| Панель архива и просмотр в согласованиях | `public/archive.html`, `public/archive.js`, `public/archive.css`, `public/jarvis.html`, `public/jarvis.js`, `public/approvals.js` |
| Проверки | `tests/archive.test.js`, `tests/archive-server.test.js`, `tests/support/archive-fixture.js`, `tests/support/jarvis-sandbox.js`, `tests/support/jarvis-mock-api.js` |

До изменений прошли 399 тестов проекта, после — 406. В Edge на синтетическом архиве проверены выбор площадки, правка, публикация, появление примера на странице согласования и отзыв. Схема чтения сверена с 70 колонками рабочего архива.

## v0.9.1 · Отправка ECN без обсуждений

Заявку с пустым списком обсуждений или вложений можно отправить на согласование. Агент распознаёт пустую страницу с номером `0`, которую возвращает Smartsheet. Если Smartsheet вернёт неполный список, панель покажет причину остановки до отправки.

## v0.9.0 · Память согласований

На странице **На согласование** и в редакторе Command Center можно запомнить выбранных людей и причину для одной ECN. После перезапуска агент восстанавливает выбор. При изменении материала, источников или доступности контакта он показывает причину пересмотра. Повторение маршрута на двух разных ECN позволяет предложить правило. Координатор видит условия и примеры, подтверждает новую версию и при необходимости отзывает её. В реестре есть ссылки на источники и ECN, где агент показал правило. [Инструкция запуска и работы](README_RU.md#память-согласований)

| Назначение | Новые файлы | Изменённые файлы |
| --- | --- | --- |
| Память решений, версии, выбор по условиям и аудит | `src/approval-memory.js` | `src/approvals.js`, `src/routing/service.js` |
| API, конфигурация и сверка подготовленных действий | | `src/http.js`, `src/config.js`, `src/core/action-executor.js`, `src/core/orchestrator.js`, `.env.example` |
| Форма поправки и просмотр правил | `public/approval-memory.js` | `public/approval-form.js`, `public/approval-routing.css`, `public/approvals.html`, `public/approvals.js`, `public/jarvis.js` |
| Синтетические проверки | `tests/approval-memory.test.js`, `tests/approval-memory-server.test.js` | `tests/support/jarvis-sandbox.js` |
| Версия и документация | | `package.json`, `README_RU.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `CHANGELOG.md` |

**Совместимость.** Флаг `JARVIS_APPROVAL_MEMORY_ENABLED` по умолчанию выключен. Сервис переиспользует локальную базу, справочник Smartsheet, существующую форму, проверку маршрута, очередь записи и квитанцию отправки. Включение памяти сохраняет действующие черновики по ECN без поправок. Исходную рекомендацию можно открыть рядом с личным решением. [Устройство и границы хранения](ARCHITECTURE.md#личная-память-согласований)

**Проверка.** До изменений в проекте проходили 386 тестов, после изменений прошли 395. Новые сценарии покрывают повторный разбор, перезапуск, снятие и замену контактов, конфликт с процедурой, изменение материала и вложения, устаревший черновик, гонку двух экземпляров, версионирование и отзыв правила. В Edge на искусственных ECN проверены обе формы, применение правила на третьей заявке, аудит и отзыв на широком и узком экранах. Подтверждение отправки проверено через тестовый API Smartsheet.

**Границы.** Правила действуют для Pre-Approval. Поиск требует совпадения нормализованного текста описания, площадки и типа ECN. Отличающиеся характеристики и новые документы требуют сверки. После перехода заявки из Initial Review её сохранённое решение остаётся историческим примером. Следующий сценарий — поправки к шагам плана SAP. [Дорожная карта](ROADMAP.md#v09--приватная-память-и-исправления)

## v0.8.3 · Синхронизация вложений

Агент проверяет исходный комментарий, если общий список вложений содержит файл без доступного обсуждения. После подтверждённого ответа Smartsheet `404 / 1006` он сохраняет доступные ECN и показывает в панели количество файлов, ожидающих привязки. При изменении листа во время проверки монитор один раз перечитывает снимок. Обычный запуск через npm использует доверенные системные сертификаты. [Как проходит проверка](README_RU.md#как-получаются-комментарии-и-вложения)

## v0.8.2 · Communication Agent

В **Follow-up** открытые вопросы видны с первой сверки. Если ответ на один вопрос поступил по почте, в Teams, по телефону или на встрече, координатор отмечает его в панели или через Telegram. Агент пересчитывает напоминание, отзывает прежнее предложение и продолжает ждать ответы по остальным вопросам. Отметку можно отменить после перезапуска. Черновики писем учитывают получателя, выбранный тон, приветствие и подпись. [Включение и работа с перепиской](README_RU.md#communication-agent)

| Назначение | Созданы в этом этапе | Изменены в этом этапе |
| --- | --- | --- |
| Вопросы, подтверждения и настройки пользователя | `src/communication/topics.js`, `src/communication/store.js` | `src/ai/followup-analysis.js`, `src/followups.js`, `src/store.js` |
| Политика, квота и проверка отправки | | `src/core/policy-engine.js`, `src/core/ai-budget.js`, `src/core/task-store.js`, `src/core/action-executor.js`, `src/core/orchestrator.js`, `src/comment-service.js`, `src/server.js`, `src/config.js`, `.env.example` |
| Панель и локальный API | `public/communication.js` | `public/followups.html`, `public/followups.js`, `public/styles.css`, `public/jarvis.js`, `src/http.js` |
| Уведомления и ответы через Telegram | | `src/notifications/feed.js`, `src/telegram/commands.js`, `src/telegram/conversation.js` |
| Проверки на синтетической переписке | `tests/communication-server.test.js`, `tests/support/communication-fixture.js` | `tests/followups.test.js`, `tests/telegram.test.js`, `tests/support/jarvis-sandbox.js`, `tests/support/jarvis-mock-api.js` |
| Версия и инструкции | | `package.json`, `README_RU.md`, `TELEGRAM_RU.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `CHANGELOG.md` |

**Проверка.** До изменений в проекте проходили 366 тестов, после реализации — 380, включая 292 теста ECN Agent. Проверены частичный ответ из другой ветки и другого канала, конкурирующее подтверждение, неоднозначный адресат, отмена отметки, перезапуск, отключение функций, квота, автоотправка и восстановление по квитанции через mock API. В Edge проверены переход из Command Center, закрытие и возврат отдельного вопроса, редактирование и копирование письма, настройки и форма на узком экране.

**Границы этапа.** Автоматический анализ зависит от качества классификации настроенной модели. Точность на рабочей переписке требует отдельной проверки на размеченных обезличенных примерах. Внешний ответ учитывается после регистрации координатором. Уже принятый Smartsheet запрос может успеть опередить отметку. Неопределённая отправка требует сверки. Следующий этап — приватные поправки координатора к решениям по отдельным ECN. [Архитектура](ARCHITECTURE.md#вопросы-и-ответы-по-ecn) · [План развития](ROADMAP.md)

## v0.8.1 · План действий в SAP

В карточке ECN появилась вкладка **План SAP**. Она показывает операции по материалам и заводам, проверяемые поля, выдержки из процедур и факты заявки. При расхождении общей процедуры и заводского исключения доступны исходные заключения, замечания и исправления. При недостатке сведений агент задаёт вопрос координатору. Вкладку включает `JARVIS_SAP_PLAN_ENABLED`, фоновую подготовку — `JARVIS_AUTO_SAP_PLANS` при включённом JARVIS. [Порядок работы](README_RU.md#план-действий-в-sap)

| Назначение | Созданы в v0.8.1 | Изменены в v0.8.1 |
| --- | --- | --- |
| Источники, план и сохранение по версиям | `src/sap/sources.js`, `src/sap/planner.js`, `src/sap/service.js` | `src/ai/context.js`, `src/ai/attachments.js`, `src/ai/reviews.js`, `src/routing/evidence.js` |
| Общий процесс независимой проверки | `src/core/independent-review.js` | `src/routing/workflow.js` |
| Лимиты, регистрация специалиста, API и настройки | — | `src/core/ai-budget.js`, `src/core/task-store.js`, `src/core/policy-engine.js`, `src/core/orchestrator.js`, `src/http.js`, `src/server.js`, `src/config.js`, `.env.example` |
| Вкладка карточки и переход из Command Center | `public/sap-plan.js` | `public/review.js`, `public/app.js`, `public/index.html`, `public/jarvis.js`, `public/row-dialog.css` |
| Проверки источников, исключений, восстановления и серверного маршрута | `tests/sap-plan.test.js`, `tests/sap-state.test.js`, `tests/sap-server.test.js`, `tests/support/sap-fixture.js` | `tests/support/jarvis-sandbox.js`, `tests/support/jarvis-mock-api.js` |
| Версия, запуск и документация | — | `package.json`, `README_RU.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `CHANGELOG.md` |

Проверены 20 сценариев SAP на синтетических заявках и имитации ответов модели. В браузере проверены переход из Command Center, таблица, доска карточек, вопрос о заводе и исправление плана по локальному исключению. Точность рекомендаций на рабочей истории требует отдельной оценки по заранее размеченным обезличенным ECN. Фактические мастер-данные и применимость процедуры координатор сверяет в SAP. При обрыве после отправки запроса и до сохранения ответа повтор этой стадии может потребовать ещё одного оплачиваемого запроса.

## v0.8.0 · Проверка маршрута согласований

Для номерных заявок в Initial Review доступны три этапа согласования с фактами и правилами по каждому отделу, выбор вложений и независимая проверка сложных случаев. Для простого CSD автоматически отмечается Engineering. Координатор редактирует получателей Pre-Approval и подтверждает запись в Smartsheet. Функция включается через `JARVIS_APPROVAL_REVIEW_ENABLED`. [Порядок работы](README_RU.md#маршрут-по-трём-этапам)

| Назначение | Файлы |
| --- | --- |
| Правила, источники, проверяющий и сохранение разбора | `src/routing/evidence.js`, `reviewer.js`, `workflow.js`, `service.js` |
| Общая квота фонового анализа и маршрута после автонумерации | `src/core/ai-budget.js`, `src/core/task-store.js`, `src/store.js` |
| Подбор, проверка версии и подтверждение | `src/approvals.js`, `smartsheet.js`, `http.js`, `config.js`, `src/core/action-executor.js`, `orchestrator.js` |
| Общая форма маршрута в панели и Command Center | `public/approval-routing.js`, `approval-routing.css`, `approvals.js`, `approvals.html`, `jarvis.js`, `jarvis.html` |
| Размеченные примеры, восстановление и сквозной сценарий | `tests/fixtures/approval-routing.labels.json`, `tests/approval-routing.test.js`, `tests/approval-routing-state.test.js`, `tests/approval-routing-server.test.js`, `tests/support/jarvis-sandbox.js`, `jarvis-mock-api.js` |

## v0.7.0 · Telegram для JARVIS

Добавлены уведомления о новых активных ECN, разборах, готовых согласованиях, сообщениях и follow-up. Бот принимает запросы на русском и английском, умеет уточнять задачу, возвращать источники и сохранять напоминания. Комментарий или список согласующих можно исправить в Command Center и подтвердить в любом из двух интерфейсов. Telegram по умолчанию выключен. [Настройка и примеры](TELEGRAM_RU.md)

### Созданные файлы

| Назначение | Файлы |
| --- | --- |
| События и доставка | `src/notifications/feed.js`, `src/telegram/api.js`, `src/telegram/ledger.js`, `src/telegram/service.js` |
| Команды, уточнение и кнопки | `src/telegram/commands.js`, `src/telegram/conversation.js` |
| Проверки канала и одновременных действий через два интерфейса | `tests/telegram.test.js`, `tests/telegram-server.test.js` |
| Подключение отдельного бота, настройка и диагностика | `TELEGRAM_RU.md` |

### Изменённые файлы

| Назначение | Файлы |
| --- | --- |
| Подключение и состояние | `.env.example`, `package.json`, `src/config.js`, `src/server.js`, `src/http.js`, `src/store.js`, `src/approvals.js`, `src/followups.js` |
| Общие версии предложений и редактор | `src/core/action-executor.js`, `src/core/dashboard-api.js`, `public/jarvis.js`, `public/approval-form.js` |
| Приёмка и синтетические API | `tests/jarvis-actions.test.js`, `tests/followups.test.js`, `tests/support/jarvis-sandbox.js`, `tests/support/jarvis-mock-api.js` |
| Документация | `README_RU.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `CHANGELOG.md` |

Сценарии приёмки включают восстановление напоминаний, отказ чужой паре, протухшую кнопку, изменение задачи, исправление вручную и конкурирующие подтверждения. При потере ответа Telegram на отправку агент показывает неподтверждённую доставку. Сверка записей в Smartsheet остаётся в журнале действий.

До изменений проходили 226 тестов агента и 314 тестов проекта. После изменений прошли 245 тестов агента и 333 теста проекта, в общий комплект входят тесты агента. Сквозной тест останавливает процесс, добавляет ECN в синтетический лист, запускает агент, нажимает «Напомнить завтра» и после ещё одного запуска получает напоминание. В Edge проверены правка точного черновика по ссылке, выбор другого подразделения и открытие источников. Проверки JARVIS используют синтетические ответы внешних API.

## v0.6.0 · JARVIS Core

Монитор создаёт постоянную задачу разбора при появлении или изменении активного пронумерованного ECN. В Command Center можно открыть основания анализа, назначить срок, отредактировать комментарий или адресатов и подтвердить запись в Smartsheet. Действия, ждущие решения или сверки результата, доступны через фильтр. Фоновый подбор Pre-Approval для всех Initial Review включается отдельно и охватывает заявки с ручными номерами.

### Созданные файлы

Все пути указаны относительно `agents/ecn-agent/`.

| Назначение | Файлы |
| --- | --- |
| События, очередь, сроки, зависимости и лимиты | `src/core/task-store.js` |
| Оркестратор и обработчик существующего AI Review | `src/core/orchestrator.js`, `src/core/agent-registry.js` |
| Политика и исполнение подтверждённого предложения | `src/core/policy-engine.js`, `src/core/action-executor.js` |
| Локальный HTTP API | `src/core/dashboard-api.js` |
| Command Center и общий редактор согласующих | `public/jarvis.html`, `public/jarvis.css`, `public/jarvis.js`, `public/approval-form.js` |
| Проверки очереди, AI-разбора, квоты и согласующих | `tests/jarvis-store.test.js`, `tests/jarvis-workflow.test.js`, `tests/jarvis-approval-preparation.test.js` |
| Проверки HTTP, подтверждений, запуска и восстановления процесса | `tests/jarvis-http.test.js`, `tests/jarvis-actions.test.js`, `tests/jarvis-server.test.js` |
| Изолированная копия приложения и синтетические ответы API для сквозного теста | `tests/support/jarvis-sandbox.js`, `tests/support/jarvis-mock-api.js` |
| Документация | `ARCHITECTURE.md`, `ROADMAP.md`, `CHANGELOG.md` |

### Изменённые файлы

| Назначение | Файлы |
| --- | --- |
| Версия, параметры, запуск и остановка | `package.json`, `.env.example`, `src/config.js`, `src/server.js` |
| Транзакционная публикация снимка и маршруты локальной панели | `src/store.js`, `src/http.js` |
| Чтение актуальной строки, проверка перед отправкой, подготовка и сверка контактов | `src/smartsheet.js`, `src/smartsheet-write.js`, `src/approvals.js` |
| Выбор источников, опубликованная редакция знаний, AI endpoint и идентичность кеша | `src/ai/context.js`, `src/ai/knowledge.js`, `src/ai/openai.js`, `src/ai/reviews.js`, `src/ai/followup-analysis.js` |
| Вход в JARVIS и переиспользование редактора согласующих | `public/index.html`, `public/app.js`, `public/approvals.js` |
| Запуск и данные для модели | `README_RU.md`, `AI_RU.md` |

### Проверка выпуска

Исходное состояние — ветка `main`, коммит `4c98b47`, все 193 теста ECN Agent проходили. После изменений на Node.js 24.11.1 прошли 226 из 226 тестов агента и 314 из 314 тестов всего репозитория.

В сквозной проверке обычный `src/server.js` запустился во временной копии с новой SQLite и подменёнными API. Результат анализа дошёл до панели, подтверждение и срок задачи сохранились при перезапуске. Два подтверждённых действия дали по одной внешней записи в синтетическом листе. Повторные клики сохранили те же квитанции. В Chrome отдельно проверены редактирование комментария и согласующих, фильтры и срок при ширине экрана 1440 и 390 пикселей. Полный набор агента запускает `npm.cmd --prefix agents/ecn-agent test`, общую регрессию из корня проекта — `npm.cmd test`.

Рабочие ключи, лист и платный AI-сервис для этих проверок не требуются. Для ввода в эксплуатацию используются флаги из [README_RU.md](README_RU.md). Риски повторного платного анализа после аварии, утраты внешней квитанции и восстановления из резервной копии описаны в [ARCHITECTURE.md](ARCHITECTURE.md).

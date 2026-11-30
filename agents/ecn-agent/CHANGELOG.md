# История изменений ECN Agent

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

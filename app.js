import "dotenv/config";
import express from "express";
import morgan from "morgan";
import cors from "cors";
import mongoose from "mongoose";
import errorHandler from "./middlewares/errorHandler.js";
import authRouter from "./api/auth.js";
import { createReadinessHandler } from "./api/ready.js";
import clientRouter from "./api/clientRoutes.js";
import adminUsersRouter from "./api/adminUsers.js";
import aiwStatsRouter from "./api/aiwStats.js";
import telemetryRouter from "./api/telemetry.js";
import leadsRouter from "./api/leads.js";
import itemsRouter from "./extensions/api/items.js";
import sendTelegramMessage from "./services/telegramNotify.js";
import widgetRouter from "./api/widget/widget.js";
import retrieveRouter from "./api/widget/aiwSearch.js";
import chatRouter from "./api/widget/aiwChat.js";
import widgetDemoScriptRouter from "./api/widget/demoScript.js";
import notificationDestinationsRouter from "./api/notificationDestinations.js";
import complianceSuppliersRouter from "./extensions/sf-compliance/api/complianceSuppliers.js";
import complianceRouter from "./extensions/sf-compliance/api/compliance.js";
import complianceExtRouter from "./extensions/api/complianceExt.js";
import ecnExtRouter from "./extensions/api/ecnExt.js";
import { createJarvisRouter } from "./api/jarvis.js";
import complianceDocumentsRouter from "./extensions/api/complianceDocuments.js";
import complianceAssertionsRouter from "./extensions/api/complianceAssertions.js";
import complianceCoverageRouter from "./extensions/api/complianceCoverage.js";
import complianceDashboardRouter from "./extensions/api/complianceDashboard.js";
import telegramRouter from "./services/telegram/telegram.js";
import Notification from "./models/Notification.js";
import NotificationDestination from "./models/NotificationDestination.js";
import { startTelemetryRetentionJob } from "./cron/telemetryRetention.js";
import createBot from "./src/bot.js";
import path from "path";
import { randomUUID } from "crypto";
import { webhookCallback } from "grammy";
import { fileURLToPath } from "url";

// mongoose query logging (for debugging)
mongoose.set("debug", false);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function setAiwStaticCacheHeaders(res, filePath) {
  const normalized = String(filePath || "").replace(/\\/g, "/");

  const isCriticalEntry =
    normalized.endsWith("/widget-loader.js") ||
    normalized.endsWith("/widget-frame.html") ||
    (normalized.endsWith("/widget.js") && !normalized.includes("/releases/"));

  if (isCriticalEntry) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    return;
  }

  if (normalized.includes("/releases/")) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return;
  }

  if (normalized.includes("/assets/")) {
    res.setHeader("Cache-Control", "public, max-age=86400");
    return;
  }

  res.setHeader("Cache-Control", "public, max-age=3600");
}

/* ======================
   Bot env/config
====================== */
const BOT_TOKEN = process.env.AD_BOT_TOKEN;
const BASE_URL = process.env.BASE_URL || "";
const PUBLIC_IP = process.env.PUBLIC_IP || "";
if (!BOT_TOKEN) {
  console.error("AD_BOT_TOKEN is required");
  process.exit(1);
}
/* ====================== */

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', true);
app.get("/api/ready", createReadinessHandler(mongoose.connection));
// Private site, with its own session, request parser and origin checks.
app.use("/api/jarvis", createJarvisRouter({ getClient: () => mongoose.connection.getClient() }));
app.use(morgan("tiny", {
  skip: (req) => req.originalUrl.startsWith("/api/telemetry"),
}));

app.use((req, res, next) => {
  // Уникальный traceId для запроса
  const traceId = randomUUID();
  const t0 = Date.now();

  // Сохраним немного контекста
  req.__trace = {
    id: traceId,
    start: t0,
    baseUrl: req.baseUrl,
    originalUrl: req.originalUrl,
    pid: process.pid,
    port: process.env.PORT || "unknown",
  };

  // Когда ответ уходит — поставим системные заголовки
  res.on("finish", () => {
    // ничего — всё проставим прямо в хендлере
  });

  next();
});


// Явная обработка preflight для всех путей
const corsOptions = {
  origin: true, // эхо Origin
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "Origin",
    "Accept",
    "X-AIW-Site",
    "X-AIW-Visitor",
    "X-AIW-Session",
  ],
  credentials: false,
};

app.use(cors(corsOptions));
app.use(express.json({ limit: '1mb' }));
app.options("*", cors(corsOptions));

/* ======================
   Mongo + Bot + Webhook
====================== */
const uriDB = process.env.DATABASE_URL;

mongoose
  .connect(uriDB, { dbName: "materials_reader" })
  .then(async () => {
    // Инициализируем индексы для outbox-уведомлений
    await NotificationDestination.createCollection().catch(() => {});
    await NotificationDestination.syncIndexes();
    await Notification.createCollection().catch(() => {});
    await Notification.syncIndexes();
    startTelemetryRetentionJob();
    // создаём бота только ПОСЛЕ подключения к Mongo
    const bot = createBot(BOT_TOKEN);

    app.post("/bot/webhook", (req, res, next) => {
      // Разрешаем ручной "пинг", чтобы не валить grammy тестовым телом
      if (req.body && req.body.ping) {
        return res.status(200).json({ ok: true });
      }
      return webhookCallback(bot, "express")(req, res, next);
    });

    // статические файлы
    app.use("/uploads", express.static("uploads"));
    

    //  API роуты
    app.use("/api/auth", authRouter);
    app.use("/api/clients", clientRouter);
    app.use("/api/users", adminUsersRouter);
    app.use("/api/statistic", aiwStatsRouter);
    app.use("/api/notification-destinations", notificationDestinationsRouter);
    app.use("/api/telemetry", telemetryRouter);
    app.use("/api/leads", leadsRouter);
    app.use("/api/items", itemsRouter);
    app.use("/api/widget", widgetDemoScriptRouter);
    app.use("/api/telegram", telegramRouter);

    // роуты из расширения sf-compliance
    app.use("/api/compliance-documents", complianceDocumentsRouter);
    app.use("/api/compliance-assertions", complianceAssertionsRouter);
    app.use("/api/compliance/ext", complianceExtRouter);
    app.use("/api/ecn/ext", ecnExtRouter);
    app.use("/api/compliance", complianceRouter);
    app.use("/api/compliance-suppliers", complianceSuppliersRouter);
    app.use("/api/compliance-coverage", complianceCoverageRouter);
    app.use("/compliance-dashboard", express.static(path.join(__dirname, "extensions/sf-compliance/dashboard")));
    app.use("/api/compliance-dashboard", complianceDashboardRouter);

const aiwRouter = express.Router();

aiwRouter.use(chatRouter);     // /chat
aiwRouter.use(retrieveRouter); // /search, ...
aiwRouter.use(widgetRouter);   // /widget-config и т.п.


app.use("/aiw", express.static(path.join(__dirname, "cdn/aiw"), {
  etag: true,
  lastModified: true,
  setHeaders: setAiwStaticCacheHeaders,
}));
app.use("/aiw", aiwRouter);
app.use("/api/aiw", aiwRouter);
    
        // AIW-роуты (из server-aiw.js)
    // app.get("/ping", (req, res) => res.json({ ok: true, t: Date.now() }));
    // app.use("/aiw", express.static(path.join(__dirname, "cdn/aiw")));
    // app.use("/api/aiw", chatRouter);  // если тебе нужно дублировать
    // app.use("/aiw", retrieveRouter);  // /aiw/search и т.п.
    // app.use("/aiw", widgetRouter);    // /aiw/widget-config и т.п.

    // error handlers
    app.use(errorHandler);
    app.use((_, res, __) => {
      res.status(404).json({
        status: "error",
        code: 404,
        message: "Use api on routes: /api/materials",
        data: "Not found",
      });
    });

    // запускаем HTTP-сервер
    app.listen(PORT, async () => {
      console.log(
        `Database connection successful. Use our API on port: ${PORT}`
      );

      if (!BASE_URL) {
        console.warn("BASE_URL not set — webhook won't be configured.");
        console.warn(
          "For local dev, use ngrok and set BASE_URL to its https URL."
        );
        return;
      }

      try {
        // ставим webhook
        const options = {
          drop_pending_updates: true,
        };
        if (PUBLIC_IP) options.ip_address = PUBLIC_IP;

        await bot.api.setWebhook(`${BASE_URL}/bot/webhook`, options);
      } catch (e) {
        console.error("Webhook setup error:", e);
        // ВАЖНО: без fallback на long polling, чтобы не было конфликта режимов
      }
    });
  })
  .catch((err) => {
    console.log(`Server not running. Error message: ${err.message}`);
    process.exit(1);
  });

// глобальные error handlers
process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception:", err);
  sendTelegramMessage(`❗️ Uncaught Exception: ${err.message}`);
  process.exit(1);
});
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
  sendTelegramMessage(`⚠️ Unhandled Rejection: ${reason}`);
});


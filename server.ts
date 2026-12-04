import './backend/src/utils/installAsyncPatch';
import http from 'node:http';
import cookieParser from 'cookie-parser';
import express, { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

import adminRouter from './backend/src/api/adminRouter';
import applicationRouter from './backend/src/api/applicationRouter';
import astroAdminRouter, { nodeAgentRouter } from './backend/src/api/astroAdminRouter';
import authRouter from './backend/src/api/authRouter';
import clientRouter from './backend/src/api/clientRouter';
import daemonRouter from './backend/src/api/daemonRouter';
import spaRouter from './backend/src/api/spaRouter';
import { config } from './backend/src/config/index';
import { db } from './backend/src/database/connection';
import { runMigrations } from './backend/src/database/migrate';
import { runSeeders } from './backend/src/database/seed';
import { attachSessionUser, csrfProtection, formatApiError } from './backend/src/middleware/auth';
import { processManager } from './backend/src/processes/ServerProcessManager';
import { startScheduler, stopScheduler } from './backend/src/scheduler/schedulerEngine';
import { botManager } from './backend/src/services/botManager';
import { logger } from './backend/src/utils/logger';
import { attachWebSocketServer } from './backend/src/websocket/wsServer';

async function bootstrap() {
    await db.init();
    await runMigrations();
    await runSeeders();

    const app = express();
    app.set('trust proxy', 1);
    app.set('view engine', 'ejs');
    app.set('views', config.paths.viewsDir);
    app.disable('x-powered-by');

    app.use(
        helmet({
            contentSecurityPolicy: false, // SPA injects fonts + inline styles/data URIs
            crossOriginEmbedderPolicy: false,
            frameguard: config.allowIframeEmbed ? false : { action: 'sameorigin' },
            referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
            noSniff: true,
        })
    );

    app.use(cookieParser());

    // Keep higher 50MB limit ONLY on explicit file-write & icon endpoints; 10MB globally to block memory DoS
    app.use('/api/client/servers/:server/files/write', express.text({ type: '*/*', limit: '50mb' }));
    app.use(express.json({ limit: '10mb' }));
    app.use(express.text({ type: 'text/plain', limit: '10mb' }));
    app.use(express.urlencoded({ extended: true, limit: '10mb' }));

    // Block accidental source-map exposure in production
    app.use((req, res, next) => {
        if (req.path.endsWith('.map')) {
            res.status(404).end();
            return;
        }
        next();
    });

    app.use(
        express.static(config.paths.frontendPublicDir, {
            etag: true,
            lastModified: true,
            index: false,
            setHeaders: (res, filePath) => {
                if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
                    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
                } else if (/\.(woff2?|ttf|eot|svg|png|jpe?g|ico|gif)$/i.test(filePath)) {
                    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
                }
            },
        })
    );

    app.get('/healthz', async (_req, res) => {
        try {
            await db.query('SELECT 1');
            res.json({
                ok: true,
                mode: 'multi-node',
                db: db.getDriver(),
                version: config.appVersion,
                uptime: Math.floor(process.uptime()),
            });
        } catch (err) {
            res.status(500).json({ ok: false, error: (err as Error).message });
        }
    });

    app.use(attachSessionUser);
    app.use(csrfProtection);

    app.use('/api/node-agent', nodeAgentRouter);
    app.use(authRouter);
    app.use('/api/client', clientRouter);
    app.use('/api/admin', astroAdminRouter);
    app.use(applicationRouter);
    app.use(daemonRouter);
    app.use('/admin-classic', adminRouter);
    app.use(spaRouter);

    // Global Express 4 error middleware so no route rejection ever hangs or leaks stack traces
    app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
        if (res.headersSent) return;
        const status = Number(err?.status || err?.statusCode || 500);
        const isClientErr = status >= 400 && status < 500;
        if (!isClientErr) {
            logger.error('Unhandled request error', {
                method: req.method,
                path: req.originalUrl,
                err: err?.stack || String(err),
            });
        }
        const message =
            err?.type === 'entity.too.large'
                ? 'Request payload too large. Use the chunked file uploader for large files.'
                : isClientErr
                  ? err?.message || 'Bad request.'
                  : 'An internal server error occurred.';
        if (req.originalUrl.startsWith('/api/') || req.xhr || req.headers.accept?.includes('application/json')) {
            res.status(status).json(formatApiError(status, err?.code || 'ServerError', message));
        } else {
            res.status(status).send(message);
        }
    });

    const httpServer = http.createServer(app);
    // 180s default request timeout (disabled on upload/download streaming routes inside daemonRouter)
    httpServer.requestTimeout = 180_000;
    httpServer.headersTimeout = 60_000;
    httpServer.keepAliveTimeout = 65_000;
    attachWebSocketServer(httpServer);

    processManager.startMonitor();
    startScheduler();
    void botManager.bootAllSavedBots();

    // Periodic expired session cleanup every 15 minutes
    const sessionCleanupTimer = setInterval(() => {
        void db.purgeExpiredSessions();
    }, 15 * 60_000);
    sessionCleanupTimer.unref?.();

    httpServer.listen(config.port, config.host, () => {
        logger.info(`Astro Cloud v4.0 Panel listening on http://${config.host}:${config.port}`, {
            db: db.getDriver(),
            mode: 'multi-node',
            detachOnShutdown: config.detachServersOnShutdown,
        });
    });

    let shuttingDown = false;
    const shutdown = async () => {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info('Graceful shutdown initiated...', { detachServers: config.detachServersOnShutdown });
        clearInterval(sessionCleanupTimer);
        stopScheduler();
        processManager.stopMonitor();
        if (!config.detachServersOnShutdown) {
            await processManager.stopAllServers();
        } else {
            logger.info('DETACH_SERVERS_ON_SHUTDOWN=true — leaving running Minecraft servers alive across panel restart.');
        }
        httpServer.close();
        await db.close();
        process.exit(0);
    };

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    process.on('uncaughtException', (err) => {
        logger.error('Uncaught exception (panel kept alive)', { err: err?.stack || String(err) });
    });
    process.on('unhandledRejection', (reason) => {
        logger.error('Unhandled rejection (panel kept alive)', { err: String(reason) });
    });
}

bootstrap().catch((err) => {
    logger.error('Fatal startup error', { err: (err as Error).stack || String(err) });
    process.exit(1);
});

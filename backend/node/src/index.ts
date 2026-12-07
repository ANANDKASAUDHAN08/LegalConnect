import express from 'express';
import cors from 'cors';
import compression from 'compression';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { connectDB, reconcileSectionUniqueIndex } from './config/db';
import { seedFullDatabaseIfEmpty } from './utils/autoSeeder';
import { runLegalPlatformMigration, markCatalogReady } from './utils/legalPlatformMigrator';
import publicRoutes from './routes/public';
import lawyerRoutes from './routes/lawyer';
import adminRoutes from './routes/admin';
import { errorHandler, notFoundHandler } from './middlewares/errorMiddleware';
import actRegistry from './services/actRegistry';
import { closeRedis } from './services/statsService';
import { seedNotificationsIfEmpty } from './utils/notificationSeeder';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Global Middleware
const allowedOrigins = [
  'http://localhost:4200',
  'http://localhost:4201',
  'http://localhost:4300',
  'https://legalconnect-501109.web.app',
  'https://legalconnect-501109.firebaseapp.com',
  'https://legalconnect-admin.web.app',
  'https://legalconnect-admin.firebaseapp.com'
];

app.use(cors({
  origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    // Allow server-to-server, curl, health checks or keep-alive pings without origin header
    if (!origin) return callback(null, true);

    if (
      allowedOrigins.includes(origin) ||
      origin.endsWith('.onrender.com') ||
      origin.endsWith('.web.app') ||
      origin.endsWith('.firebaseapp.com') ||
      origin.includes('localhost')
    ) {
      return callback(null, true);
    }
    return callback(new Error(`CORS: Origin '${origin}' is not allowed.`), false);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  credentials: true
}));
app.use(compression()); // Gzip/Brotli compression for all responses
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Response-time header for performance monitoring
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  const oldWriteHead = res.writeHead;
  res.writeHead = function (this: any, ...args: any[]) {
    if (!this.headersSent) {
      const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
      this.setHeader('X-Response-Time', `${elapsed.toFixed(1)}ms`);
    }
    return oldWriteHead.apply(this, args as any);
  };
  next();
});

// Health check
app.get(['/api/health', '/api/legal/health'], (req, res) => {
  res.json({ status: 'healthy', service: 'Node.js Express API', timestamp: new Date().toISOString() });
});

// Role-Separated Router Gateway with Inter-Service Backwards Compatibility
app.use('/api/admin', adminRoutes);
app.use('/api/legal/admin', adminRoutes);
app.use('/api/legal/contact', adminRoutes);
app.use('/api/lawyers', lawyerRoutes);
app.use('/api/legal', publicRoutes);
app.use('/api', publicRoutes);

// Global Error & Unmatched Route Middleware (Industry Standard)
app.use(notFoundHandler);
app.use(errorHandler);

// Start Server — bind port immediately, then initialize DB & registry in background
const startServer = () => {
  const server = app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);

    // Keep HTTP sockets alive longer than Render/Cloud Run proxy idle timeouts (60s) to prevent 502 resets
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;

    // Connect to DB, run fast catalog migrations first (so public routes never serve empty
    // catalogs during cold boot), then finish heavy BareAct corpus & registry initialization.
    connectDB()
      .then(() => runLegalPlatformMigration())
      .then(
        () => { markCatalogReady(); },
        (err) => {
          markCatalogReady();
          throw err;
        }
      )
      .then(() => reconcileSectionUniqueIndex(mongoose.connection))
      .then(() => seedFullDatabaseIfEmpty())
      .then(() => Promise.all([
        seedNotificationsIfEmpty(),
        actRegistry.initialize()
      ]))
      .then(() => {
        console.log('✅ Database initialization, legal platform migration, and ActRegistry loading completed.');
      })
      .catch((err) => {
        markCatalogReady();
        console.error('❌ Background initialization error:', err);
      });
  });

  // Graceful shutdown for Render / Docker zero-downtime restarts
  let isShuttingDown = false;
  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`🛑 Received ${signal}. Closing HTTP server and database connections...`);

    const forceExitTimer = setTimeout(() => {
      console.error('⏱️ Graceful shutdown timed out after 10s; forcing exit.');
      process.exit(1);
    }, 10_000);
    forceExitTimer.unref?.();

    server.close(async () => {
      try {
        await Promise.allSettled([
          mongoose.disconnect(),
          closeRedis()
        ]);
        console.log('✅ HTTP server, MongoDB, and Redis connections closed cleanly.');
        process.exit(0);
      } catch (err) {
        console.error('❌ Error during graceful teardown:', err);
        process.exit(1);
      }
    });
  };

  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
};

startServer();
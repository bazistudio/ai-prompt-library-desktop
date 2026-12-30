import { loadConfig } from "./config/env.ts";
import { StructuredLogger } from "./logging/logger.ts";
import { FailClosedIdentityVerifier } from "./auth/types.ts";
import {
  InMemoryAdminUserRepository,
  InMemoryAuditEventRepository,
} from "./repositories/interfaces.ts";
import { AuditService } from "./audit/auditLogger.ts";
import { createBackendServer } from "./http/server.ts";

const config = loadConfig();
const logger = new StructuredLogger();

const server = createBackendServer({
  config,
  logger,
  identityVerifier: new FailClosedIdentityVerifier(),
  adminRepository: new InMemoryAdminUserRepository(),
  auditService: new AuditService(new InMemoryAuditEventRepository()),
});

server.listen(config.PORT, () => {
  logger.info("Prompty admin backend listening", {
    context: {
      port: config.PORT,
      environment: config.NODE_ENV,
      authMode: config.AUTH_MODE,
      firestoreConfigured: config.FIRESTORE_CONFIGURED,
      kmsConfigured: config.KMS_CONFIGURED,
    },
  });
});

function shutdown(signal: string): void {
  logger.info("Received shutdown signal, closing HTTP server", {
    context: { signal },
  });
  server.close((err) => {
    if (err) {
      logger.error("Error during graceful shutdown", {
        context: { error: err.message },
      });
      process.exit(1);
    }
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

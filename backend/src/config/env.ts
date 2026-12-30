import { z } from "zod";

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    CORS_ALLOWED_ORIGINS: z
      .string()
      .default("http://localhost:5173")
      .transform((val) =>
        val
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      ),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(120),
    AUTH_MODE: z.enum(["disabled", "test", "firebase", "oidc"]).default("disabled"),
    FIRESTORE_CONFIGURED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    KMS_CONFIGURED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === "production" && cfg.AUTH_MODE === "test") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AUTH_MODE"],
        message: "Test-only authentication mode is strictly forbidden in production.",
      });
    }
    if (cfg.NODE_ENV === "production" && cfg.CORS_ALLOWED_ORIGINS.includes("*")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CORS_ALLOWED_ORIGINS"],
        message: "Wildcard CORS origin '*' is forbidden in production.",
      });
    }
  });

export type BackendConfig = z.infer<typeof envSchema>;

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env): BackendConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".") || "env"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid backend configuration: ${details}`);
  }
  return parsed.data;
}

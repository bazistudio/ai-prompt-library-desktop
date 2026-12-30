const SENSITIVE_KEY_PATTERN =
  /pass(word|phrase)?|secret|token|authorization|cookie|private[_-]?key|signing[_-]?key|api[_-]?key|credential/i;

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[REDACTED_DEPTH]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (/^Bearer\s+/i.test(value) || value.includes("BEGIN PRIVATE KEY")) {
      return "[REDACTED]";
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export type LogLevel = "info" | "warn" | "error";

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  requestId?: string;
  correlationId?: string;
  context?: Record<string, unknown>;
}

export class StructuredLogger {
  private readonly sink: (line: string) => void;

  constructor(sink: (line: string) => void = (line) => process.stdout.write(`${line}\n`)) {
    this.sink = sink;
  }

  public log(
    level: LogLevel,
    message: string,
    meta?: { requestId?: string; correlationId?: string; context?: Record<string, unknown> }
  ): void {
    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(meta?.requestId ? { requestId: meta.requestId } : {}),
      ...(meta?.correlationId ? { correlationId: meta.correlationId } : {}),
      ...(meta?.context
        ? { context: redactSensitiveData(meta.context) as Record<string, unknown> }
        : {}),
    };
    this.sink(JSON.stringify(entry));
  }

  public info(
    message: string,
    meta?: { requestId?: string; correlationId?: string; context?: Record<string, unknown> }
  ): void {
    this.log("info", message, meta);
  }

  public warn(
    message: string,
    meta?: { requestId?: string; correlationId?: string; context?: Record<string, unknown> }
  ): void {
    this.log("warn", message, meta);
  }

  public error(
    message: string,
    meta?: { requestId?: string; correlationId?: string; context?: Record<string, unknown> }
  ): void {
    this.log("error", message, meta);
  }
}

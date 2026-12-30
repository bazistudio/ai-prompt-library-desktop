import type { IncomingMessage } from "node:http";

export const DEFAULT_MAX_JSON_BODY_BYTES = 16_384;

export type HttpRequestErrorCode =
  | "UNSUPPORTED_MEDIA_TYPE"
  | "PAYLOAD_TOO_LARGE"
  | "INVALID_JSON"
  | "INVALID_BODY"
  | "REQUEST_ABORTED";

export class HttpRequestError extends Error {
  public readonly statusCode: number;
  public readonly code: HttpRequestErrorCode;

  constructor(statusCode: number, code: HttpRequestErrorCode, message: string) {
    super(message);
    this.name = "HttpRequestError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

// RFC 9110 token character: tchar = "!" / "#" / "$" / "%" / "&" / "'" / "*" / "+" / "-" / "." / "^" / "_" / "`" / "|" / "~" / DIGIT / ALPHA
const HTTP_TCHAR_RE = /^[!#$%&'*+\-.^_`|~0-9a-zA-Z]$/;

function isOws(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function isTchar(ch: string): boolean {
  return HTTP_TCHAR_RE.test(ch);
}

/**
 * Strict, quote-aware Content-Type validation for `application/json` with optional
 * RFC 9110 media-type parameters (e.g. `charset=utf-8`, `profile="https://example.test/a;b"`).
 *
 * Parsing & security rules:
 * - Primary media type must match `application/json` (case-insensitive).
 * - Parameter separators (`;`) are recognized ONLY outside quoted-string values.
 * - Quoted-string escapes strictly allow `\"` and `\\` (rejecting invalid escapes such as `\q`).
 * - Rejects missing headers, empty/trailing parameter segments, malformed parameter names/values,
 *   unterminated quoted strings, and case-insensitive duplicate parameter names.
 * - Enforces UTF-8 when a `charset` parameter is present (`utf-8` case-insensitive).
 */
export function assertJsonContentType(header: string | string[] | undefined): void {
  if (typeof header !== "string") {
    throw new HttpRequestError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json."
    );
  }

  const input = header.trim();
  if (input.length === 0) {
    throw new HttpRequestError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json."
    );
  }

  const firstSemi = input.indexOf(";");
  const mediaTypeEnd = firstSemi === -1 ? input.length : firstSemi;
  const mediaType = input.slice(0, mediaTypeEnd).trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new HttpRequestError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json."
    );
  }

  let pos = mediaTypeEnd;
  const seenParams = new Set<string>();

  while (pos < input.length) {
    if (input[pos] !== ";") {
      throw new HttpRequestError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type header contains invalid media-type syntax."
      );
    }
    pos += 1;

    while (pos < input.length && isOws(input[pos]!)) {
      pos += 1;
    }

    // Reject trailing semicolon or empty parameter segment (e.g. `application/json;` or `;;`)
    if (pos >= input.length || input[pos] === ";") {
      throw new HttpRequestError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type header contains invalid media-type syntax."
      );
    }

    // Parse parameter-name = 1*tchar
    const nameStart = pos;
    while (pos < input.length && isTchar(input[pos]!)) {
      pos += 1;
    }
    if (pos === nameStart) {
      throw new HttpRequestError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type header contains invalid media-type syntax."
      );
    }
    const paramName = input.slice(nameStart, pos).toLowerCase();

    if (seenParams.has(paramName)) {
      throw new HttpRequestError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Duplicate Content-Type parameter is not allowed."
      );
    }
    seenParams.add(paramName);

    // RFC 9110 §5.6.6: parameter = parameter-name "=" parameter-value (no whitespace around `=`)
    if (pos >= input.length || input[pos] !== "=") {
      throw new HttpRequestError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type header contains invalid media-type syntax."
      );
    }
    pos += 1;

    if (pos >= input.length) {
      throw new HttpRequestError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type header contains invalid media-type syntax."
      );
    }

    let paramValue: string;
    if (input[pos] === '"') {
      // Quoted-string parameter value: semicolons inside quotes are data, not separators.
      pos += 1;
      let unescaped = "";
      let closed = false;

      while (pos < input.length) {
        const ch = input[pos]!;
        if (ch === '"') {
          pos += 1;
          closed = true;
          break;
        }
        if (ch === "\\") {
          pos += 1;
          if (pos >= input.length) {
            throw new HttpRequestError(
              415,
              "UNSUPPORTED_MEDIA_TYPE",
              "Content-Type header contains invalid media-type syntax."
            );
          }
          const escapedChar = input[pos]!;
          if (escapedChar !== '"' && escapedChar !== "\\") {
            throw new HttpRequestError(
              415,
              "UNSUPPORTED_MEDIA_TYPE",
              "Content-Type header contains invalid media-type syntax."
            );
          }
          unescaped += escapedChar;
          pos += 1;
          continue;
        }

        const code = ch.charCodeAt(0);
        // Permit HTAB (0x09), SP..~ (0x20..0x7E), and obs-text (>= 0x80); reject CTLs & DEL.
        if (code !== 0x09 && (code < 0x20 || code === 0x7f)) {
          throw new HttpRequestError(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Content-Type header contains invalid media-type syntax."
          );
        }
        unescaped += ch;
        pos += 1;
      }

      if (!closed) {
        throw new HttpRequestError(
          415,
          "UNSUPPORTED_MEDIA_TYPE",
          "Content-Type header contains invalid media-type syntax."
        );
      }
      paramValue = unescaped;
    } else {
      // Token parameter value = 1*tchar
      const valStart = pos;
      while (pos < input.length && isTchar(input[pos]!)) {
        pos += 1;
      }
      if (pos === valStart) {
        throw new HttpRequestError(
          415,
          "UNSUPPORTED_MEDIA_TYPE",
          "Content-Type header contains invalid media-type syntax."
        );
      }
      paramValue = input.slice(valStart, pos);
    }

    while (pos < input.length && isOws(input[pos]!)) {
      pos += 1;
    }

    if (pos < input.length && input[pos] !== ";") {
      throw new HttpRequestError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type header contains invalid media-type syntax."
      );
    }

    if (paramName === "charset" && paramValue.toLowerCase() !== "utf-8") {
      throw new HttpRequestError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Only UTF-8 JSON request bodies are supported."
      );
    }
  }
}

/**
 * Safely drains any remaining request bytes without buffering them in memory
 * and attaches a no-op error listener so socket teardown after a 413 response
 * cannot trigger an unhandled EventEmitter error.
 */
function drainRejectedStream(req: IncomingMessage): void {
  req.on("error", () => {
    // Intentionally ignored after the request has already been rejected.
  });
  if (!req.destroyed && !req.complete) {
    req.resume();
  }
}

/**
 * Reads and parses a bounded JSON object request body from a native Node.js IncomingMessage.
 *
 * Security invariants:
 * - Validates Content-Type strictly (`415 UNSUPPORTED_MEDIA_TYPE`).
 * - Enforces a strict raw-byte ceiling (`maxBytes`, default 16,384 bytes) independent of
 *   Content-Length (`413 PAYLOAD_TOO_LARGE`).
 * - Never calls `req.destroy()` immediately on size violation so the server can deliver
 *   a controlled HTTP 413 response with `Connection: close` when the socket is writable.
 * - Drops buffered chunks immediately when the limit is exceeded to prevent unbounded memory use.
 * - Rejects empty bodies (`400 INVALID_BODY`), malformed JSON (`400 INVALID_JSON`), and
 *   non-object JSON values (`400 INVALID_BODY`).
 * - Never includes raw request body contents in thrown errors.
 */
export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = DEFAULT_MAX_JSON_BODY_BYTES
): Promise<Record<string, unknown>> {
  assertJsonContentType(req.headers["content-type"]);

  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError("maxBytes must be a positive integer.");
  }

  // Fast-path check when Content-Length is declared above the limit.
  // We still enforce actual streamed byte counts below because Content-Length is untrusted.
  const rawContentLength = req.headers["content-length"];
  if (typeof rawContentLength === "string" && /^\d+$/.test(rawContentLength.trim())) {
    const declaredLength = Number(rawContentLength.trim());
    if (declaredLength > maxBytes) {
      drainRejectedStream(req);
      throw new HttpRequestError(
        413,
        "PAYLOAD_TOO_LARGE",
        `Request body exceeds the maximum allowed size of ${maxBytes} bytes.`
      );
    }
  }

  if (req.aborted || req.destroyed) {
    throw new HttpRequestError(
      400,
      "REQUEST_ABORTED",
      "Request stream was aborted before completion."
    );
  }

  const rawBuffer = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    let ended = false;

    const cleanup = () => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("aborted", onAborted);
      req.removeListener("error", onError);
      req.removeListener("close", onClose);
    };

    const fail = (err: HttpRequestError, shouldDrain: boolean) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      cleanup();
      if (shouldDrain) {
        drainRejectedStream(req);
      } else {
        req.on("error", () => {
          // Prevent unhandled error events after rejection.
        });
      }
      reject(err);
    };

    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.byteLength;

      if (totalBytes > maxBytes) {
        fail(
          new HttpRequestError(
            413,
            "PAYLOAD_TOO_LARGE",
            `Request body exceeds the maximum allowed size of ${maxBytes} bytes.`
          ),
          true
        );
        return;
      }

      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      ended = true;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, totalBytes));
    };

    const onAborted = () => {
      fail(
        new HttpRequestError(
          400,
          "REQUEST_ABORTED",
          "Request stream was aborted before completion."
        ),
        false
      );
    };

    const onError = () => {
      fail(
        new HttpRequestError(
          400,
          "REQUEST_ABORTED",
          "Request stream encountered an error before completion."
        ),
        false
      );
    };

    const onClose = () => {
      if (settled || ended || req.complete) return;
      fail(
        new HttpRequestError(
          400,
          "REQUEST_ABORTED",
          "Request stream closed before completion."
        ),
        false
      );
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("aborted", onAborted);
    req.on("error", onError);
    req.on("close", onClose);
  });

  if (rawBuffer.byteLength === 0) {
    throw new HttpRequestError(
      400,
      "INVALID_BODY",
      "Request body must be a non-empty JSON object."
    );
  }

  const rawText = rawBuffer.toString("utf8");
  if (rawText.trim().length === 0) {
    throw new HttpRequestError(
      400,
      "INVALID_BODY",
      "Request body must be a non-empty JSON object."
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new HttpRequestError(
      400,
      "INVALID_JSON",
      "Request body contains malformed JSON."
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpRequestError(
      400,
      "INVALID_BODY",
      "Request body must be a JSON object."
    );
  }

  return parsed as Record<string, unknown>;
}

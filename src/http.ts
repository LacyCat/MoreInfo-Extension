import { BASE_URL } from "./config.js";
import type { ClientErrorCode, Result } from "./types.js";

const SERVER_CODES: ClientErrorCode[] = [
  "INVALID_REQUEST",
  "AUTH_REQUIRED",
  "INVALID_GRANT",
  "USER_NOT_FOUND",
  "PROBLEM_NOT_FOUND",
  "RATE_LIMITED",
  "UPSTREAM_ERROR",
  "INTERNAL_ERROR",
];

export function fail(
  code: ClientErrorCode,
  message: string,
  retryAfterSeconds?: number
): Result<never> {
  return { ok: false, code, message, retryAfterSeconds };
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** 2xx면 파싱된 JSON 본문을, 아니면 실패 Result를 돌려줌. */
export async function requestJson(
  path: string,
  init: RequestInit = {},
  timeoutMs = 8000
): Promise<Result<unknown>> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return fail("NETWORK_ERROR", "Failed to reach server.");
  }

  if (res.status === 429) {
    const retry = Number(res.headers.get("Retry-After"));
    return fail("RATE_LIMITED", "Too many requests.", retry > 0 ? retry : undefined);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return fail("BAD_RESPONSE", `Unexpected response (${res.status}).`);
  }

  if (!res.ok) {
    const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
    const known = SERVER_CODES.find((c) => c === code);
    return fail(known ?? "UPSTREAM_ERROR", `Server returned ${res.status}.`);
  }

  return { ok: true, data: body };
}

/** { "data": {...} } 래핑이 있어도, 없어도 받아들임. */
export function unwrapData(body: unknown): unknown {
  if (isRecord(body) && "data" in body) return body.data;
  return body;
}

import { fail, isRecord, requestJson, unwrapData } from "./http.js";
import type { AuthStatus, Result } from "./types.js";

/*
 * solved.ac OAuth 2.0 (Authorization Code + PKCE S256).
 * - client secret은 서버(워커)에만 있고, 코드 교환/갱신은 서버의 /v3/oauth/token이 대신한다.
 * - 리프레시 토큰은 1회용이고 갱신할 때마다 새로 나온다. 쓴 토큰을 다시 보내면 solved.ac가 로그인 전체를
 *   끊으므로, 갱신은 반드시 background에서만 하고(팝업/content script는 메시지로 요청) 한 번에 하나만 돌린다.
 */

const AUTH_KEY = "oauth";
const OAUTH_PATH = "/v3/oauth";

const DAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_TOKEN_TTL_MS = 70 * DAY_MS; // 이 기간 동안 갱신이 없었으면 다시 로그인
const ROTATE_AFTER_MS = 7 * DAY_MS; // 안 쓰는 동안에도 이 주기로 리프레시 토큰을 새로 받음
const EXPIRY_MARGIN_MS = 60_000; // 만료 직전 토큰을 보내지 않게
const TOKEN_TIMEOUT_MS = 20_000; // 서버의 solved.ac 제한 시간(15초)보다 길게

export const ROTATE_ALARM = "oauth-rotate";
export const ROTATE_ALARM_PERIOD_MIN = 6 * 60;

interface StoredAuth {
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string | null;
  refreshedAt: number; // 지금 리프레시 토큰을 받은 시각
  handle: string | null;
}

let lastError: string | null = null;
let loginInflight: Promise<Result<AuthStatus>> | null = null;
let refreshInflight: Promise<StoredAuth | null> | null = null;

async function load(): Promise<StoredAuth | null> {
  const stored = (await chrome.storage.local.get(AUTH_KEY))[AUTH_KEY];
  return isRecord(stored) && typeof stored.accessToken === "string"
    ? (stored as unknown as StoredAuth)
    : null;
}

const save = (auth: StoredAuth): Promise<void> => chrome.storage.local.set({ [AUTH_KEY]: auth });
const clear = (): Promise<void> => chrome.storage.local.remove(AUTH_KEY);

// 저장된 토큰을 바꾸는 작업(로그인/갱신/로그아웃)을 한 줄로 세움.
// 안 그러면 갱신 중에 로그아웃했을 때 새 토큰이 되살아날 수 있음. (안에서 다시 withLock을 부르면 멈추니 주의)
let lock: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn);
  lock = run.catch(() => undefined);
  return run;
}

async function requestTokens(
  body: Record<string, string>,
  handle: string | null
): Promise<Result<StoredAuth>> {
  const r = await requestJson(
    `${OAUTH_PATH}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    TOKEN_TIMEOUT_MS
  );
  if (!r.ok) return r;
  const d = unwrapData(r.data);
  if (!isRecord(d) || typeof d.accessToken !== "string" || typeof d.expiresIn !== "number") {
    return fail("BAD_RESPONSE", "Invalid token response.");
  }
  const now = Date.now();
  return {
    ok: true,
    data: {
      accessToken: d.accessToken,
      accessExpiresAt: now + d.expiresIn * 1000,
      refreshToken: typeof d.refreshToken === "string" ? d.refreshToken : null,
      refreshedAt: now,
      handle,
    },
  };
}

/* ---------------- 갱신 ---------------- */

async function doRefresh(staleToken: string): Promise<StoredAuth | null> {
  const auth = await load();
  if (!auth || auth.accessToken !== staleToken) return auth; // 기다리는 사이 로그아웃했거나 이미 바뀜
  if (!auth.refreshToken || Date.now() - auth.refreshedAt >= REFRESH_TOKEN_TTL_MS) {
    await clear();
    lastError = "로그인이 만료됐어요. 다시 로그인해 주세요.";
    return null;
  }

  const r = await requestTokens(
    { grantType: "refresh_token", refreshToken: auth.refreshToken },
    auth.handle
  );
  if (r.ok) {
    await save(r.data); // 이전 리프레시 토큰은 이미 무효 → 다른 무엇보다 먼저 저장
    return r.data;
  }
  if (r.code === "INVALID_GRANT") {
    await clear();
    lastError = "로그인이 만료됐어요. 다시 로그인해 주세요.";
  }
  // 그 밖의 실패(네트워크, 한도 초과 등)는 토큰을 남겨 두고 다음에 다시 시도
  return null;
}

function refresh(staleToken: string): Promise<StoredAuth | null> {
  refreshInflight ??= withLock(() => doRefresh(staleToken)).finally(() => {
    refreshInflight = null;
  });
  return refreshInflight;
}

/** 지금 쓸 수 있는 액세스 토큰. 로그인하지 않았거나 갱신에 실패하면 null (→ 비로그인 요청) */
async function getAccessToken(): Promise<string | null> {
  if (refreshInflight) return (await refreshInflight)?.accessToken ?? null;
  const auth = await load();
  if (!auth) return null;
  if (auth.accessExpiresAt - Date.now() > EXPIRY_MARGIN_MS) return auth.accessToken;
  return (await refresh(auth.accessToken))?.accessToken ?? null;
}

/** 알람이 주기적으로 부름: 오래된 리프레시 토큰을 새 것으로 바꿔서 로그인을 유지 */
export async function rotateIfDue(): Promise<void> {
  const auth = await load();
  if (auth && Date.now() - auth.refreshedAt >= ROTATE_AFTER_MS) await refresh(auth.accessToken);
}

/* ---------------- 인증이 붙은 요청 ---------------- */

/** 로그인했으면 토큰을 붙여서, 아니면 예전처럼 토큰 없이 요청. 인증 문제로는 실패하지 않는다. */
export async function requestWithAuth(path: string, init: RequestInit = {}): Promise<Result<unknown>> {
  const send = (token: string | null): Promise<Result<unknown>> => {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return requestJson(path, { ...init, headers });
  };

  const token = await getAccessToken();
  const first = await send(token);
  if (!token || first.ok || first.code !== "AUTH_REQUIRED") return first;

  // 만료 전인데 거절됨(연결 해제 등) → 한 번만 갱신. 그 사이 다른 요청이 이미 갱신했으면 그 토큰을 쓴다
  const next = (await refresh(token))?.accessToken;
  if (next) {
    const second = await send(next);
    if (second.ok || second.code !== "AUTH_REQUIRED") return second;
  }
  return send(null);
}

/* ---------------- 로그인 / 로그아웃 ---------------- */

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const randomString = (): string => base64Url(crypto.getRandomValues(new Uint8Array(32))); // 43자

async function doLogin(): Promise<Result<AuthStatus>> {
  const cfg = await requestJson(`${OAUTH_PATH}/config`);
  if (!cfg.ok) return cfg;
  const c = unwrapData(cfg.data);
  if (
    !isRecord(c) ||
    typeof c.authorizeUrl !== "string" ||
    typeof c.clientId !== "string" ||
    typeof c.redirectUri !== "string" ||
    typeof c.scope !== "string"
  ) {
    return fail("BAD_RESPONSE", "Invalid OAuth config.");
  }

  const verifier = randomString();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  // 서버 콜백이 state 앞부분(이 확장의 리다이렉트 호스트)을 보고 여기로 돌려보낸다
  const extensionLabel = new URL(chrome.identity.getRedirectURL()).hostname.split(".")[0] ?? "";
  const state = `${extensionLabel}.${randomString()}`;

  const url = new URL(c.authorizeUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    scope: c.scope,
    state,
    code_challenge: base64Url(new Uint8Array(digest)),
    code_challenge_method: "S256",
  }).toString();

  let redirected: string | undefined;
  try {
    redirected = await chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive: true });
  } catch {
    return fail("AUTH_REQUIRED", "로그인 창이 닫혔거나 열리지 않았어요.");
  }
  if (!redirected) return fail("AUTH_REQUIRED", "로그인이 취소됐어요.");

  const params = new URL(redirected).searchParams;
  if (params.get("state") !== state) return fail("BAD_RESPONSE", "로그인 응답을 확인할 수 없어요.");
  const code = params.get("code");
  if (!code) return fail("AUTH_REQUIRED", "로그인이 취소됐어요.");

  const tokens = await requestTokens(
    { grantType: "authorization_code", code, codeVerifier: verifier },
    null
  );
  if (!tokens.ok) return tokens;

  await withLock(() => save(tokens.data));

  // 핸들은 팝업 표시용이라 실패해도 로그인은 성공
  const me = await requestWithAuth("/v3/me");
  const data = me.ok ? unwrapData(me.data) : null;
  const handle = isRecord(data) && typeof data.handle === "string" ? data.handle : null;
  if (handle) {
    await withLock(async () => {
      const current = await load();
      if (current) await save({ ...current, handle });
    });
  }
  return { ok: true, data: await getAuthStatus() };
}

export function login(): Promise<Result<AuthStatus>> {
  loginInflight ??= (async () => {
    lastError = null;
    let result: Result<AuthStatus>;
    try {
      result = await doLogin();
    } catch {
      result = fail("INTERNAL_ERROR", "로그인하지 못했어요.");
    }
    // 로그인 창이 뜨면 팝업이 닫히므로, 다음에 팝업을 열 때 보여줄 수 있게 남겨 둠
    if (!result.ok) lastError = result.message;
    return result;
  })().finally(() => {
    loginInflight = null;
  });
  return loginInflight;
}

export async function logout(): Promise<Result<AuthStatus>> {
  const auth = await withLock(async () => {
    const current = await load();
    await clear();
    return current;
  });
  lastError = null;
  if (auth) {
    // 둘 중 하나만 폐기해도 그 로그인의 토큰이 모두 끝난다. 실패해도 이 브라우저에서는 이미 지워짐
    await requestJson(`${OAUTH_PATH}/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: auth.refreshToken ?? auth.accessToken }),
    });
  }
  return { ok: true, data: await getAuthStatus() };
}

export async function getAuthStatus(): Promise<AuthStatus> {
  const auth = await load();
  return { loggedIn: auth !== null, handle: auth?.handle ?? null, error: lastError };
}

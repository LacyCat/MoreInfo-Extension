import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, test } from "node:test";

const DAY = 24 * 60 * 60 * 1000;
const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";

let store; // chrome.storage.local
let server; // 가짜 서버(워커 + solved.ac) 상태
let now;
Date.now = () => now;

const json = (data, status = 200) => Response.json(data, { status });
const err = (code, status) => json({ version: 1, error: { code, message: code } }, status);

function issue() {
  const n = ++server.issued;
  server.access = `at${n}`;
  server.refresh = `rt${n}`;
  return json({ data: { accessToken: server.access, refreshToken: server.refresh, expiresIn: 3600, scope: "profile offline.access" } });
}

globalThis.fetch = async (url, init = {}) => {
  const path = new URL(url).pathname;
  const auth = new Headers(init.headers).get("Authorization");
  server.log.push(`${path} ${auth ?? "-"}`);
  await new Promise((r) => setTimeout(r, 5));
  if (server.down) throw new TypeError("network");
  if (path === "/v3/oauth/config") {
    return json({ data: { authorizeUrl: "https://solved.ac/oauth/authorize", clientId: "cid", redirectUri: "http://localhost:8787/v3/oauth/callback", scope: "profile offline.access" } });
  }
  if (path === "/v3/oauth/revoke") {
    server.revoked = JSON.parse(init.body).token;
    return json({ data: { revoked: true } });
  }
  if (path === "/v3/oauth/token") {
    const b = JSON.parse(init.body);
    if (b.grantType === "authorization_code") {
      const challenge = createHash("sha256").update(b.codeVerifier).digest("base64url");
      return b.code === "good" && challenge === server.challenge ? issue() : err("INVALID_GRANT", 400);
    }
    if (server.refresh && b.refreshToken === server.refresh) return issue();
    server.access = server.refresh = null; // 재사용 → 로그인 전체 종료
    return err("INVALID_GRANT", 400);
  }
  if (auth && auth !== `Bearer ${server.access}`) return err("AUTH_REQUIRED", 401);
  if (path === "/v3/me") return json({ data: { id: 1, handle: "tester" } });
  return json({ data: { ok: true, auth } });
};

let onAuthorize;
globalThis.chrome = {
  storage: { local: {
    get: async (k) => structuredClone(k in store ? { [k]: store[k] } : {}),
    set: async (o) => void Object.assign(store, structuredClone(o)),
    remove: async (k) => void delete store[k],
  } },
  identity: {
    getRedirectURL: () => `https://${EXT_ID}.chromiumapp.org/`,
    launchWebAuthFlow: async ({ url }) => onAuthorize(new URL(url).searchParams),
  },
};

const auth = await import("../dist/auth.js");
const DATA = "/v3/users/x/level-deltas";
const refreshes = () => server.log.filter((l) => l.startsWith("/v3/oauth/token")).length;

beforeEach(() => {
  store = {};
  now = 1_800_000_000_000;
  server = { issued: 0, access: null, refresh: null, log: [] };
  onAuthorize = (p) => {
    server.challenge = p.get("code_challenge");
    server.params = p;
    return `https://${EXT_ID}.chromiumapp.org/?code=good&state=${p.get("state")}`;
  };
});

async function loggedIn() {
  const r = await auth.login();
  assert.equal(r.ok, true);
  server.log = [];
}

test("PKCE 로그인", async () => {
  const r = await auth.login();
  assert.deepEqual(r, { ok: true, data: { loggedIn: true, handle: "tester", error: null } });
  assert.equal(server.params.get("code_challenge_method"), "S256");
  assert.match(server.params.get("state"), new RegExp(`^${EXT_ID}\\.[A-Za-z0-9_-]{43}$`));
  assert.equal(JSON.stringify(r).includes("at1"), false);
});

test("state가 다르면 코드를 교환하지 않음", async () => {
  onAuthorize = () => `https://${EXT_ID}.chromiumapp.org/?code=good&state=other`;
  assert.equal((await auth.login()).ok, false);
  assert.equal(refreshes(), 0);
  assert.equal(store.oauth, undefined);
});

test("로그인 창을 닫으면 안내를 남김", async () => {
  onAuthorize = () => { throw new Error("closed"); };
  await auth.login();
  const s = await auth.getAuthStatus();
  assert.equal(s.loggedIn, false);
  assert.ok(s.error);
});

test("로그인 안 했으면 토큰 없이 요청", async () => {
  const r = await auth.requestWithAuth(DATA);
  assert.equal(r.data.data.auth, null);
});

test("만료 후 동시 요청이 몰려도 갱신은 한 번, 새 리프레시 토큰 저장", async () => {
  await loggedIn();
  now += 2 * 60 * 60 * 1000;
  const rs = await Promise.all(Array.from({ length: 10 }, () => auth.requestWithAuth(DATA)));
  assert.ok(rs.every((r) => r.data.data.auth === "Bearer at2"));
  assert.equal(refreshes(), 1);
  assert.equal(store.oauth.refreshToken, "rt2");
  assert.equal(store.oauth.handle, "tester");
});

test("만료 전에 401이면 한 번 갱신하고 재시도", async () => {
  await loggedIn();
  server.access = "changed";
  const rs = await Promise.all([auth.requestWithAuth(DATA), auth.requestWithAuth(DATA)]);
  assert.ok(rs.every((r) => r.data.data.auth === "Bearer at2"));
  assert.equal(refreshes(), 1);
});

test("앱 연결이 해제됐으면 로그아웃 처리하고 비로그인으로 계속", async () => {
  await loggedIn();
  server.access = server.refresh = null;
  const r = await auth.requestWithAuth(DATA);
  assert.equal(r.ok, true);
  assert.equal(r.data.data.auth, null);
  assert.equal(store.oauth, undefined);
});

test("네트워크 오류로 갱신 실패하면 토큰을 지우지 않음", async () => {
  await loggedIn();
  now += 2 * 60 * 60 * 1000;
  server.down = true;
  await auth.requestWithAuth(DATA);
  assert.equal(store.oauth.refreshToken, "rt1");
  server.down = false;
  assert.equal((await auth.requestWithAuth(DATA)).data.data.auth, "Bearer at2");
});

test("주기 갱신: 7일 전엔 그대로, 지나면 회전, 반복하면 70일을 넘겨도 유지", async () => {
  await loggedIn();
  now += 6 * DAY;
  await auth.rotateIfDue();
  assert.equal(refreshes(), 0);
  for (let d = 0; d < 100; d++) {
    now += DAY;
    await auth.rotateIfDue();
  }
  assert.ok(refreshes() >= 14);
  assert.equal(store.oauth.refreshToken, server.refresh);
});

test("70일 동안 갱신이 없었으면 다시 로그인", async () => {
  await loggedIn();
  now += 70 * DAY;
  await auth.rotateIfDue();
  assert.equal(refreshes(), 0);
  assert.equal((await auth.getAuthStatus()).loggedIn, false);
});

// 0: 갱신이 시작되기 직전, 2: 갱신 요청이 서버에 가 있는 중
for (const delay of [0, 2]) {
  test(`갱신 중에 로그아웃해도 토큰이 되살아나지 않음 (${delay}ms)`, async () => {
    await loggedIn();
    now += 2 * 60 * 60 * 1000;
    const pending = auth.requestWithAuth(DATA);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    await auth.logout();
    await pending;
    assert.equal(store.oauth, undefined);
    assert.equal(server.revoked, server.refresh); // 살아 있는 마지막 토큰을 폐기
  });
}

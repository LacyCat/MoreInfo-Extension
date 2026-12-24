import { requestWithAuth } from "./auth.js";
import { fail, isRecord, requestJson, unwrapData } from "./http.js";
import { isTagKey } from "./types.js";
import type {
  HealthData,
  LevelDeltasData,
  Oj,
  ProblemInfo,
  Result,
  SetDeltasData,
  TagDelta,
  TagLevelDeltasData,
} from "./types.js";

const API_VERSION = "v3";
export const HANDLE_RE = /^[A-Za-z0-9_]{1,30}$/;
function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isLevelDeltasData(v: unknown): v is LevelDeltasData {
  if (typeof v !== "object" || v === null) return false;
  const d = v as Record<string, unknown>;
  const cur = d.current as Record<string, unknown> | null | undefined;
  return (
    typeof d.handle === "string" &&
    typeof cur === "object" &&
    cur !== null &&
    typeof cur.rating === "number" &&
    Array.isArray(d.deltaByLevel) &&
    d.deltaByLevel.length === 31 &&
    d.deltaByLevel.every((x) => typeof x === "number")
  );
}

/**
 * 서버 응답을 TagLevelDeltasData로 정규화. 핵심 값(key/solvedCount/currentRating/predictedRating/delta.rating)만
 * 필수로 보고, 부가 값(problemSum, solvedBonus)이 빠지거나 바뀌어도 통째로 실패하지 않게 0으로 채움.
 */
function parseTagLevelDeltasData(v: unknown): TagLevelDeltasData | null {
  if (!isRecord(v) || typeof v.handle !== "string" || !isNum(v.level)) return null;
  if (!Array.isArray(v.tagDeltas)) return null;

  const tagDeltas: TagDelta[] = [];
  for (const t of v.tagDeltas as unknown[]) {
    if (!isRecord(t) || !isRecord(t.delta)) return null;
    if (
      typeof t.key !== "string" ||
      !isNum(t.solvedCount) ||
      !isNum(t.currentRating) ||
      !isNum(t.predictedRating) ||
      !isNum(t.delta.rating)
    ) {
      return null;
    }
    tagDeltas.push({
      key: t.key,
      solvedCount: t.solvedCount,
      currentRating: t.currentRating,
      predictedRating: t.predictedRating,
      delta: {
        rating: t.delta.rating,
        problemSum: isNum(t.delta.problemSum) ? t.delta.problemSum : 0,
        solvedBonus: isNum(t.delta.solvedBonus) ? t.delta.solvedBonus : 0,
      },
    });
  }
  return { handle: v.handle, level: v.level, tagDeltas };
}

export async function fetchLevelDeltas(handle: string): Promise<Result<LevelDeltasData>> {
  if (!HANDLE_RE.test(handle)) return fail("INVALID_REQUEST", "Invalid handle.");

  const r = await requestWithAuth(
    `/${API_VERSION}/users/${encodeURIComponent(handle)}/level-deltas`
  );
  if (!r.ok) return r;

  const data = (r.data as { data?: unknown } | null)?.data;
  if (!isLevelDeltasData(data)) return fail("BAD_RESPONSE", "Invalid data format.");
  return { ok: true, data };
}

export async function fetchTagLevelDeltas(
  handle: string,
  level: number,
  tags: readonly string[]
): Promise<Result<TagLevelDeltasData>> {
  if (!HANDLE_RE.test(handle)) return fail("INVALID_REQUEST", "Invalid handle.");
  if (!Number.isInteger(level) || level < 1 || level > 30) {
    return fail("INVALID_REQUEST", "Invalid level.");
  }
  const uniqueTags = [...new Set(tags)].sort();
  if (uniqueTags.length === 0 || !uniqueTags.every(isTagKey)) {
    return fail("INVALID_REQUEST", "Invalid tags.");
  }

  const r = await requestWithAuth(
    `/${API_VERSION}/users/${encodeURIComponent(handle)}/tag-level-deltas`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ level, tags: uniqueTags }),
    }
  );
  if (!r.ok) return r;

  const data = parseTagLevelDeltasData(unwrapData(r.data));
  if (!data) {
    console.debug("[MoreInfo] tag-level-deltas: unexpected response shape", r.data);
    return fail("BAD_RESPONSE", "Invalid data format.");
  }
  return { ok: true, data };
}

// DOJ/정올 번호는 앞글자를 붙여야 함 (빼면 오류 없이 같은 번호의 BOJ 문제가 나옴)
const PROBLEM_PREFIX: Record<Oj, string> = { boj: "", doj: "D", jungol: "J" };

function isProblemInfo(v: unknown): v is ProblemInfo {
  return (
    isRecord(v) &&
    isNum(v.problemId) &&
    isNum(v.level) &&
    typeof v.rated === "boolean" &&
    Array.isArray(v.tags) &&
    v.tags.every((t) => isRecord(t) && typeof t.key === "string")
  );
}

/** 문제 하나의 난이도/태그/레이팅 반영 여부. 목록에서 문제마다 부르지 말 것 (solved.ac 한도) */
export async function fetchProblemInfo(oj: Oj, problemId: number): Promise<Result<ProblemInfo>> {
  if (!Number.isInteger(problemId) || problemId < 1 || problemId > 9_999_999) {
    return fail("INVALID_REQUEST", "Invalid problem id.");
  }
  const r = await requestWithAuth(`/${API_VERSION}/problems/${PROBLEM_PREFIX[oj]}${problemId}`);
  if (!r.ok) return r;
  const data = unwrapData(r.data);
  if (!isProblemInfo(data)) return fail("BAD_RESPONSE", "Invalid data format.");
  return { ok: true, data };
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export async function fetchHealth(clientVersion: string): Promise<Result<HealthData>> {
  const r = await requestJson(`/${API_VERSION}/health`, {
    headers: { "X-Client-Version": clientVersion },
  });
  if (!r.ok) return r;

  const body = unwrapData(r.data);
  if (!isRecord(body)) return fail("BAD_RESPONSE", "Invalid data format.");

  const updateUrl = str(body.updateUrl);
  return {
    ok: true,
    data: {
      status: str(body.status),
      minClientVersion: str(body.minClientVersion),
      latestClientVersion: str(body.latestClientVersion),
      message: str(body.message),
      updateUrl: updateUrl?.startsWith("https://") ? updateUrl : undefined,
    },
  };
}

const SET_LEVEL_COUNT = 31; // 난이도 0~30
const MAX_SETS = 20;

function isSetDeltasData(v: unknown, setCount: number): v is SetDeltasData {
  if (!isRecord(v) || !isRecord(v.current) || !isNum(v.current.rating)) return false;
  return (
    Array.isArray(v.deltas) && v.deltas.length === setCount && v.deltas.every(isNum)
  );
}

/**
 * sets: 각 원소는 길이 31의 배열(인덱스=난이도, 값=그 난이도 문제 수).
 * 돌려주는 deltas[i]가 sets[i]를 모두 풀었을 때의 예상 레이팅 상승분.
 */
export async function fetchSetDeltas(
  handle: string,
  sets: number[][]
): Promise<Result<SetDeltasData>> {
  if (!HANDLE_RE.test(handle)) return fail("INVALID_REQUEST", "Invalid handle.");
  const validSets =
    sets.length >= 1 &&
    sets.length <= MAX_SETS &&
    sets.every(
      (set) =>
        Array.isArray(set) &&
        set.length === SET_LEVEL_COUNT &&
        set.every((n) => Number.isInteger(n) && n >= 0)
    );
  if (!validSets) return fail("INVALID_REQUEST", "Invalid sets.");

  const r = await requestWithAuth(
    `/${API_VERSION}/users/${encodeURIComponent(handle)}/set-deltas`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sets }),
    }
  );
  if (!r.ok) return r;

  const data = unwrapData(r.data);
  if (!isSetDeltasData(data, sets.length)) return fail("BAD_RESPONSE", "Invalid data format.");
  return { ok: true, data };
}
/**
 * 팝업에서 직접 입력한 솔브닥 아이디. 값이 있으면 모든 사이트(BOJ/DOJ/JUNGOL)의 요청이 이 아이디로 감.
 * (content.ts는 classic script라 import를 못 해서 같은 키가 content.ts의 HANDLE_OVERRIDE_KEY에도 있음 — 바꿀 땐 같이 바꿀 것)
 */
export const HANDLE_OVERRIDE_KEY = "handleOverride";

/** 팝업의 설정. (content.ts에도 같은 키와 기본값이 있음 — 바꿀 땐 같이 바꿀 것) */
export const SETTINGS_KEY = "settings";
export interface Settings {
  saver: boolean; // 절약 모드: 문제 정보 경로를 부르지 않고 페이지에서 읽은 난이도/태그만 씀
  rainbow: boolean; // 무지개/글로우
  animation: boolean; // 움직이는 효과 전부
  tierChange: boolean; // 배지의 "(G1 -> P5)"
  tagBox: boolean; // 태그별 변화 호버 박스
  totals: boolean; // 문제집/단계 총 상승 레이팅
}
export const DEFAULT_SETTINGS: Settings = {
  saver: false,
  rainbow: true,
  animation: true,
  tierChange: true,
  tagBox: true,
  totals: true,
};

export interface LevelDeltasData {
  handle: string;
  current: { rating: number };
  deltaByLevel: number[]; 
}

/**
 * 서버가 이해하는 태그 키. (content.ts는 classic script라 import를 못 해서
 * 같은 목록이 content.ts의 TAG_NAME_TO_KEY에도 있음 — 바꿀 땐 같이 바꿀 것)
 */
export const TAG_KEYS = [
  "math",
  "impl",
  "dp",
  "greedy",
  "string",
  "graph",
  "geom",
  "ds",
] as const;

export type TagKey = (typeof TAG_KEYS)[number];

export function isTagKey(v: unknown): v is TagKey {
  return typeof v === "string" && (TAG_KEYS as readonly string[]).includes(v);
}

export interface TagDelta {
  key: string;
  solvedCount: number;
  currentRating: number;
  predictedRating: number;
  delta: {
    rating: number;
    problemSum: number;
    solvedBonus: number;
  };
}

export interface TagLevelDeltasData {
  handle: string;
  level: number;
  tagDeltas: TagDelta[];
}

/** 문제 하나에 대해 캐시된 태그별 예측. level/tagsKey가 바뀌면 무효. */
export interface TagCacheEntry {
  level: number;
  tagsKey: string; // 정렬된 태그 키를 ","로 이은 값
  savedAt: number;
  data: TagLevelDeltasData;
}

/** problemId(문자열) -> 엔트리 */
export type TagCache = Record<string, TagCacheEntry>;

/** GET /health 응답에서 클라이언트가 읽는 필드 (전부 선택) */
export interface HealthData {
  status?: string;
  minClientVersion?: string; // 이 버전 미만은 더 이상 동작을 보장하지 않음
  latestClientVersion?: string; // 최신 버전 (이보다 낮으면 선택적 업데이트 안내)
  message?: string; // 팝업에 그대로 보여줄 안내 문구
  updateUrl?: string; // https:// 만 허용
}

/** 클라이언트 버전과 비교해 계산한 결과 (content script로 전달) */
export interface HealthStatus {
  clientVersion: string;
  minClientVersion: string | null;
  latestClientVersion: string | null;
  updateRequired: boolean;
  updateAvailable: boolean;
  message: string | null;
  updateUrl: string | null;
}

/** POST /users/{handle}/set-deltas 응답 */
export interface SetDeltasData {
  handle?: string;
  current: { rating: number };
  deltas: number[]; // sets와 같은 길이, 같은 순서
}

export type ClientErrorCode =
  | "INVALID_REQUEST"
  | "AUTH_REQUIRED"
  | "INVALID_GRANT"
  | "USER_NOT_FOUND"
  | "PROBLEM_NOT_FOUND"
  | "RATE_LIMITED"
  | "UPSTREAM_ERROR"
  | "INTERNAL_ERROR"
  | "NETWORK_ERROR" 
  | "BAD_RESPONSE";


export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; code: ClientErrorCode; message: string; retryAfterSeconds?: number };

export interface GetLevelDeltasMessage {
  type: "GET_LEVEL_DELTAS";
  handle: string;
}

/** 확장이 지원하는 저지. 문제 번호가 저지마다 겹치므로 태그 캐시를 이걸로 분리함 (없으면 boj) */
export type Oj = "boj" | "doj" | "jungol";

export interface GetTagLevelDeltasMessage {
  type: "GET_TAG_LEVEL_DELTAS";
  oj?: Oj;
  handle: string;
  problemId: number;
  level: number;
  tags: string[];
}

export interface GetCachedTagDeltasMessage {
  type: "GET_CACHED_TAG_DELTAS";
  oj?: Oj;
  handle: string;
}

/** GET /v3/problems/{problemId} 응답 */
export interface ProblemInfo {
  problemId: number; // solved.ac 번호 (DOJ/정올에서 요청한 번호와 다름)
  judgeIds: { ojId: string; problemId: string }[];
  title: string | null;
  level: number; // 0은 난이도 미정
  rated: boolean; // 레이팅 반영 여부는 givesNoRating이 아니라 이 값으로 판단
  givesNoRating: boolean;
  noRatingReasons: string[];
  solvedUserCount: number;
  tags: { key: string; isMeta: boolean }[];
}

export interface GetProblemInfoMessage {
  type: "GET_PROBLEM_INFO";
  oj: Oj;
  problemId: number; // 사이트에 보이는 번호
}

export interface GetHealthMessage {
  type: "GET_HEALTH";
}

export interface GetSetDeltasMessage {
  type: "GET_SET_DELTAS";
  handle: string;
  sets: number[][]; // 각 set: 길이 31, 인덱스=난이도, 값=그 난이도 문제 수
}

/** 팝업에 보여줄 로그인 상태. 토큰은 background 밖으로 내보내지 않음 */
export interface AuthStatus {
  loggedIn: boolean;
  handle: string | null;
  error: string | null; // 마지막 로그인/갱신 실패 안내
}

export interface AuthMessage {
  type: "AUTH_STATUS" | "AUTH_LOGIN" | "AUTH_LOGOUT";
}

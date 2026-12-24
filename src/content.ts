// content script는 classic script라 import를 쓸 수 없음 → 타입은 여기서 따로 선언
type DeltasResult =
  | { ok: true; data: { current: { rating: number }; deltaByLevel: number[] } }
  | { ok: false; code: string; message: string };

interface TagDeltaItem {
  key: string;
  solvedCount: number;
  currentRating: number;
  predictedRating: number;
  delta: { rating: number; problemSum: number; solvedBonus: number };
}
interface TagLevelDeltasData {
  handle: string;
  level: number;
  tagDeltas: TagDeltaItem[];
}
type TagDeltasResult =
  | { ok: true; data: TagLevelDeltasData }
  | { ok: false; code: string; message: string };

interface CachedTagEntry {
  level: number;
  tagsKey: string;
  data: TagLevelDeltasData;
}
type CachedTagMap = Record<string, CachedTagEntry>;
type CachedTagResult =
  | { ok: true; data: CachedTagMap }
  | { ok: false; code: string; message: string };

interface HealthStatus {
  clientVersion: string;
  minClientVersion: string | null;
  latestClientVersion: string | null;
  updateRequired: boolean;
  updateAvailable: boolean;
  message: string | null;
  updateUrl: string | null;
}
type HealthResult =
  | { ok: true; data: HealthStatus }
  | { ok: false; code: string; message: string };

interface SetDeltasData {
  current: { rating: number };
  deltas: number[];
}
type SetDeltasResult =
  | { ok: true; data: SetDeltasData }
  | { ok: false; code: string; message: string };

/** 문제 정보 경로 응답 중 여기서 쓰는 값 (types.ts의 ProblemInfo) */
interface ProblemInfo {
  level: number;
  rated: boolean;
  tags: { key: string }[];
}
type ProblemInfoResult =
  | { ok: true; data: ProblemInfo }
  | { ok: false; code: string; message: string };

(() => {

  const TABLE_SELECTOR = "table#problemset";
  const TIER_IMG_SELECTOR = "img.solvedac-tier";
  const SOLVED_LABEL_SELECTOR = ".problem-label-ac";

  const PROBLEM_TITLE_SELECTOR = "#problem_title";
  const PROBLEM_MENU_IMG_SELECTOR = ".problem-menu img.solvedac-tier";
  // 문제 페이지의 "알고리즘 분류" 링크들 (href가 절대/상대 경로 어느 쪽이든 매칭)
  const PROBLEM_TAG_SELECTOR = '#problem_tags a[href*="/problem/tag/"]';
  // 목록 표의 문제 번호 칸
  const LIST_PROBLEM_ID_SELECTOR = "td.list_problem_id";

  // 문제집(/workbook/view/N): 표에 id가 없고 제목은 .page-header h1
  const WORKBOOK_PATH_RE = /^\/workbook\/view\//;
  const WORKBOOK_TABLE_SELECTOR = ".table-responsive table";
  const WORKBOOK_TITLE_SELECTOR = ".page-header h1";
  const LEVEL_COUNT = 31; // 난이도 0~30 (set-deltas 요청의 각 set 길이)

  // ?imfeelinglucky 를 붙여 연 문제 목록(/problemset)에서는 모든 배지가 무지개로 빛남
  const LUCKY_PATH_RE = /^\/problemset/;
  const LUCKY_PARAM = "imfeelinglucky";

  const BADGE_CLASS = "boj-rating-delta";

  const TEST_RATING_OVERRIDE = null as number | null;

  // doj.kr 이면 DOJ 어댑터로 동작 (BOJ와 같은 배지/호버 박스/계산을 그대로 씀)
  const IS_DOJ = /(^|\.)doj\.kr$/.test(location.hostname);
  // jungol.co.kr 이면 JUNGOL 어댑터로 동작
  const IS_JUNGOL = /(^|\.)jungol\.co\.kr$/.test(location.hostname);
  const OJ = IS_DOJ ? "doj" : IS_JUNGOL ? "jungol" : "boj";

  /* ---------------- 설정 ---------------- */
  // types.ts의 SETTINGS_KEY / DEFAULT_SETTINGS와 같은 값 (classic script라 import 불가)

  const SETTINGS_KEY = "settings";
  const settings = {
    saver: false,
    rainbow: true,
    animation: true,
    tierChange: true,
    tagBox: true,
    totals: true,
  };

  async function loadSettings(): Promise<void> {
    try {
      const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] as
        | Record<string, unknown>
        | undefined;
      for (const key of Object.keys(settings) as Array<keyof typeof settings>) {
        const v = stored?.[key];
        if (typeof v === "boolean") settings[key] = v;
      }
    } catch {
      // 못 읽으면 기본값
    }
  }

  /* ---------------- 태그 ---------------- */

  // BOJ에 표시되는 이름 -> 서버 태그 키 (types.ts의 TAG_KEYS와 같은 목록)
  const TAG_NAME_TO_KEY = new Map<string, string>([
    ["수학", "math"],
    ["구현", "impl"],
    ["다이나믹 프로그래밍", "dp"],
    ["그리디", "greedy"],
    ["문자열", "string"],
    ["그래프", "graph"],
    ["기하학", "geom"],
    ["자료 구조", "ds"],
  ]);
  const squash = (s: string): string => s.replace(/\s+/g, "");
  const TAG_KEY_BY_SQUASHED = new Map<string, string>(
    Array.from(TAG_NAME_TO_KEY, ([name, key]) => [squash(name), key] as [string, string])
  );
  const TAG_NAME_BY_KEY = new Map<string, string>(
    Array.from(TAG_NAME_TO_KEY, ([name, key]) => [key, name] as [string, string])
  );

  /**
   * 태그 아이콘 SVG path (viewBox 0 0 24 24 기준). 나중에 d 값만 채우면 됨.
   *   - path 하나: "M..."          - 여러 개: ["M...", "M..."]
   *   - 아이콘별로 그리기 방식을 바꾸려면: { d: "M...", mode: "fill" }
   * 비어 있으면 빈 칸(슬롯)만 보임.
   */
  type IconMode = "stroke" | "fill";
  type IconDef = string | string[] | { d: string | string[]; mode?: IconMode };

  const TAG_ICON_PATHS: Record<string, IconDef> = {
    math: ["M3 19a2 2 0 0 0 2 2c2 0 2 -4 3 -9s1 -9 3 -9a2 2 0 0 1 2 2", "M5 12h6", "M15 12l6 6", "M15 18l6 -6"],
    impl: ["M11.414 10l-7.383 7.418a2.091 2.091 0 0 0 0 2.967a2.11 2.11 0 0 0 2.976 0l7.407 -7.385", "M18.121 15.293l2.586 -2.586a1 1 0 0 0 0 -1.414l-7.586 -7.586a1 1 0 0 0 -1.414 0l-2.586 2.586a1 1 0 0 0 0 1.414l7.586 7.586a1 1 0 0 0 1.414 0"],
    dp: ["M4 13a8 8 0 0 1 7 7a6 6 0 0 0 3 -5a9 9 0 0 0 6 -8a3 3 0 0 0 -3 -3a9 9 0 0 0 -8 6a6 6 0 0 0 -5 3", "M7 14a6 6 0 0 0 -3 6a6 6 0 0 0 6 -3", "M14 9a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"],
    greedy: ["M15 11v.01", "M5.173 8.378a3 3 0 1 1 4.656 -1.377", "M16 4v3.803a6.019 6.019 0 0 1 2.658 3.197h1.341a1 1 0 0 1 1 1v2a1 1 0 0 1 -1 1h-1.342c-.336 .95 -.907 1.8 -1.658 2.473v2.027a1.5 1.5 0 0 1 -3 0v-.583a6.04 6.04 0 0 1 -1 .083h-4a6.04 6.04 0 0 1 -1 -.083v.583a1.5 1.5 0 0 1 -3 0v-2l0 -.027a6 6 0 0 1 4 -10.473h2.5l4.5 -3"],
    string: ["M3 16v-6a2 2 0 1 1 4 0v6", "M3 13h4", "M10 8v6a2 2 0 1 0 4 0v-1a2 2 0 1 0 -4 0v1", "M20.732 12a2 2 0 0 0 -3.732 1v1a2 2 0 0 0 3.726 1.01"],
    graph: ["M14 6a2 2 0 1 0 -4 0a2 2 0 0 0 4 0", "M7 14a2 2 0 1 0 -4 0a2 2 0 0 0 4 0", "M21 14a2 2 0 1 0 -4 0a2 2 0 0 0 4 0", "M14 18a2 2 0 1 0 -4 0a2 2 0 0 0 4 0", "M12 8v8", "M6.316 12.496l4.368 -4.992", "M17.684 12.496l-4.366 -4.99"],
    geom: ["M5 4h14a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-7a1 1 0 0 0 -1 1v7a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-14a1 1 0 0 1 1 -1", "M4 8l2 0", "M4 12l3 0", "M4 16l2 0", "M8 4l0 2", "M12 4l0 3", "M16 4l0 2"],
    ds: ["M4 6a8 3 0 1 0 16 0a8 3 0 1 0 -16 0", "M4 6v6a8 3 0 0 0 16 0v-6", "M4 12v6a8 3 0 0 0 16 0v-6"],
  };
  const ICON_VIEWBOX = "0 0 24 24";
  // stroke: 선 아이콘(Lucide/Feather/Tabler 계열) — fill=none, stroke=currentColor
  // fill:   면 아이콘(Material/FontAwesome 계열) — fill=currentColor
  const ICON_DEFAULT_MODE: IconMode = "stroke";
  const ICON_STROKE_WIDTH = 2; // stroke 모드일 때 선 굵기 (viewBox 24 기준)
  const ICON_SLOT_PX = 28; // 아이콘 칸
  const ICON_SVG_PX = 20; // 칸 안의 실제 SVG 크기
  const ICON_SLOT_BG = "#f8f9fb";

  const HOVER_DELAY_MS = 200; // 스치듯 지나갈 때 요청이 나가지 않게 하는 지연

  /* ---------------- 티어 ---------------- */

  const TIER_MINS: ReadonlyArray<readonly [string, readonly number[]]> = [
    ["B", [30, 60, 90, 120, 150]],
    ["S", [200, 300, 400, 500, 650]],
    ["G", [800, 950, 1100, 1250, 1400]],
    ["P", [1600, 1750, 1900, 2000, 2100]],
    ["D", [2200, 2300, 2400, 2500, 2600]],
    ["R", [2700, 2800, 2850, 2900, 2950]],
  ];
  const TIER_STEPS: Array<{ min: number; label: string }> = [{ min: 0, label: "U" }];
  for (const [initial, mins] of TIER_MINS) {
    mins.forEach((min, i) => TIER_STEPS.push({ min, label: `${initial}${5 - i}` }));
  }
  TIER_STEPS.push({ min: 3000, label: "M" });

  function tierLabel(rating: number): string {
    let label = "U";
    for (const step of TIER_STEPS) {
      if (rating >= step.min) label = step.label;
      else break;
    }
    return label;
  }

  const BOJ_TIER_COLORS: Record<string, string> = {
    B: "#d6673b",
    S: "#5381a0",
    G: "#ffae35",
    P: "#1cd690",
    D: "#5387ff",
    R: "#ff217d",
  };
  const DOJ_TIER_COLORS: Record<string, string> = {
    B: "#AD5600",
    S: "#435F7A",
    G: "#EC9A00",
    P: "#27E2A4",
    D: "#00B4FC",
    R: "#FF0062",
  };
  // JUNGOL의 티어 색(--t: #ad5600 등)이 DOJ 팔레트와 같아서 그대로 씀
  const TIER_COLORS = IS_DOJ || IS_JUNGOL ? DOJ_TIER_COLORS : BOJ_TIER_COLORS;
  const TIER_LETTERS = ["B", "S", "G", "P", "D", "R"] as const;
  function colorForLabel(label: string): string | null {
    return TIER_COLORS[label.charAt(0)] ?? null;
  }

  function colorForLevel(level: number): string | null {
    if (!Number.isInteger(level) || level < 1 || level > 30) return null;
    return TIER_COLORS[TIER_LETTERS[Math.floor((level - 1) / 5)] ?? ""] ?? null;
  }

  function levelFromImg(img: HTMLImageElement | null): number | null {
    const m = /(-?\d+)\.svg(?:$|[?#])/.exec(img?.getAttribute("src") ?? "");
    return m && m[1] !== undefined ? Number(m[1]) : null;
  }

  /* ---------------- 핸들 (모든 사이트 공통) ---------------- */
  // 요청에 쓰는 핸들은 전부 resolveHandle()을 거침: 팝업에서 입력한 값 > 사이트에서 읽은 값

  const HANDLE_RE = /^[A-Za-z0-9_]{1,30}$/;
  const isHandle = (v: string): boolean => HANDLE_RE.test(v);

  // types.ts의 HANDLE_OVERRIDE_KEY와 같은 값 (classic script라 import 불가)
  const HANDLE_OVERRIDE_KEY = "handleOverride";

  async function resolveHandle(detected: string | null): Promise<string | null> {
    try {
      const stored = (await chrome.storage.local.get(HANDLE_OVERRIDE_KEY))[HANDLE_OVERRIDE_KEY];
      if (typeof stored === "string" && isHandle(stored)) return stored;
    } catch {
      // 저장소를 못 읽으면 사이트에서 읽은 값을 씀
    }
    return detected;
  }

  function getHandle(): string | null {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="username"]');
    const handle = meta?.content.trim() ?? "";
    return isHandle(handle) ? handle : null;
  }

  function problemIdFromPage(): number | null {
    const fromPath = /\/problem\/(\d+)/.exec(location.pathname);
    if (fromPath && fromPath[1] !== undefined) return Number(fromPath[1]);

    // 경로로 못 읽으면 문제 메뉴("1000번" 탭)의 링크에서 읽음
    for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>(".problem-menu a"))) {
      const m = /\/problem\/(\d+)\/?$/.exec(a.pathname);
      if (m && m[1] !== undefined) return Number(m[1]);
    }
    return null;
  }

  function problemIdFromRow(row: HTMLTableRowElement): number | null {
    const text = row.querySelector(LIST_PROBLEM_ID_SELECTOR)?.textContent?.trim() ?? "";
    if (/^\d+$/.test(text)) return Number(text);

    // 문제집 표에는 list_problem_id가 없음 → 문제 링크에서 읽음
    for (const a of Array.from(row.querySelectorAll<HTMLAnchorElement>('a[href*="/problem/"]'))) {
      const m = /^\/problem\/(\d+)\/?$/.exec(a.pathname);
      if (m && m[1] !== undefined) return Number(m[1]);
    }
    return null;
  }

  function findProblemTable(): HTMLTableElement | null {
    const byId = document.querySelector<HTMLTableElement>(TABLE_SELECTOR);
    if (byId) return byId;
    return WORKBOOK_PATH_RE.test(location.pathname)
      ? document.querySelector<HTMLTableElement>(WORKBOOK_TABLE_SELECTOR)
      : null;
  }

  // BOJ 영문 표기 (사이트 언어를 English로 쓰는 경우)
  const BOJ_TAG_EN_ALIASES: Array<[string, string]> = [
    ["mathematics", "math"],
    ["implementation", "impl"],
    ["dynamicprogramming", "dp"],
    ["greedyalgorithms", "greedy"],
    ["greedy", "greedy"],
    ["string", "string"],
    ["strings", "string"],
    ["graphtheory", "graph"],
    ["geometry", "geom"],
    ["datastructures", "ds"],
  ];
  const TAG_KEY_BY_ANY = new Map<string, string>([
    ...TAG_KEY_BY_SQUASHED,
    ...BOJ_TAG_EN_ALIASES,
  ]);
  const normTag = (s: string): string => s.replace(/^#/, "").replace(/[\s\-_]+/g, "").toLowerCase();

  /**
   * 문제 페이지의 "알고리즘 분류"에서 서버가 아는 태그 키만 읽음.
   * 태그 DOM이 늦게 생기거나 표기가 바뀌어도 되도록 호버할 때마다 다시 읽고,
   * 링크로 못 찾으면 섹션 안 말단 요소의 글자로 보충함.
   */
  function readTagKeys(): string[] {
    const keys = new Set<string>();
    const section = document.querySelector<HTMLElement>("#problem_tags");
    const scope: ParentNode = section ?? document;

    for (const a of Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/problem/tag/"]'))) {
      const key = TAG_KEY_BY_ANY.get(normTag(a.textContent ?? ""));
      if (key) keys.add(key);
    }
    if (keys.size === 0 && section) {
      for (const el of Array.from(section.querySelectorAll<HTMLElement>("*"))) {
        if (el.children.length > 0) continue;
        const text = el.textContent?.trim() ?? "";
        if (text.length === 0 || text.length > 40) continue;
        const key = TAG_KEY_BY_ANY.get(normTag(text));
        if (key) keys.add(key);
      }
    }
    return Array.from(keys).sort();
  }

  async function loadBojTags(
    handle: string,
    problemId: number,
    level: number,
    info: ProblemInfo | null
  ): Promise<TagDeltasResult> {
    // 문제 정보가 없으면 호버 시점에 페이지에서 읽음 (처음 로드 때 태그가 없었어도 동작)
    const tags = info ? infoTagKeys(info) : readTagKeys();
    if (tags.length === 0) return { ok: false, code: "NO_TAGS", message: "no supported tags" };
    return requestTagDeltas(handle, problemId, level, tags);
  }

  /* ---------------- 백그라운드 통신 ---------------- */

  async function send<T>(message: unknown): Promise<T | undefined> {
    try {
      return (await chrome.runtime.sendMessage(message)) as T | undefined;
    } catch {
      return undefined;
    }
  }

  const PROBLEM_INFO_WAIT_MS = 5000;

  /** 새 문제 정보 경로. 응답이 늦으면 기다리지 않고 실패로 처리함 (배지까지 안 뜨는 일이 없게) */
  async function fetchProblemInfo(problemId: number): Promise<ProblemInfoResult> {
    const timeout = new Promise<undefined>((resolve) =>
      setTimeout(() => resolve(undefined), PROBLEM_INFO_WAIT_MS)
    );
    const res = await Promise.race([
      send<ProblemInfoResult>({ type: "GET_PROBLEM_INFO", oj: OJ, problemId }),
      timeout,
    ]);
    return res ?? { ok: false, code: "NETWORK_ERROR", message: "no response" };
  }

  let problemInfoCache: { problemId: number; value: Promise<ProblemInfo | null> } | null = null;

  /**
   * 새 문제 정보 경로로 난이도/태그/레이팅 반영 여부를 받음.
   * 절약 모드거나 실패하면 null → 페이지에서 읽은 값으로 계산함. 문제 페이지용 (목록은 loadListTags로 호버할 때만)
   */
  function getProblemInfo(problemId: number): Promise<ProblemInfo | null> {
    if (settings.saver) return Promise.resolve(null);
    if (problemInfoCache?.problemId === problemId) return problemInfoCache.value;
    const value = fetchProblemInfo(problemId).then((res) => {
      if (res.ok) return res.data;
      console.debug("[BOJ Rating Preview]", "problem info failed:", res.code);
      return null;
    });
    problemInfoCache = { problemId, value };
    return value;
  }

  /** 문제 정보로 계산에 쓸 난이도를 정함. 레이팅에 반영되지 않는 문제면 null */
  function effectiveLevel(pageLevel: number | null, info: ProblemInfo | null): number | null {
    // 페이지에 난이도가 안 보이면(사용자가 숨김) 아무것도 표시하지 않음 — +N이 난이도를 알려주므로
    if (pageLevel === null || info === null) return pageLevel;
    return info.rated ? info.level : null;
  }

  /** 문제 정보의 태그 중 태그별 레이팅이 있는 것만 */
  function infoTagKeys(info: ProblemInfo): string[] {
    return info.tags.map((t) => t.key).filter((key) => TAG_NAME_BY_KEY.has(key)).sort();
  }

  async function requestTagDeltas(
    handle: string,
    problemId: number,
    level: number,
    tags: string[]
  ): Promise<TagDeltasResult> {
    const res = await send<TagDeltasResult>({
      type: "GET_TAG_LEVEL_DELTAS",
      oj: OJ,
      handle,
      problemId,
      level,
      tags,
    });
    return res ?? { ok: false, code: "NETWORK_ERROR", message: "no response" };
  }

  /** 목록의 배지용: 호버한 문제 하나만 문제 정보를 받아 태그별 변화를 계산. 절약 모드에서는 쓰지 않음 */
  function loadListTags(handle: string, problemId: number | null): TagBoxSource["load"] {
    if (settings.saver || problemId === null) return null;
    return async () => {
      const info = await fetchProblemInfo(problemId);
      if (!info.ok) return info;
      if (!info.data.rated) return { ok: false, code: "NOT_RATED", message: "not rated" };
      const tags = infoTagKeys(info.data);
      if (tags.length === 0) return { ok: false, code: "NO_TAGS", message: "no supported tags" };
      return requestTagDeltas(handle, problemId, info.data.level, tags);
    };
  }

  function errorText(code: string): string {
    switch (code) {
      case "RATE_LIMITED":
        return "요청이 너무 많아요. 잠시 후 다시 시도해 주세요.";
      case "USER_NOT_FOUND":
        return "유저 정보를 찾을 수 없어요.";
      case "NETWORK_ERROR":
        return "서버에 연결하지 못했어요.";
      case "TAGS_HIDDEN":
        return "문제의 '태그 보기'를 먼저 눌러 주세요. 태그를 펼치면 태그별 변화량을 볼 수 있어요.";
      case "PROBLEM_NOT_FOUND":
        return "솔브닥에 없는 문제예요.";
      case "NOT_RATED":
        return "레이팅에 반영되지 않는 문제예요.";
      case "NO_TAGS":
        return "태그별 변화량을 계산할 수 있는 태그가 없어요.";
      default:
        return `불러오지 못했어요 (${code}). 다시 호버하면 재시도해요.`;
    }
  }

  /* ---------------- 예측 / 배지 ---------------- */

  const ZERO_COLOR = "#000"; // +0이거나 레이팅에 반영되지 않는 문제
  // 어두운 테마에서도 검정 글자가 보이게 하는 흰 테두리 (밝은 배경에서는 보이지 않음)
  const ZERO_OUTLINE = "0 0 1px #fff, 1px 0 1px #fff, -1px 0 1px #fff, 0 1px 1px #fff, 0 -1px 1px #fff";
  const UNRATED: Prediction = { delta: 0, color: ZERO_COLOR, change: null, unrated: true };

  interface Prediction {
    unrated?: boolean; // 문제 정보의 rated가 false
    delta: number;
    color: string;
    change: { before: string; after: string } | null;
  }
  function predict(
    level: number | null,
    deltas: number[],
    currentRating: number
  ): Prediction | null {
    if (level === null) return null;
    const color = colorForLevel(level);
    const delta = deltas[level];
    if (color === null || delta === undefined) return null;

    const before = tierLabel(currentRating);
    const after = tierLabel(currentRating + delta);
    return { delta, color, change: after !== before ? { before, after } : null };
  }

  /** 문제 페이지용: 레이팅에 반영되지 않는 문제면 난이도와 상관없이 +0 */
  const predictProblem = (
    level: number | null,
    info: ProblemInfo | null,
    deltas: number[],
    rating: number
  ): Prediction | null => (info && !info.rated ? UNRATED : predict(level, deltas, rating));

  type BadgeLayout = "list" | "title" | "inline";

  /* 무지개 효과: <style> 없이 인라인 스타일 + Web Animations로 구현 (그라데이션 글자가 흐르고, 글로우 색이 한 바퀴 돎) */
  const RAINBOW_LOOP = [
    "#ff3b3b",
    "#ff9f1c",
    "#ffe14d",
    "#3ddc84",
    "#2ec5ff",
    "#5b6bff",
    "#c264ff",
    "#ff3b3b", // 처음 색으로 돌아와야 끊김 없이 이어짐
  ];
  const RAINBOW_PERIOD_MS = 3000;
  // solved.ac 마스터 아이콘(t31.svg)의 그라데이션 색
  const MASTER_LOOP = ["#c100e9", "#8c91ff", "#c100e9"];

  /** 글자에 그라데이션을 입힘. effects면 글로우와 움직임도 넣음 */
  function applyGradient(el: HTMLElement, colors: string[], effects: boolean): void {
    css(el, {
      backgroundImage: `linear-gradient(90deg, ${colors.join(", ")})`,
      backgroundSize: effects ? "200% 100%" : "100% 100%",
      backgroundClip: "text",
      color: "transparent",
    });
    el.style.setProperty("-webkit-background-clip", "text");
    el.style.setProperty("-webkit-text-fill-color", "transparent");
    if (!effects) return;
    el.style.filter = `drop-shadow(0 0 3px ${colors[0]}) drop-shadow(0 0 7px ${colors[0]})`;

    // 애니메이션을 껐거나 시스템이 움직임 줄이기 설정이면 정지 상태로
    if (!settings.animation || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    el.animate(
      [{ backgroundPosition: "0% 50%" }, { backgroundPosition: "200% 50%" }],
      { duration: RAINBOW_PERIOD_MS, iterations: Infinity, easing: "linear" }
    );
    el.animate(
      colors.map((c) => ({ filter: `drop-shadow(0 0 3px ${c}) drop-shadow(0 0 7px ${c})` })),
      { duration: RAINBOW_PERIOD_MS, iterations: Infinity, easing: "linear" }
    );
  }

  /** 마스터(M)에 도달하는 배지(예: R1 -> M)는 마스터 아이콘 색 */
  const reachesMaster = (p: Prediction): boolean => p.change !== null && p.change.after === "M";

  function makeBadge(p: Prediction, layout: BadgeLayout, forceRainbow = false): HTMLSpanElement {
    const rainbow = settings.rainbow && forceRainbow;
    const master = !rainbow && reachesMaster(p);
    const zero = p.delta === 0;
    const el = document.createElement("span");
    el.className = BADGE_CLASS;
    // position:relative — 호버 박스를 배지 기준으로 띄우기 위함
    const layoutStyle =
      layout === "list"
        ? "float:right;margin-left:12px;position:relative;"
        : layout === "inline"
          ? "margin-left:10px;font-size:14px;display:inline-flex;align-items:center;vertical-align:middle;position:relative;"
          : "margin-left:0.6em;font-size:0.5em;vertical-align:middle;display:inline-block;position:relative;";
    el.style.cssText = `${layoutStyle}font-weight:bold;white-space:nowrap;color:${zero ? ZERO_COLOR : p.color};`;

    // 텍스트 전용 래퍼: 무지개(투명 글자 + 글로우)는 여기에만 걸고,
    // 호버 박스는 el 의 자식(label 의 형제)으로 붙어서 영향을 안 받게 함
    const label = document.createElement("span");

    const tierSpan = (name: string): HTMLSpanElement => {
      const s = document.createElement("span");
      s.textContent = name;
      const c = rainbow || master ? null : colorForLabel(name); // 그라데이션일 땐 부모의 그라데이션을 그대로 씀
      if (c !== null) s.style.color = c;
      return s;
    };

    label.append(`+${p.delta}`);
    if (p.change && settings.tierChange) {
      label.append(" (", tierSpan(p.change.before), " -> ", tierSpan(p.change.after), ")");
      el.title = `이 문제를 풀면 예상 레이팅 +${p.delta}, 티어 ${p.change.before} -> ${p.change.after}`;
    } else {
      el.title = p.unrated
        ? "레이팅에 반영되지 않는 문제예요."
        : `이 문제를 풀면 예상 레이팅 +${p.delta}`;
    }

    if (rainbow) applyGradient(label, RAINBOW_LOOP, true);
    else if (master) applyGradient(label, MASTER_LOOP, settings.rainbow);
    else if (zero) label.style.textShadow = ZERO_OUTLINE;
    el.append(label);
    return el;
  }

  // css()는 아래 호버 박스 섹션에 있음 (함수 선언이라 위에서 써도 됨)

  /* ---------------- 호버 박스 ---------------- */
  // <style>을 주입하지 않고(페이지 CSS/CSP와 충돌 방지) 인라인 스타일 + Web Animations만 사용

  function css(el: HTMLElement, style: Partial<CSSStyleDeclaration>): void {
    Object.assign(el.style, style);
  }

  const fmtSigned = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);

  interface BoxParts {
    box: HTMLDivElement; // 배지에 붙는 바깥 래퍼 (투명 여백 포함 → 배지에서 박스로 마우스 이동 시 안 닫힘)
    panel: HTMLDivElement; // 실제로 보이는 카드
  }

  function makeBox(align: "left" | "right"): BoxParts {
    const box = document.createElement("div");
    box.className = "boj-tag-delta-box";
    css(box, {
      display: "none",
      position: "absolute",
      top: "100%",
      paddingTop: "6px",
      zIndex: "9999",
      minWidth: "280px",
      maxWidth: "380px",
      boxSizing: "border-box",
      fontSize: "13px",
      lineHeight: "1.4",
      fontWeight: "normal",
      letterSpacing: "normal",
      textAlign: "left",
      whiteSpace: "normal",
      cursor: "default",
      transformOrigin: `top ${align}`,
    });
    box.style[align] = "0";

    const panel = document.createElement("div");
    css(panel, {
      boxSizing: "border-box",
      padding: "10px 12px",
      background: "#fff",
      color: "#2d3748",
      border: "1px solid #d9dee5",
      borderRadius: "8px",
      boxShadow: "0 6px 20px rgba(0,0,0,0.14)",
    });
    box.append(panel);
    return { box, panel };
  }

  function renderLoading(panel: HTMLElement): void {
    const row = document.createElement("div");
    css(row, { display: "flex", alignItems: "center", gap: "8px", color: "#718096" });

    const spinner = document.createElement("span");
    css(spinner, {
      display: "inline-block",
      flex: "none",
      width: "14px",
      height: "14px",
      boxSizing: "border-box",
      border: "2px solid #d9dee5",
      borderTopColor: "#5381a0",
      borderRadius: "50%",
    });
    if (settings.animation) {
      spinner.animate(
        [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
        { duration: 800, iterations: Infinity }
      );
    }

    row.append(spinner, "태그별 예상 변화를 불러오는 중…");
    panel.replaceChildren(row);
  }

  function renderMessage(panel: HTMLElement, text: string): void {
    const el = document.createElement("div");
    el.textContent = text;
    css(el, { color: "#718096" });
    panel.replaceChildren(el);
  }

  function makeIcon(key: string): HTMLSpanElement {
    const slot = document.createElement("span");
    css(slot, {
      display: "inline-flex",
      flex: "none",
      alignItems: "center",
      justifyContent: "center",
      width: `${ICON_SLOT_PX}px`,
      height: `${ICON_SLOT_PX}px`,
      borderRadius: "6px",
      color: "#4a5568",
    });
    slot.style.setProperty("background", ICON_SLOT_BG, "important"); // 사이트 CSS가 덮어쓰지 못하게

    const SVG_NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", ICON_VIEWBOX);
    svg.setAttribute("width", String(ICON_SVG_PX));
    svg.setAttribute("height", String(ICON_SVG_PX));
    svg.setAttribute("aria-hidden", "true");
    svg.style.setProperty("background", "none", "important");

    const def = TAG_ICON_PATHS[key] ?? "";
    const isObj = typeof def === "object" && !Array.isArray(def);
    const raw = isObj ? def.d : def;
    const mode: IconMode = (isObj ? def.mode : undefined) ?? ICON_DEFAULT_MODE;

    if (mode === "stroke") {
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", String(ICON_STROKE_WIDTH));
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
    } else {
      svg.setAttribute("fill", "currentColor");
      svg.setAttribute("stroke", "none");
    }

    for (const d of Array.isArray(raw) ? raw : [raw]) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    slot.append(svg);
    return slot;
  }

  function makeRow(t: TagDeltaItem): HTMLLIElement {
    const li = document.createElement("li");
    css(li, { display: "flex", alignItems: "center", gap: "10px", margin: "0", padding: "0" });

    const body = document.createElement("div");
    css(body, { flex: "1 1 auto", minWidth: "0" });

    const name = document.createElement("div");
    name.textContent = TAG_NAME_BY_KEY.get(t.key) ?? t.key;
    css(name, { fontWeight: "600" });

    const detail = document.createElement("div");
    detail.textContent =
      `${t.currentRating} → ${t.predictedRating}` +
      ` · 문제합 ${fmtSigned(t.delta.problemSum)}` +
      ` · 보너스 ${fmtSigned(t.delta.solvedBonus)}` +
      ` · 풀이 ${t.solvedCount}`;
    css(detail, { fontSize: "12px", color: "#718096" });

    body.append(name, detail);

    const delta = document.createElement("span");
    delta.textContent = fmtSigned(t.delta.rating);
    css(delta, {
      flex: "none",
      fontWeight: "bold",
      color: t.delta.rating > 0 ? "#2b8a3e" : "#718096",
    });

    li.append(makeIcon(t.key), body, delta);
    return li;
  }

  function renderData(panel: HTMLElement, data: TagLevelDeltasData): void {
    const head = document.createElement("div");
    head.textContent = `태그별 예상 레이팅 변화 (난이도 ${data.level})`;
    css(head, { fontSize: "12px", fontWeight: "bold", color: "#718096", marginBottom: "8px" });

    if (data.tagDeltas.length === 0) {
      const empty = document.createElement("div");
      empty.textContent = "표시할 태그 정보가 없어요.";
      css(empty, { color: "#718096" });
      panel.replaceChildren(head, empty);
      return;
    }

    const list = document.createElement("ul");
    css(list, {
      display: "flex",
      flexDirection: "column",
      gap: "8px",
      margin: "0",
      padding: "0",
      listStyle: "none",
    });
    for (const t of data.tagDeltas) list.append(makeRow(t));
    panel.replaceChildren(head, list);
  }

  interface TagBoxSource {
    initial: TagLevelDeltasData | null; // 이미 캐시에 있는 값
    load: (() => Promise<TagDeltasResult>) | null; // 없으면 호버 시 요청
    emptyMessage: string; // initial도 load도 없을 때 보여줄 문구
    // true면 박스를 body에 붙이고 position:fixed로 띄움 (표가 overflow 컨테이너 안에 있어 잘리는 사이트용)
    floating?: boolean;
  }

  const floatingBoxes = new Set<{ badge: HTMLElement; box: HTMLElement }>();

  /** 배지가 사라진(페이지 전환/표 갱신) floating 박스를 body에서 치움 */
  function sweepFloatingBoxes(): void {
    for (const item of Array.from(floatingBoxes)) {
      if (!item.badge.isConnected) {
        item.box.remove();
        floatingBoxes.delete(item);
      }
    }
  }

  function attachTagBox(badge: HTMLElement, align: "left" | "right", source: TagBoxSource): void {
    if (!settings.tagBox) return;
    const { box, panel } = makeBox(align);
    const floating = source.floating === true;
    if (floating) {
      css(box, { position: "fixed", top: "0px", left: "", right: "", zIndex: "2147483000" });
      document.body.append(box);
      floatingBoxes.add({ badge, box });
    } else {
      badge.append(box);
    }
    badge.removeAttribute("title"); // 네이티브 툴팁이 박스 위에 겹치지 않게
    badge.style.cursor = "help";

    let data = source.initial;
    let loading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    // floating 박스를 배지 아래(공간이 없으면 위)에 붙이고, 화면 밖으로 나가지 않게 보정
    const place = (): void => {
      if (!floating) return;
      const r = badge.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      const w = box.offsetWidth;
      if (align === "right") {
        box.style.left = "";
        box.style.right = `${Math.max(0, vw - Math.max(r.right, Math.min(w, vw)))}px`;
      } else {
        box.style.right = "";
        box.style.left = `${Math.max(0, Math.min(r.left, vw - w))}px`;
      }
      box.style.paddingTop = "6px";
      box.style.paddingBottom = "0px";
      box.style.top = `${r.bottom}px`;
      const h = box.offsetHeight;
      if (r.bottom + h > vh && r.top - h > 0) {
        box.style.paddingTop = "0px";
        box.style.paddingBottom = "6px";
        box.style.top = `${r.top - h}px`;
      }
    };

    const closeNow = (): void => {
      clearTimeout(timer);
      clearTimeout(closeTimer);
      box.style.display = "none";
      if (floating) {
        window.removeEventListener("scroll", closeNow, true);
        window.removeEventListener("resize", closeNow);
      }
    };

    const open = (): void => {
      box.style.display = "block";
      if (floating) {
        place();
        window.addEventListener("scroll", closeNow, true);
        window.addEventListener("resize", closeNow);
      }
      if (settings.animation) {
        box.animate(
          [
            { opacity: 0, transform: "translateY(-4px) scale(0.97)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 140, easing: "ease-out" }
        );
      }

      if (data) {
        renderData(panel, data);
        place();
        return;
      }
      if (!source.load) {
        renderMessage(panel, source.emptyMessage);
        place();
        return;
      }
      if (loading) return; // 이미 로딩 표시 중

      loading = true;
      renderLoading(panel);
      place();
      void source.load().then((res) => {
        loading = false;
        if (res.ok) {
          data = res.data;
          renderData(panel, data);
        } else {
          console.debug("[BOJ Rating Preview]", res.code);
          renderMessage(panel, errorText(res.code));
        }
        place(); // 내용이 바뀌면 높이도 바뀜
      });
    };

    badge.addEventListener("mouseenter", () => {
      clearTimeout(timer);
      clearTimeout(closeTimer);
      timer = setTimeout(() => {
        if (box.style.display !== "block") open();
      }, HOVER_DELAY_MS);
    });
    badge.addEventListener("mouseleave", () => {
      clearTimeout(timer);
      if (floating) closeTimer = setTimeout(closeNow, 120); // 배지 → 박스로 마우스가 건너갈 시간
      else box.style.display = "none";
    });
    if (floating) {
      box.addEventListener("mouseenter", () => clearTimeout(closeTimer));
      box.addEventListener("mouseleave", () => {
        closeTimer = setTimeout(closeNow, 120);
      });
    }
  }

  /* ---------------- 페이지 적용 ---------------- */

  // BOJ는 이 너비 아래에서 표를 .table-responsive(가로 스크롤 + 줄바꿈 없음)로 바꿈
  const BOJ_NARROW = window.matchMedia("(max-width: 767px)");

  /**
   * BOJ 표의 제목 칸에 배지를 넣음. 넓으면 칸 오른쪽 끝에 띄우고, 좁으면 제목 바로 뒤에 이어 붙임
   * (줄바꿈이 없는 칸에서 float은 칸 너비에 반영되지 않아 제목과 겹침). 창 크기가 바뀌면 다시 배치함.
   */
  function placeInBojCell(cell: HTMLElement, badge: HTMLElement): void {
    const place = (): void => {
      if (BOJ_NARROW.matches) {
        css(badge, { cssFloat: "none", display: "inline-block" });
        cell.append(badge);
      } else {
        css(badge, { cssFloat: "right", display: "" });
        cell.prepend(badge);
      }
    };
    place();
    BOJ_NARROW.addEventListener("change", place);
  }

  function applyToTable(
    table: HTMLTableElement,
    deltas: number[],
    rating: number,
    cached: CachedTagMap,
    lucky: boolean,
    handle: string
  ): void {
    for (const row of Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"))) {
      // 열 순서는 페이지마다 다름(문제 목록: 2번째, 단계별 문제: 3번째) → 티어 아이콘이 든 칸을 제목 칸으로 사용.
      // 단계별 문제의 설명 행(colspan)처럼 아이콘이 없는 행은 여기서 걸러짐
      const img = row.querySelector<HTMLImageElement>(TIER_IMG_SELECTOR);
      const cell = img?.closest("td");
      if (!img || !cell || cell.querySelector(`.${BADGE_CLASS}`)) continue;
      if (row.querySelector(SOLVED_LABEL_SELECTOR)) continue;

      const level = levelFromImg(img);
      const p = predict(level, deltas, rating);
      if (!p) continue;

      const badge = makeBadge(p, "list", lucky);
      placeInBojCell(cell, badge);

      // 목록에는 태그 정보가 없으므로 캐시된 (난이도가 같은) 것을 쓰고, 없으면 호버할 때 받아옴 (절약 모드면 안내 문구만)
      const id = problemIdFromRow(row);
      const entry = id !== null ? cached[String(id)] : undefined;
      const hit = entry && entry.level === level ? entry.data : null;
      attachTagBox(badge, "right", {
        initial: hit,
        load: loadListTags(handle, id),
        floating: true, // 좁은 화면의 .table-responsive(overflow)에 잘리지 않게
        emptyMessage:
          "이 문제의 태그 정보가 아직 없어요. 문제 페이지에서 배지에 호버하면 여기에도 표시돼요.",
      });
    }
  }

  function applyToProblemPage(
    titleEl: HTMLElement,
    deltas: number[],
    rating: number,
    handle: string,
    problemId: number | null,
    info: ProblemInfo | null
  ): void {
    const heading = titleEl.parentElement;
    if (!heading || heading.querySelector(`.${BADGE_CLASS}`)) return;
    if (heading.querySelector(SOLVED_LABEL_SELECTOR)) return;

    const level = effectiveLevel(
      levelFromImg(document.querySelector<HTMLImageElement>(PROBLEM_MENU_IMG_SELECTOR)),
      info
    );
    const p = predictProblem(level, info, deltas, rating);
    if (!p) return;

    const badge = makeBadge(p, "title");
    titleEl.after(badge);

    // 정보를 못 읽어도 박스는 붙여서, 이유를 화면에 보여줌 (조용히 실패하지 않게)
    let load: TagBoxSource["load"] = null;
    let emptyMessage = "태그별 변화량을 계산할 수 있는 태그가 없어요.";
    if (p.unrated) {
      emptyMessage = errorText("NOT_RATED");
    } else if (level === null || problemId === null) {
      console.debug("[BOJ Rating Preview]", "problem info not found", { level, problemId });
      emptyMessage = "문제 정보를 읽지 못했어요.";
    } else {
      load = () => loadBojTags(handle, problemId, level, info);
    }
    attachTagBox(badge, "left", { initial: null, load, emptyMessage });
  }

  /* ---------------- 문제집: 제목 옆 총 상승 레이팅 ---------------- */

  // 아직 안 푼 문제의 난이도별 개수 (인덱스 = 난이도). 난이도 없는 문제(0)는 상승분이 없어 제외
  function countUnsolvedByLevel(table: HTMLTableElement): { counts: number[]; total: number } {
    const counts = new Array<number>(LEVEL_COUNT).fill(0);
    let total = 0;
    for (const row of Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"))) {
      const img = row.querySelector<HTMLImageElement>(TIER_IMG_SELECTOR);
      if (!img || row.querySelector(SOLVED_LABEL_SELECTOR)) continue;
      const level = levelFromImg(img);
      if (level === null || !Number.isInteger(level) || level < 1 || level > 30) continue;
      counts[level] = (counts[level] ?? 0) + 1;
      total++;
    }
    return { counts, total };
  }

  // 총 레이팅을 못 받았을 때 조용히 사라지지 않도록, 회색 "?" 배지로 이유를 보여줌
  function showWorkbookError(heading: HTMLElement, code: string, what = "문제집"): void {
    if (heading.querySelector(`.${BADGE_CLASS}`)) return;
    const el = document.createElement("span");
    el.className = BADGE_CLASS;
    el.textContent = "?";
    el.title = `${what} 총 상승 레이팅을 불러오지 못했어요 (${code})`;
    el.style.cssText =
      "margin-left:0.6em;font-size:0.5em;vertical-align:middle;display:inline-block;font-weight:bold;color:#a0aec0;cursor:help;";
    heading.append(el);
  }

  async function applyWorkbookTotal(table: HTMLTableElement, handle: string): Promise<void> {
    const heading = document.querySelector<HTMLElement>(WORKBOOK_TITLE_SELECTOR);
    if (!heading || heading.querySelector(`.${BADGE_CLASS}`)) return;

    const { counts, total } = countUnsolvedByLevel(table);
    if (total === 0) return; // 다 풀었거나 난이도 정보가 없음

    const res = await send<SetDeltasResult>({ type: "GET_SET_DELTAS", handle, sets: [counts] });
    if (!res || !res.ok) {
      const code = res && !res.ok ? res.code : "NO_RESPONSE";
      console.debug("[BOJ Rating Preview]", "set-deltas failed:", code);
      showWorkbookError(heading, code);
      return;
    }
    const delta = res.data.deltas[0];
    if (delta === undefined || heading.querySelector(`.${BADGE_CLASS}`)) return;

    const rating = res.data.current.rating;
    const before = tierLabel(rating);
    const after = tierLabel(rating + delta);
    const change = after !== before ? { before, after } : null;

    const badge = makeBadge({ delta, color: colorForLabel(after) ?? "#718096", change }, "title");
    badge.title =
      `안 푼 ${total}문제를 모두 풀면 예상 레이팅 +${delta}` +
      (change ? `, 티어 ${change.before} -> ${change.after}` : "");
    heading.append(badge);
  }

  /* ---------------- 단계별로 풀어보기 (/step): 단계 총 상승 레이팅 ---------------- */
  // 단계 안(/step/N)에 들어가면 안 푼 문제의 총 상승분을 계산해 캐시에 저장하고,
  // 단계 목록(/step)에서는 캐시된 값을 단계 이름 옆에 보여줌. 단계에 다시 들어가면 새로 계산해 덮어씀.

  const STEP_DETAIL_PATH_RE = /^\/step\/(\d+)\/?$/;
  const STEP_LIST_PATH_RE = /^\/step\/?$/;
  const STEP_TITLE_SELECTOR = ".breadcrumbs h1";
  const STEP_LIST_ROW_SELECTOR = ".container.content table tbody tr";
  const STEP_CACHE_PREFIX = "stepTotalCache:";

  interface StepTotalEntry {
    delta: number; // 안 푼 문제를 전부 풀었을 때의 예상 상승분
    rating: number; // 계산 당시 레이팅 (티어 변화 표시용)
    unsolved: number; // 계산에 쓴 안 푼 문제 수
    solved: number; // 그때 푼 문제 수 (목록의 "내가 맞은 문제"와 비교해 오래된 값을 알아냄)
    savedAt: number;
  }
  type StepTotalCache = Record<string, StepTotalEntry>;

  const stepCacheKey = (handle: string): string => `${STEP_CACHE_PREFIX}${handle.toLowerCase()}`;

  async function readStepCache(handle: string): Promise<StepTotalCache> {
    const key = stepCacheKey(handle);
    try {
      const stored = await chrome.storage.local.get(key);
      return (stored[key] as StepTotalCache | undefined) ?? {};
    } catch {
      return {};
    }
  }

  async function saveStepEntry(handle: string, stepId: string, entry: StepTotalEntry): Promise<void> {
    try {
      const cache = await readStepCache(handle);
      cache[stepId] = entry;
      await chrome.storage.local.set({ [stepCacheKey(handle)]: cache });
    } catch {
      // 저장에 실패해도 화면 표시는 그대로 → 다음에 다시 저장됨
    }
  }

  function makeStepTotalBadge(entry: StepTotalEntry, layout: BadgeLayout): HTMLSpanElement {
    const before = tierLabel(entry.rating);
    const after = tierLabel(entry.rating + entry.delta);
    const change = after !== before ? { before, after } : null;
    const badge = makeBadge({ delta: entry.delta, color: colorForLabel(after) ?? "#718096", change }, layout);
    badge.title =
      `안 푼 ${entry.unsolved}문제를 모두 풀면 예상 레이팅 +${entry.delta}` +
      (change ? `, 티어 ${change.before} -> ${change.after}` : "");
    return badge;
  }

  function countSolvedRows(table: HTMLTableElement): number {
    return Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr")).filter(
      (row) => row.querySelector(SOLVED_LABEL_SELECTOR) !== null
    ).length;
  }

  /** /step/N: 제목 옆에 총 상승 레이팅을 띄우고 캐시를 갱신 */
  async function applyStepTotal(table: HTMLTableElement, handle: string, stepId: string): Promise<void> {
    const heading = document.querySelector<HTMLElement>(STEP_TITLE_SELECTOR);
    if (!heading) return;

    const show = (entry: StepTotalEntry): void => {
      heading.querySelector(`.${BADGE_CLASS}`)?.remove();
      if (entry.unsolved > 0) heading.append(makeStepTotalBadge(entry, "title"));
    };

    // 이전에 저장된 값을 먼저 보여주고, 새로 계산되면 교체
    const cached = (await readStepCache(handle))[stepId];
    if (cached) show(cached);

    const { counts, total } = countUnsolvedByLevel(table);
    const solved = countSolvedRows(table);

    if (total === 0) {
      // 다 풀었거나 난이도 정보가 없음 → 0으로 갱신해 목록에서도 표시가 사라지게 함
      const entry: StepTotalEntry = {
        delta: 0,
        rating: cached?.rating ?? 0,
        unsolved: 0,
        solved,
        savedAt: Date.now(),
      };
      heading.querySelector(`.${BADGE_CLASS}`)?.remove();
      await saveStepEntry(handle, stepId, entry);
      return;
    }

    const res = await send<SetDeltasResult>({ type: "GET_SET_DELTAS", handle, sets: [counts] });
    if (!res || !res.ok) {
      const code = res && !res.ok ? res.code : "NO_RESPONSE";
      console.debug("[BOJ Rating Preview]", "step set-deltas failed:", code);
      if (!cached) showWorkbookError(heading, code, "단계");
      return;
    }
    const delta = res.data.deltas[0];
    if (delta === undefined) return;

    const entry: StepTotalEntry = {
      delta,
      rating: res.data.current.rating,
      unsolved: total,
      solved,
      savedAt: Date.now(),
    };
    show(entry);
    await saveStepEntry(handle, stepId, entry);
  }

  /** /step: 들어가 본 적 있는 단계 옆에 캐시된 총 상승 레이팅을 띄움 */
  async function applyToStepList(handle: string): Promise<void> {
    const cache = await readStepCache(handle);
    for (const row of Array.from(document.querySelectorAll<HTMLTableRowElement>(STEP_LIST_ROW_SELECTOR))) {
      const a = row.querySelector<HTMLAnchorElement>('a[href*="/step/"]');
      const m = a ? STEP_DETAIL_PATH_RE.exec(a.pathname) : null;
      const cell = a?.closest("td");
      if (!m || m[1] === undefined || !cell || cell.querySelector(`.${BADGE_CLASS}`)) continue;

      const entry = cache[m[1]];
      if (!entry || entry.unsolved <= 0) continue;

      // 목록의 "총 문제 / 내가 맞은 문제"로 완료 여부와 캐시가 오래됐는지 확인
      const totalProblems = Number(row.cells[4]?.textContent?.trim());
      const solvedNow = Number(row.cells[5]?.textContent?.trim());
      if (Number.isInteger(totalProblems) && Number.isInteger(solvedNow) && solvedNow >= totalProblems) continue;

      const badge = makeStepTotalBadge(entry, "list");
      if (Number.isInteger(solvedNow) && solvedNow !== entry.solved) {
        badge.style.opacity = "0.5";
        badge.title += " (마지막으로 들어간 뒤 푼 문제가 달라요. 단계에 들어가면 갱신돼요)";
      }
      placeInBojCell(cell, badge);
    }
  }

  /* ---------------- 업데이트 안내 팝업 ---------------- */

  const UPDATE_NOTICE_CLASS = "boj-moreinfo-update-notice";
  const DISMISS_KEY = "updateNoticeDismissed"; // 선택적 업데이트 안내를 닫은 최신 버전
  const AVAILABLE_NOTICE_MS = 3000; // 선택 업데이트 팝업은 이 시간 뒤 자동으로 사라짐

  function showUpdateNotice(h: HealthStatus, onClose: () => void): void {
    if (document.querySelector(`.${UPDATE_NOTICE_CLASS}`)) return;

    const box = document.createElement("div");
    box.className = UPDATE_NOTICE_CLASS;
    css(box, {
      position: "fixed",
      right: "16px",
      bottom: "16px",
      zIndex: "2147483647",
      boxSizing: "border-box",
      width: "320px",
      maxWidth: "calc(100vw - 32px)",
      padding: "12px 14px",
      background: "#fff",
      color: "#2d3748",
      border: `1px solid ${h.updateRequired ? "#f0b4b4" : "#d9dee5"}`,
      borderLeft: `4px solid ${h.updateRequired ? "#e03131" : "#5381a0"}`,
      borderRadius: "8px",
      boxShadow: "0 6px 20px rgba(0,0,0,0.18)",
      font: "13px/1.5 sans-serif",
      textAlign: "left",
    });

    const title = document.createElement("div");
    title.textContent = h.updateRequired
      ? "MoreInfo 업데이트가 필요해요"
      : "MoreInfo 새 버전이 있어요";
    css(title, { fontWeight: "bold", marginBottom: "4px", paddingRight: "18px" });

    const body = document.createElement("div");
    body.textContent =
      h.message ??
      (h.updateRequired
        ? `서버가 변경되어 현재 버전(${h.clientVersion})은 정상적으로 동작하지 않을 수 있어요.` +
          ` ${h.minClientVersion} 이상으로 업데이트해 주세요.`
        : `현재 ${h.clientVersion} → 최신 ${h.latestClientVersion}`);

    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "닫기");
    css(close, {
      position: "absolute",
      top: "6px",
      right: "8px",
      padding: "0 4px",
      border: "0",
      background: "transparent",
      color: "#718096",
      font: "18px/1 sans-serif",
      cursor: "pointer",
    });
    close.addEventListener("click", () => {
      box.remove();
      onClose();
    });

    box.append(title, body);

    if (h.updateUrl) {
      const link = document.createElement("a");
      link.href = h.updateUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "업데이트 하러 가기";
      css(link, { display: "inline-block", marginTop: "6px", color: "#1c7ed6", fontWeight: "bold" });
      box.append(link);
    }

    box.append(close);
    document.body.append(box);

    if (!h.updateRequired) setTimeout(() => box.remove(), AVAILABLE_NOTICE_MS);
  }

  /* --- 디버그: 서버 없이 팝업을 테스트 (스토어 제출 전에 DEBUG_PARAMS_ENABLED를 false로) ---
   * 백준 문제/목록 페이지 주소 뒤에 ?moreinfo_debug_update=값 을 붙이면 됨
   *   required  : 필수 업데이트 팝업 (기본 문구)
   *   available : 선택 업데이트 팝업 (닫은 기록과 무관하게 항상 표시, 기록도 안 남김)
   *   server    : 서버가 message/updateUrl을 준 경우의 필수 팝업
   *   clear     : "선택 업데이트를 닫음" 기록을 지우고 평소처럼 진행
   */
  const DEBUG_PARAMS_ENABLED = true;
  const DEBUG_PARAM = "moreinfo_debug_update";

  function debugHealthFromUrl(): HealthStatus | "clear" | null {
    if (!DEBUG_PARAMS_ENABLED) return null;
    const value = new URLSearchParams(location.search).get(DEBUG_PARAM);
    const base: HealthStatus = {
      clientVersion: "debug",
      minClientVersion: "9.9.9",
      latestClientVersion: "9.9.9",
      updateRequired: false,
      updateAvailable: false,
      message: null,
      updateUrl: null,
    };
    switch (value) {
      case "required":
        return { ...base, updateRequired: true };
      case "available":
        return { ...base, updateAvailable: true };
      case "server":
        return {
          ...base,
          updateRequired: true,
          message: "[디버그] 서버가 보낸 안내 문구 예시예요.",
          updateUrl: "https://github.com/LacyCat/MoreInfo-Extension/releases/latest",
        };
      case "clear":
        return "clear";
      default:
        return null;
    }
  }

  async function checkUpdateNotice(): Promise<void> {
    const debug = debugHealthFromUrl();
    if (debug === "clear") {
      await chrome.storage.local.remove(DISMISS_KEY).catch(() => undefined);
      console.debug("[BOJ Rating Preview]", "debug: dismissed-notice record cleared");
    } else if (debug) {
      console.debug("[BOJ Rating Preview]", "debug update notice");
      showUpdateNotice(debug, () => undefined);
      return;
    }

    const res = await send<HealthResult>({ type: "GET_HEALTH" });
    if (!res || !res.ok) return; // Health를 못 받으면 조용히 넘어감
    const h = res.data;
    if (!h.updateRequired && !h.updateAvailable) return;

    if (h.updateRequired) {
      // 필수 업데이트는 페이지를 열 때마다 보여줌 (닫기는 이 페이지에서만)
      showUpdateNotice(h, () => undefined);
      return;
    }

    // 선택 업데이트는 같은 최신 버전에 대해 한 번 닫으면 다시 안 보여줌
    const latest = h.latestClientVersion ?? "";
    try {
      const stored = await chrome.storage.local.get(DISMISS_KEY);
      if (stored[DISMISS_KEY] === latest) return;
    } catch {
      // 저장소를 못 읽으면 그냥 보여줌
    }
    showUpdateNotice(h, () => {
      void chrome.storage.local.set({ [DISMISS_KEY]: latest }).catch(() => undefined);
    });
  }

  /* ---------------- DOJ (doj.kr) ---------------- */
  // DOJ는 Next.js SPA라 페이지 이동/표 갱신이 새로고침 없이 일어남 → MutationObserver로 계속 확인함.
  // 난이도/태그는 사이트가 기본으로 숨겨 두므로(스포일러 방지), 사용자가 직접 공개한 뒤에만 표시함.

  const DOJ_LOCALE = "(?:/[A-Za-z]{2}(?:-[A-Za-z]{2})?)?";
  const DOJ_LIST_PATH_RE = new RegExp(`^${DOJ_LOCALE}/problems/?$`);
  const DOJ_PROBLEM_PATH_RE = new RegExp(`^${DOJ_LOCALE}/problems/(\\d+)/?$`);

  const DOJ_HANDLE_SELECTOR = ".header-user-trigger .rated-handle-text";
  const DOJ_LIST_TABLE_SELECTOR = "table.doj-archive-table";
  const DOJ_UNTRIED_SELECTOR = ".doj-score-empty"; // 상태 칸의 "미시도"
  const DOJ_DIFFICULTY_BADGE_SELECTOR = ".doj-difficulty-badge";
  const DOJ_TITLE_DIFFICULTY_SELECTOR = ".problem-title-difficulty";
  const DOJ_TAG_SECTION_SELECTOR = ".problem-tags-section";
  const DOJ_TAG_TOGGLE_SELECTOR = ".problem-meta-tag-toggle";
  const SPA_KEY_ATTR = "data-moreinfo-key";
  const SPA_STATE_TTL_MS = 60_000;

  const DOJ_TIER_NAMES = ["bronze", "silver", "gold", "platinum", "diamond", "ruby"];
  const ROMAN_TO_NUM: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5 };

  /** "Silver V" / "S5" 같은 표기 -> 난이도 레벨(1~30). 해석 못 하면(언레이티드 포함) null */
  function levelFromDojTierText(text: string): number | null {
    const full = /\b(Bronze|Silver|Gold|Platinum|Diamond|Ruby)\s+(IV|V|I{1,3})\b/i.exec(text);
    if (full && full[1] !== undefined && full[2] !== undefined) {
      const tier = DOJ_TIER_NAMES.indexOf(full[1].toLowerCase());
      const n = ROMAN_TO_NUM[full[2].toLowerCase()];
      if (tier >= 0 && n !== undefined) return tier * 5 + (6 - n);
    }
    const short = /\b([BSGPDR])([1-5])\b/.exec(text);
    if (short && short[1] !== undefined && short[2] !== undefined) {
      return "BSGPDR".indexOf(short[1]) * 5 + (6 - Number(short[2]));
    }
    return null;
  }

  /** strict면 .doj-difficulty-badge 가 있을 때만 읽음 (목록 행에서 엉뚱한 글자를 티어로 오인하지 않게) */
  function readDojLevel(root: Element, strict: boolean): number | null {
    const badge = root.querySelector<HTMLElement>(DOJ_DIFFICULTY_BADGE_SELECTOR);
    if (!badge && strict) return null;
    const scope: Element = badge ?? root;
    const texts: Array<string | null | undefined> = [
      scope.getAttribute("title"),
      scope.querySelector(".doj-archive-difficulty-compact")?.textContent,
      scope.textContent,
    ];
    for (const t of texts) {
      if (!t) continue;
      const level = levelFromDojTierText(t);
      if (level !== null) return level;
    }
    return null;
  }

  function getDojHandle(): string | null {
    const text = document.querySelector(DOJ_HANDLE_SELECTOR)?.textContent?.trim() ?? "";
    if (isHandle(text)) return text;
    const label = document.querySelector(".header-user-trigger")?.getAttribute("aria-label") ?? "";
    const first = label.split(/\s+/)[0] ?? "";
    return isHandle(first) ? first : null;
  }

  // DOJ 태그 표기 -> 서버 태그 키. 공백/기호를 지우고 소문자로 맞춘 뒤 비교함
  const DOJ_TAG_ALIASES: Array<[string, string[]]> = [
    ["math", ["수학", "math", "mathematics"]],
    ["impl", ["구현", "implementation", "impl"]],
    ["dp", ["다이나믹프로그래밍", "동적계획법", "dp", "dynamicprogramming"]],
    ["greedy", ["그리디알고리즘", "그리디", "greedy"]],
    ["string", ["문자열", "string", "strings"]],
    ["graph", ["그래프이론", "그래프", "graph", "graphtheory"]],
    ["geom", ["기하학", "기하", "geometry"]],
    ["ds", ["자료구조", "datastructure", "datastructures", "ds"]],
  ];
  const DOJ_TAG_KEY_BY_NAME = new Map<string, string>(
    DOJ_TAG_ALIASES.flatMap(([key, names]) => names.map((n) => [n, key] as [string, string]))
  );
  const DOJ_SERVER_TAG_KEYS = new Set<string>(TAG_NAME_TO_KEY.values());
  const normDojTag = (s: string): string => s.replace(/^#/, "").replace(/[\s\-_]+/g, "").toLowerCase();

  /** 공개된 태그에서 서버가 아는 키만 읽음. 태그가 아직 접혀 있으면 "hidden" */
  function readDojTagKeys(): string[] | "hidden" {
    const section = document.querySelector<HTMLElement>(DOJ_TAG_SECTION_SELECTOR);
    const toggle = document.querySelector(DOJ_TAG_TOGGLE_SELECTOR);
    const keys = new Set<string>();
    if (section) {
      // 태그 칩 링크(?tags=ds)에 서버 키가 그대로 들어 있으니 먼저 읽음 (한글 표기가 바뀌어도 동작)
      for (const a of Array.from(section.querySelectorAll<HTMLAnchorElement>('a[href*="tags="]'))) {
        let key: string | null = null;
        try {
          key = new URL(a.getAttribute("href") ?? "", location.href).searchParams.get("tags");
        } catch {
          key = null;
        }
        if (key && DOJ_SERVER_TAG_KEYS.has(key)) keys.add(key);
      }
      // 링크로 못 읽은 태그는 표기(한글/영문)로 보충
      for (const el of Array.from(section.querySelectorAll<HTMLElement>("*"))) {
        if (el === toggle || el.children.length > 0) continue;
        const text = el.textContent?.trim() ?? "";
        if (text.length === 0 || text.length > 40) continue;
        const key = DOJ_TAG_KEY_BY_NAME.get(normDojTag(text));
        if (key) keys.add(key);
      }
    }
    if (keys.size === 0 && toggle) return "hidden";
    return Array.from(keys).sort();
  }

  async function loadDojTags(
    handle: string,
    problemId: number,
    level: number,
    info: ProblemInfo | null
  ): Promise<TagDeltasResult> {
    const pageTags = readDojTagKeys(); // 호버할 때마다 다시 읽음 (그 사이에 태그를 펼쳤을 수 있음)
    // 문제 정보로 태그를 알아도, 사용자가 태그를 펼치기 전에는 보여주지 않음 (스포일러 방지)
    if (pageTags === "hidden") return { ok: false, code: "TAGS_HIDDEN", message: "tags are collapsed" };
    const tags = info ? infoTagKeys(info) : pageTags;
    if (tags.length === 0) return { ok: false, code: "NO_TAGS", message: "no supported tags" };
    return requestTagDeltas(handle, problemId, level, tags);
  }

  interface SpaState {
    rating: number;
    deltas: number[];
  }
  let spaStateCache: { handle: string; at: number; value: Promise<SpaState | null> } | null = null;

  function getSpaState(handle: string): Promise<SpaState | null> {
    if (spaStateCache && spaStateCache.handle === handle && Date.now() - spaStateCache.at < SPA_STATE_TTL_MS) {
      return spaStateCache.value;
    }
    const value = send<DeltasResult>({ type: "GET_LEVEL_DELTAS", handle }).then((res) => {
      if (!res || !res.ok) {
        console.debug("[BOJ Rating Preview]", "level-deltas failed:", res && !res.ok ? res.code : "no response");
        return null;
      }
      return { rating: TEST_RATING_OVERRIDE ?? res.data.current.rating, deltas: res.data.deltaByLevel };
    });
    spaStateCache = { handle, at: Date.now(), value };
    return value;
  }

  // 목록에서 보여줄 "문제 페이지에서 이미 계산한 태그별 값" (경로가 바뀔 때마다 새로 읽음)
  let spaTagCache: { path: string; value: Promise<CachedTagMap> } | null = null;

  function getSpaTagCache(handle: string, path: string): Promise<CachedTagMap> {
    if (spaTagCache && spaTagCache.path === path) return spaTagCache.value;
    const value = send<CachedTagResult>({ type: "GET_CACHED_TAG_DELTAS", oj: OJ, handle }).then(
      (res) => (res && res.ok ? res.data : {})
    );
    spaTagCache = { path, value };
    return value;
  }

  function applyToDojTable(state: SpaState, cached: CachedTagMap, handle: string): void {
    const table = document.querySelector<HTMLTableElement>(DOJ_LIST_TABLE_SELECTOR);
    if (!table) return;

    for (const row of Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"))) {
      // 제목 칸 = 문제 링크가 든 칸
      const cell = row.querySelector("a.doj-problem-cell")?.closest("td") ?? null;
      if (!cell) continue;

      const idText = row.querySelector(".doj-archive-col-id")?.textContent?.trim() ?? "";
      const id = /^\d+$/.test(idText) ? Number(idText) : null;
      const level = readDojLevel(row, true);
      // 시도한 적 없는 문제만 표시 (이미 푼 문제에 "+N"이 뜨면 오해를 부름)
      const untried = row.querySelector(DOJ_UNTRIED_SELECTOR) !== null;
      const p = id !== null && level !== null && untried ? predict(level, state.deltas, state.rating) : null;
      const key = p ? `${id}:${level}:${state.rating}` : null;

      // React가 행을 재사용해 내용만 바꿀 수 있으니, 문제/난이도/레이팅이 달라졌으면 배지를 다시 만듦
      const existing = cell.querySelector<HTMLElement>(`.${BADGE_CLASS}`);
      if (existing && existing.getAttribute(SPA_KEY_ATTR) === key) continue;
      existing?.remove();
      if (!p || key === null || id === null || level === null) continue;

      const badge = makeBadge(p, "list");
      badge.setAttribute(SPA_KEY_ATTR, key);
      cell.prepend(badge);

      const entry = cached[String(id)];
      attachTagBox(badge, "right", {
        initial: entry && entry.level === level ? entry.data : null,
        load: loadListTags(handle, id),
        floating: true,
        emptyMessage:
          "이 문제의 태그 정보가 아직 없어요. 문제 페이지에서 태그를 펼치고 배지에 호버하면 여기에도 표시돼요.",
      });
    }
  }

  function applyToDojProblem(
    state: SpaState,
    handle: string,
    problemId: number,
    info: ProblemInfo | null
  ): void {
    const wrap = document.querySelector<HTMLElement>(DOJ_TITLE_DIFFICULTY_SELECTOR);
    const parent = wrap?.parentElement;
    if (!wrap || !parent) return;

    // 사용자가 "난이도 보기"를 누르기 전에는 level이 null → 아무것도 붙이지 않음 (+N이 난이도를 알려주므로)
    const level = effectiveLevel(readDojLevel(wrap, false), info);
    const p = predictProblem(level, info, state.deltas, state.rating);
    const key = p ? `${problemId}:${level}:${state.rating}` : null;

    const existing = Array.from(parent.children).find(
      (c): c is HTMLElement => c instanceof HTMLElement && c.classList.contains(BADGE_CLASS)
    );
    if (existing && existing.getAttribute(SPA_KEY_ATTR) === key) return;
    existing?.remove();
    if (!p || key === null) return;

    const badge = makeBadge(p, "inline");
    badge.setAttribute(SPA_KEY_ATTR, key);
    wrap.after(badge); // 난이도 오른쪽
    attachTagBox(badge, "left", {
      initial: null,
      load: level !== null ? () => loadDojTags(handle, problemId, level, info) : null,
      floating: true,
      emptyMessage: errorText("NOT_RATED"),
    });
  }

  let spaNoticeChecked = false;

  async function scanDoj(): Promise<void> {
    sweepFloatingBoxes();

    const path = location.pathname;
    const isList = DOJ_LIST_PATH_RE.test(path);
    const m = DOJ_PROBLEM_PATH_RE.exec(path);
    if (!isList && !(m && m[1] !== undefined)) return;

    if (!spaNoticeChecked) {
      spaNoticeChecked = true;
      void checkUpdateNotice();
    }

    const handle = await resolveHandle(getDojHandle());
    if (!handle) return; // 로그인 필요 (헤더가 아직 안 그려졌을 수도 있어서 다음 변화 때 다시 시도)

    const state = await getSpaState(handle);
    if (!state || location.pathname !== path) return;

    if (isList) {
      const cached = await getSpaTagCache(handle, path);
      if (location.pathname !== path) return; // 기다리는 사이 다른 페이지로 이동함
      applyToDojTable(state, cached, handle);
    } else if (m && m[1] !== undefined) {
      const problemId = Number(m[1]);
      const info = await getProblemInfo(problemId);
      if (location.pathname !== path) return;
      applyToDojProblem(state, handle, problemId, info);
    }
  }

  /** SPA 사이트(DOJ, JUNGOL)용: 화면이 바뀔 때마다 scan을 다시 돌림 */
  function watchSpa(scan: () => Promise<void>): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let again = false;

    const run = async (): Promise<void> => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        await scan();
      } catch (e) {
        console.debug("[BOJ Rating Preview]", "scan failed", e);
      } finally {
        running = false;
        if (again) {
          again = false;
          schedule();
        }
      }
    };
    const schedule = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => void run(), 150);
    };

    // 우리가 넣은 요소 안에서 일어난 변화는 무시 (스캔이 스캔을 부르지 않게)
    const own = `.boj-tag-delta-box, .${BADGE_CLASS}, .${UPDATE_NOTICE_CLASS}`;
    new MutationObserver((mutations) => {
      for (const mu of mutations) {
        const el = mu.target instanceof Element ? mu.target : mu.target.parentElement;
        if (el && el.closest(own)) continue;
        schedule();
        return;
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      // DOJ의 "난이도 보기"처럼 요소는 그대로 두고 글자나 aria-label만 바뀌는 경우도 감지
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-label"],
    });

    schedule();
  }

  /* ---------------- JUNGOL (jungol.co.kr) ---------------- */
  // SvelteKit SPA. 클래스에 붙는 S-xxxx 해시는 빌드마다 바뀌므로 쓰지 않고, 의미가 있는 클래스/속성만 선택자로 씀.
  // 티어 이미지는 solved.ac와 같은 "<레벨>.svg" 형태라 BOJ와 똑같이 레벨을 읽음.
  // 태그는 문제 정보 경로로만 알 수 있음 → 절약 모드에서는 캐시된 값이 없으면 안내 문구만 띄움.

  const JUNGOL_LIST_PATH_RE = /^\/problem\/?$/; // ?tag=... 같은 쿼리가 붙은 목록도 pathname은 같음
  const JUNGOL_PROBLEM_PATH_RE = /^\/problem\/(\d+)\/?$/;

  const JUNGOL_ROW_SELECTOR = "tr.problem-row";
  const JUNGOL_TITLE_CELL_SELECTOR = "td[data-col-primary]";
  const JUNGOL_ID_LINK_SELECTOR = "a.num-cell";
  const JUNGOL_SOLVED_SELECTOR = ".pl-solve.ok"; // 맞힌 문제 표시 (aria-label="정답")
  const JUNGOL_TIER_IMG_SELECTOR = ".tier-image img";
  // 문제 페이지 제목줄: 티어 + 이름 (.head는 예전 구조)
  const JUNGOL_PROBLEM_HEAD_SELECTOR = ".title-main h1 .headline, .title-main h1 .head";
  const JUNGOL_META_HANDLE_SELECTOR = 'meta[name="trinity-viewer-handle"]'; // 로그인한 사용자의 핸들
  const JUNGOL_MENU_HANDLE_SELECTOR = ".ident h2"; // 프로필 메뉴(열렸을 때)의 "@핸들"
  const JUNGOL_HANDLE_STORAGE_KEY = "jungolHandle";

  let jungolHandleCache: string | null = null;

  /**
   * <head>의 meta에서 핸들을 읽어 저장해 둠. meta가 없으면 프로필 메뉴(아바타 클릭)를 열었을 때만
   * DOM에 생기는 "@핸들"을 읽고, 둘 다 없으면 전에 저장한 값을 씀.
   */
  function captureJungolHandle(): void {
    const meta =
      document.querySelector<HTMLMetaElement>(JUNGOL_META_HANDLE_SELECTOR)?.content.trim() ?? "";
    const menu =
      document.querySelector(JUNGOL_MENU_HANDLE_SELECTOR)?.textContent?.trim().replace(/^@/, "") ?? "";
    const found = isHandle(meta) ? meta : isHandle(menu) ? menu : null;
    if (found === null || found === jungolHandleCache) return;
    jungolHandleCache = found;
    void chrome.storage.local.set({ [JUNGOL_HANDLE_STORAGE_KEY]: found }).catch(() => undefined);
  }

  async function getJungolHandle(): Promise<string | null> {
    if (jungolHandleCache) return jungolHandleCache;
    try {
      const stored = (await chrome.storage.local.get(JUNGOL_HANDLE_STORAGE_KEY))[JUNGOL_HANDLE_STORAGE_KEY];
      if (typeof stored === "string" && isHandle(stored)) return (jungolHandleCache = stored);
    } catch {
      // 저장소를 못 읽으면 핸들 없음으로 처리
    }
    return null;
  }

  function jungolIdFromRow(row: Element): number | null {
    const link = row.querySelector<HTMLAnchorElement>(JUNGOL_ID_LINK_SELECTOR);
    const m = link ? /^\/problem\/(\d+)\/?$/.exec(link.pathname) : null;
    return m && m[1] !== undefined ? Number(m[1]) : null;
  }

  const JUNGOL_SAVER_MESSAGE = "절약 모드에서는 정올의 태그 정보를 받지 않아요.";

  function applyToJungolTable(state: SpaState, cached: CachedTagMap, handle: string): void {
    for (const row of Array.from(document.querySelectorAll<HTMLTableRowElement>(JUNGOL_ROW_SELECTOR))) {
      const cell = row.querySelector<HTMLElement>(JUNGOL_TITLE_CELL_SELECTOR);
      if (!cell) continue;

      const id = jungolIdFromRow(row);
      // 이미 맞힌 문제는 표시하지 않음 (BOJ와 동일). 티어 이미지가 없으면(언레이티드) level=null
      const solved = row.querySelector(JUNGOL_SOLVED_SELECTOR) !== null;
      const level = solved ? null : levelFromImg(row.querySelector<HTMLImageElement>(JUNGOL_TIER_IMG_SELECTOR));
      const p = id !== null && level !== null ? predict(level, state.deltas, state.rating) : null;
      const key = p ? `${id}:${level}:${state.rating}` : null;

      // Svelte가 행을 재사용해 내용만 바꿀 수 있으니, 문제/난이도/레이팅이 달라졌으면 배지를 다시 만듦
      const existing = cell.querySelector<HTMLElement>(`.${BADGE_CLASS}`);
      if (existing && existing.getAttribute(SPA_KEY_ATTR) === key) continue;
      existing?.remove();
      if (!p || key === null) continue;

      const badge = makeBadge(p, "inline");
      badge.setAttribute(SPA_KEY_ATTR, key);
      // 칸 오른쪽 끝은 좁은 화면에서 즐겨찾기 버튼 자리라 제목 바로 뒤에 붙임
      const title = cell.querySelector<HTMLElement>("a.pl-row-link .title");
      if (title) title.after(badge);
      else cell.append(badge);
      css(badge, { flex: "none", zIndex: "1" }); // 줄 전체를 덮는 링크 영역보다 위 (호버가 되도록)

      const entry = id !== null ? cached[String(id)] : undefined;
      attachTagBox(badge, "left", {
        initial: entry && entry.level === level ? entry.data : null,
        load: loadListTags(handle, id),
        floating: true,
        emptyMessage: JUNGOL_SAVER_MESSAGE,
      });
    }
  }

  function applyToJungolProblem(
    state: SpaState,
    handle: string,
    problemId: number,
    info: ProblemInfo | null
  ): void {
    const head = document.querySelector<HTMLElement>(JUNGOL_PROBLEM_HEAD_SELECTOR);
    const name = head?.querySelector<HTMLElement>(".name");
    if (!head || !name) return;

    const level = effectiveLevel(
      levelFromImg(head.querySelector<HTMLImageElement>(JUNGOL_TIER_IMG_SELECTOR)),
      info
    );
    const p = predictProblem(level, info, state.deltas, state.rating);
    const key = p ? `${problemId}:${level}:${state.rating}` : null;

    const existing = head.querySelector<HTMLElement>(`.${BADGE_CLASS}`);
    if (existing && existing.getAttribute(SPA_KEY_ATTR) === key) return;
    existing?.remove();
    if (!p || key === null) return;

    const badge = makeBadge(p, "inline");
    badge.setAttribute(SPA_KEY_ATTR, key);
    name.after(badge); // 문제 이름 오른쪽

    attachTagBox(badge, "left", {
      initial: null,
      load: loadListTags(handle, problemId), // 문제 정보는 background에 캐시돼 있어 다시 받지 않음
      floating: true,
      emptyMessage: JUNGOL_SAVER_MESSAGE,
    });
  }

  async function scanJungol(): Promise<void> {
    sweepFloatingBoxes();
    captureJungolHandle(); // 어느 페이지에서든 핸들이 보이면 기억함

    const path = location.pathname;
    const isList = JUNGOL_LIST_PATH_RE.test(path);
    const m = JUNGOL_PROBLEM_PATH_RE.exec(path);
    if (!isList && !(m && m[1] !== undefined)) return;

    if (!spaNoticeChecked) {
      spaNoticeChecked = true;
      void checkUpdateNotice();
    }

    const handle = await resolveHandle(await getJungolHandle());
    if (!handle) {
      console.debug("[BOJ Rating Preview]", "jungol handle not found (로그인 필요, 로그인했다면 프로필 메뉴를 한 번 열어 주세요)");
      return;
    }

    const state = await getSpaState(handle);
    if (!state || location.pathname !== path) return;

    if (isList) {
      const cached = await getSpaTagCache(handle, path);
      if (location.pathname !== path) return;
      applyToJungolTable(state, cached, handle);
    } else if (m && m[1] !== undefined) {
      const problemId = Number(m[1]);
      const info = await getProblemInfo(problemId);
      if (location.pathname !== path) return;
      applyToJungolProblem(state, handle, problemId, info);
    }
  }

  async function main(): Promise<void> {
    const table = findProblemTable();
    const titleEl = document.querySelector<HTMLElement>(PROBLEM_TITLE_SELECTOR);
    const isWorkbook = WORKBOOK_PATH_RE.test(location.pathname);
    const lucky =
      LUCKY_PATH_RE.test(location.pathname) && new URLSearchParams(location.search).has(LUCKY_PARAM);
    console.debug("[BOJ Rating Preview]", "page", {
      path: location.pathname,
      table: table !== null,
      title: titleEl !== null,
      workbook: isWorkbook,
      lucky,
    });
    const isStepList = STEP_LIST_PATH_RE.test(location.pathname);
    const stepDetail = STEP_DETAIL_PATH_RE.exec(location.pathname);
    if (!table && !titleEl && !isStepList) return;

    // 로그인 여부/서버 응답과 상관없이 확인 (서버가 바뀌어 아래 요청이 실패해도 안내가 떠야 함)
    void checkUpdateNotice();

    const handle = await resolveHandle(getHandle());
    if (!handle) {
      console.debug("[BOJ Rating Preview]", "handle not found (로그인 필요)");
      return;
    }

    // 단계 목록: 서버 요청 없이 캐시된 값만 표시
    if (isStepList) {
      if (!settings.totals) return;
      await applyToStepList(handle);
      return;
    }

    // 문제집이면 제목 옆에 총 상승 레이팅도 표시 (표 처리와 별개로 병렬 요청)
    if (!settings.totals) {
      // 총 상승 레이팅을 껐으면 요청도 하지 않음
    } else if (table && isWorkbook) void applyWorkbookTotal(table, handle);
    // 단계 안이면 총 상승 레이팅을 표시하고 캐시에 저장 (표 처리와 별개로 병렬 요청)
    else if (table && stepDetail && stepDetail[1] !== undefined) void applyStepTotal(table, handle, stepDetail[1]);

    const problemId = titleEl ? problemIdFromPage() : null;
    const [res, cachedRes, info] = await Promise.all([
      send<DeltasResult>({ type: "GET_LEVEL_DELTAS", handle }),
      table
        ? send<CachedTagResult>({ type: "GET_CACHED_TAG_DELTAS", handle })
        : Promise.resolve(undefined),
      problemId !== null ? getProblemInfo(problemId) : Promise.resolve(null),
    ]);
    if (!res || !res.ok) {
      console.debug("[BOJ Rating Preview]", "level-deltas failed:", res && !res.ok ? res.code : "no response");
      return;
    }
    const deltas = res.data.deltaByLevel;
    const rating = TEST_RATING_OVERRIDE ?? res.data.current.rating;
    const cached: CachedTagMap = cachedRes && cachedRes.ok ? cachedRes.data : {};

    if (table) applyToTable(table, deltas, rating, cached, lucky, handle);
    if (titleEl) applyToProblemPage(titleEl, deltas, rating, handle, problemId, info);
  }

  void loadSettings().then(() => {
    if (IS_DOJ) watchSpa(scanDoj);
    else if (IS_JUNGOL) watchSpa(scanJungol);
    else void main();
  });
})();
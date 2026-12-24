import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

let paths, respond;
globalThis.chrome = { storage: { local: { get: async () => ({}) } } };
globalThis.fetch = async (url) => {
  paths.push(new URL(url).pathname);
  return respond();
};
const { fetchProblemInfo } = await import("../dist/api.js");
const info = { problemId: 1, judgeIds: [], title: null, level: 0, rated: false, givesNoRating: false, noRatingReasons: ["new"], solvedUserCount: 0, tags: [] };

beforeEach(() => {
  paths = [];
  respond = () => Response.json({ version: 1, data: info });
});

test("사이트별 앞글자", async () => {
  for (const oj of ["boj", "doj", "jungol"]) assert.equal((await fetchProblemInfo(oj, 1000)).ok, true);
  assert.deepEqual(paths, ["/v3/problems/1000", "/v3/problems/D1000", "/v3/problems/J1000"]);
});

test("없는 문제는 PROBLEM_NOT_FOUND", async () => {
  respond = () => Response.json({ error: { code: "PROBLEM_NOT_FOUND" } }, { status: 404 });
  assert.equal((await fetchProblemInfo("boj", 1)).code, "PROBLEM_NOT_FOUND");
});

test("잘못된 번호는 보내지 않고, 이상한 응답은 거른다", async () => {
  assert.equal((await fetchProblemInfo("boj", 0)).code, "INVALID_REQUEST");
  assert.equal(paths.length, 0);
  respond = () => Response.json({ data: { level: 1 } });
  assert.equal((await fetchProblemInfo("boj", 1)).code, "BAD_RESPONSE");
});

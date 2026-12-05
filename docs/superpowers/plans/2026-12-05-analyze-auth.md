# /api/analyze 서버 측 인증 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 로그인한 사용자 요청만 `/api/analyze`의 Gemini 호출까지 도달하게 한다.

**Architecture:**

- 클라이언트는 `supabase.auth.getSession()`으로 토큰을 조회하고 `Authorization: Bearer` 헤더로 보낸다.
- 서버는 메서드 검사 직후, 본문 검증 전에 `supabase.auth.getUser(token)`으로 검증한다.
- 실패 원인은 공유 오류 분류(`AnalysisErrorKind`)에 새로 추가하는 `auth`로 화면 문구까지 이어진다.

**Tech Stack:** React Router v7 SPA, Vercel Node 함수(plain JS), @supabase/supabase-js 2.95, Playwright(Node 단위 테스트 겸용)

**Spec:** `docs/superpowers/specs/2026-12-05-analyze-auth-design.md`

## Global Constraints

- 토큰은 `Authorization: Bearer <access_token>` 헤더로만 보낸다. 본문, URL, 로그에는 넣지 않는다.
- 401 응답 본문은 `{ error: "로그인이 필요합니다.", code: "UNAUTHORIZED" }`로 한다.
- `auth` 화면 문구는 "로그인이 만료되었습니다. 다시 로그인해주세요."로 한다.
- 서버 인증 실패 로그는 `console.error({ status, code })`로 남긴다. code는 `AUTH_MISSING_TOKEN` | `AUTH_INVALID_TOKEN` | `AUTH_UNAVAILABLE`만 쓴다. 에러 객체, 메시지, 헤더는 넣지 않는다.
- 서버 Supabase 설정은 `process.env.VITE_SUPABASE_URL`과 `process.env.VITE_SUPABASE_ANON_KEY`를 쓴다. 새 환경변수는 추가하지 않는다.
- 프로젝트 컨벤션:
  - return은 객체로 감싼다.
  - 공용 함수 매개변수는 객체로 받는다.
  - 공용 함수에는 JSDoc `@param`/`@return`을 단다.
  - interface 이름은 `I`로 시작한다.
- 사용자 규칙:
  - 테스트, tsc, lint, build는 **사용자 확인 후에만** 실행한다.
  - 커밋은 **사용자 요청 시에만** 한다.
  - 각 Task의 "실행"과 "커밋" 단계에서 멈추고 묻는다.

## 설계 문서와 달라진 점 (승인 필요)

- 설계에는 "서버 Supabase 클라이언트를 모듈 최상단에서 한 번만 생성"이라고 되어 있다.
- 이 계획은 **요청마다 `verifyAccessToken` 안에서 생성**한다.
  - 이유: supabase-js는 `createClient` 시점의 전역 `fetch`를 붙잡고, env도 import 시점에 고정된다. 그러면 테스트의 env 주입과 fetch stub이 동작하지 않는다.
  - 생성 비용은 무시할 수준이다.
- 승인되면 설계 문서의 해당 줄도 함께 고친다.

## Review Focus

1. 정상 로그인 사용자가 성공 경로를 탈 때 헤더가 빠지지 않는 것. Task 2의 기존 성공 테스트 전부가 기본 헤더로 통과해야 한다.
2. Auth 장애(네트워크 끊김, 502/503)를 401로 오인하지 않는 것. 500 `INTERNAL_ERROR`가 나와야 한다. Task 2 테스트로 고정한다.
3. 인증 실패 로그에 토큰 문자열이나 Supabase 원문 메시지가 섞이지 않는 것. Task 2에서 console.error 호출 인자를 검사한다.
4. 인증 실패 시 Gemini fetch가 한 번도 나가지 않는 것. Task 2에서 Gemini 호출 횟수 0을 검사한다.
5. 서버 env가 누락됐을 때 401이 아니라 500 `AUTH_UNAVAILABLE`이 나오는 것. Task 2 테스트로 고정한다.

---

### Task 1: 공유 오류 코드와 `auth` 분류

**Files:**

- Modify: `shared/constants/analysisStream.ts:17-24` (`ANALYSIS_HTTP_ERROR_CODES`)
- Modify: `app/types/index.ts:43-48` (`AnalysisErrorKind`, 주석 목록에 `auth` 설명 추가)
- Modify: `app/utils/analysisError.ts` (`getKindFromHttpStatus`, `getKindFromHttpErrorCode`, 신규 `getKindFromSessionError`)
- Modify: `app/features/dashboard/utils/analysisErrorMessage.ts` (`ERROR_MESSAGES.auth`)
- Test: `e2e/analysis-error-kind.spec.ts`

**Interfaces:**

- Produces:
  - `ANALYSIS_HTTP_ERROR_CODES`에 `"UNAUTHORIZED"`를 추가한다.
  - `AnalysisErrorKind`에 `"auth"`를 추가한다.
  - `getKindFromHttpStatus({ status: 401 })`는 `{ kind: "auth" }`를 반환한다. 나머지 매핑은 그대로 둔다.
  - `getKindFromHttpErrorCode({ code: "UNAUTHORIZED" })`는 `{ kind: "auth" }`를 반환한다.
  - `getKindFromSessionError({ error }: { error: unknown }): { kind: AnalysisErrorKind }`
    - `isAuthRetryableFetchError(error)`(`@supabase/supabase-js`)이면 `"network"`, 그 외는 `"auth"`를 반환한다.

- [ ] **Step 1: 실패하는 테스트 작성** (`e2e/analysis-error-kind.spec.ts`)

```ts
// 기존 "HTTP 상태 분류" 테스트: server 목록에서 401을 빼고 아래를 추가한다
expect(getKindFromHttpStatus({ status: 401 }).kind).toBe("auth");

// 기존 "서버 오류 code 분류"에 추가한다
expect(getKindFromHttpErrorCode({ code: "UNAUTHORIZED" }).kind).toBe("auth");

test("세션 조회 오류 분류: 재시도성 fetch 오류만 network, 나머지는 auth", () => {
  expect(
    getKindFromSessionError({
      error: new AuthRetryableFetchError("fetch failed", 0),
    }).kind
  ).toBe("network");
  expect(
    getKindFromSessionError({
      error: new AuthApiError(
        "Invalid Refresh Token",
        400,
        "refresh_token_not_found"
      ),
    }).kind
  ).toBe("auth");
  expect(getKindFromSessionError({ error: new Error("x") }).kind).toBe("auth");
});
```

- [ ] **Step 2: 실행해서 실패 확인 (사용자 확인 후)**

Run: `npx playwright test e2e/analysis-error-kind.spec.ts`
Expected: FAIL. `getKindFromSessionError`가 없고, 401은 아직 `server`로 분류된다.

- [ ] **Step 3: 구현**
  - 위 Interfaces대로 구현한다.
  - `ERROR_MESSAGES`는 `Record<AnalysisErrorKind, string>`이라 `auth`를 빠뜨리면 타입 오류가 난다.
  - `getKindFromHttpStatus`의 JSDoc `@return` 문구에 401→auth를 반영한다.

- [ ] **Step 4: 실행해서 통과 확인 (사용자 확인 후)**

Run: `npx playwright test e2e/analysis-error-kind.spec.ts`
Expected: PASS

- [ ] **Step 5: 커밋 (사용자 요청 시)**

`feat: 분석 오류에 auth 분류와 UNAUTHORIZED 코드 추가`

---

### Task 2: 서버 인증 검사

**Files:**

- Modify: `api/analyze.js` (신규 `verifyAccessToken`, 핸들러의 405 검사 직후에 호출)
- Test: `e2e/analyze-api.spec.ts`

**Interfaces:**

- Consumes: Task 1의 `"UNAUTHORIZED"` 코드
- Produces (같은 파일 내부 함수):
  - `async function verifyAccessToken({ authorizationHeader })`
    - 성공하면 `{ failure: null }`을 반환한다.
    - 실패하면 `{ failure: { httpStatus: 401 | 500, logCode, authStatus: number | null } }`를 반환한다.
  - 판정 규칙:
    - 헤더가 없거나 `/^Bearer\s+(\S+)$/i`에 맞지 않으면 401 `AUTH_MISSING_TOKEN`, `authStatus: null`이다.
    - env 누락이면 500 `AUTH_UNAVAILABLE`, `authStatus: null`이다.
    - `getUser` 오류의 status가 400~499이거나 오류 없이 user가 없으면 401 `AUTH_INVALID_TOKEN`이다.
    - `getUser` 오류의 status가 0·없음·500 이상이면 500 `AUTH_UNAVAILABLE`이다. `getUser`가 throw해도 같다.
  - 클라이언트 옵션: `createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })`
  - 핸들러 로그는 `console.error({ status: failure.authStatus ?? failure.httpStatus, code: failure.logCode })`로 남긴다. 컨벤션 예외라서 이유를 주석으로 단다.
  - 401은 `sendHttpError`로 `UNAUTHORIZED` / "로그인이 필요합니다."를 보낸다. 500은 기존 `INTERNAL_ERROR`를 보낸다.
  - 핸들러는 `request.headers?.authorization`을 읽는다.

- [ ] **Step 1: 테스트 하네스 수정과 실패하는 테스트 작성** (`e2e/analyze-api.spec.ts`)
  - `IFakeRequest`에 `headers?: Record<string, string>`를 추가한다.
  - `callHandler`에 `headers` 매개변수를 추가한다. 기본값은 `{ authorization: "Bearer e2e-valid-token" }`이다.
  - `beforeEach`에서 `process.env.VITE_SUPABASE_URL = E2E_SUPABASE_URL`(`./support/env`)과 `VITE_SUPABASE_ANON_KEY`를 설정하고, `afterEach`에서 원복한다.
  - `console.error`는 no-op 대신 호출 인자를 배열에 모으도록 바꾼다.
  - `stubFetch`에 `respondAuth` 옵션을 추가한다.
    - URL이 `/auth/v1/user`를 포함하면 `respondAuth()`로 응답한다. 기본값은 200 `{ id: "e2e-user", aud: "authenticated" }`이다.
    - 그 외 URL은 기존처럼 `:streamGenerateContent`를 기대한다.
    - Gemini 호출 횟수를 `getGeminiCallCount()`로 노출한다.

```ts
test("서버: Authorization 없음 → 401 UNAUTHORIZED, Gemini 미호출, 고정 로그", async () => {
  // headers: {} 로 호출
  // expect statusCode 401, jsonBody { error: "로그인이 필요합니다.", code: "UNAUTHORIZED" }
  // expect getGeminiCallCount() 0
  // expect 로그 인자 toContainEqual({ status: 401, code: "AUTH_MISSING_TOKEN" })
});

test("서버: 무효 토큰(Auth 403) → 401, 로그에 토큰·원문 없음", async () => {
  // respondAuth: 403 { code: 403, error_code: "bad_jwt", msg: "auth-secret-detail" }
  // expect 401 UNAUTHORIZED, Gemini 0회
  // expect 로그 toContainEqual({ status: 403, code: "AUTH_INVALID_TOKEN" })
  // expect JSON.stringify(로그) not.toContain("e2e-valid-token") / "auth-secret-detail"
});

for (const [name, respondAuth] of [
  ["Auth 503", () => new Response("{}", { status: 503 })],
  ["Auth 네트워크 끊김", () => { throw new TypeError("fetch failed"); }],
]) {
  test(`서버: ${name} → 500 INTERNAL_ERROR, 로그 AUTH_UNAVAILABLE, Gemini 미호출`, ...);
}

test("서버: Supabase env 누락 → 500 INTERNAL_ERROR, 로그 AUTH_UNAVAILABLE", ...);
// delete process.env.VITE_SUPABASE_URL 후 호출
```

- [ ] **Step 2: 실행해서 실패 확인 (사용자 확인 후)**

Run: `npx playwright test e2e/analyze-api.spec.ts`
Expected: 새 테스트는 FAIL(현재는 인증 없이 200 또는 400)이고, 기존 테스트는 PASS다.

- [ ] **Step 3: `verifyAccessToken`과 핸들러 호출 구현** (위 Interfaces대로)

- [ ] **Step 4: 실행해서 통과 확인 (사용자 확인 후)**

Run: `npx playwright test e2e/analyze-api.spec.ts`
Expected: 전부 PASS. 기존 성공·오류·abort 테스트는 기본 헤더로 통과해야 한다.

- [ ] **Step 5: 커밋 (사용자 요청 시)**

`feat: /api/analyze에 Supabase 토큰 검증 추가`

---

### Task 3: 클라이언트 토큰 전달

**Files:**

- Modify: `app/services/gemini.ts:172-200` (`streamAnalysisRemote` 맨 앞과 fetch 헤더)

**Interfaces:**

- Consumes: Task 1의 `getKindFromSessionError`, `AnalysisError`의 kind `"auth"`
- 동작:
  1. fetch 전에 `supabase.auth.getSession()`(`~/services/supabase`)을 호출한다. try/catch로 감싼다.
     - throw가 나면 `isAbortError({ error, signal }).isAbort`일 때 그대로 던진다. 아니면 `console.error(error)` 후 `AnalysisError({ kind: "server", message: "세션 조회 실패", cause })`를 던진다.
  2. await 직후 try 밖에서 `signal.throwIfAborted()`를 호출한다.
  3. `error`가 있으면 `console.error(error)` 후 `AnalysisError({ kind: getKindFromSessionError({ error }).kind, message: "세션 조회 실패", cause: error })`를 던진다.
  4. `session`이 없으면 `AnalysisError({ kind: "auth", message: "로그인 세션 없음" })`를 던진다. `console.error`도 남긴다.
  5. fetch headers에 `Authorization: \`Bearer ${session.access_token}\``를 추가한다.

- [ ] **Step 1: 구현** (위 동작대로)

- [ ] **Step 2: 타입 확인 (사용자 확인 후)**

Run: `npx tsc --noEmit`
Expected: 오류 없음

- [ ] **Step 3: 회귀 확인 (사용자 확인 후)**

Run: `npx playwright test`
Expected: 전부 PASS. 브라우저 테스트는 localhost라 로컬 경로를 타므로 이 변경의 영향을 받지 않아야 한다.

- [ ] **Step 4: 커밋 (사용자 요청 시)**

`feat: 배포 분석 요청에 Supabase access token 전달`

**자동 테스트 한계:** `streamAnalysisRemote`는 localhost에서 실행되지 않는다. 그래서 분기 1~5는 아래 Preview 확인으로만 검증된다.

---

## Preview 배포 확인 (사용자 진행, 키·토큰 값 출력 금지)

1. 로그인 상태에서 분석이 성공하는지 본다. 네트워크 탭의 요청 헤더에 `Authorization`이 있는지 확인한다. 값은 보지 않는다.
2. 다음 명령이 401 `UNAUTHORIZED`를 반환하는지 본다. 비로그인 요청이다.

   ```bash
   curl -s -X POST <preview-url>/api/analyze -H "Content-Type: application/json" -d '{}'
   ```

3. 분석 직후 바로 취소했을 때 토스트가 뜨지 않는지 본다.
4. Vercel 함수 로그에 인증 실패가 `{ status, code }` 형태로만 찍히는지 본다.

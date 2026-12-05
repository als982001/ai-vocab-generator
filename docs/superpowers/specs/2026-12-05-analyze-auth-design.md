# /api/analyze 서버 측 인증 설계

- 작성일: 2026-12-05
- 상태: 확정

## 목적

배포 분석 API(`/api/analyze`)에 서버 측 로그인 검사가 없다. 그래서 누구나 이 API를 호출해 서버의 `GEMINI_API_KEY` 사용량을 소모시킬 수 있다.
지금은 화면 라우트 가드(`ProtectedLayout`)만 있어서 UI 진입만 막고, API 직접 호출은 막지 못한다.
이번 작업의 목표는 로그인한 사용자 요청만 Gemini 호출까지 도달하게 하는 것이다.

## 범위

- 포함: 클라이언트 토큰 전달, 서버 토큰 검증, 인증 실패 분류와 화면 문구, 관련 E2E 수정
- 제외(후속 작업):
  - CORS를 운영 도메인으로 축소
  - 서버 본문 크기 검사
  - 로컬 `VITE_GEMINI_API_KEY` 제거와 로컬 서버 경로 통일
- 실패로 보는 경우: 정상 로그인 사용자가 401을 받는 경우, 토큰이나 사용자 정보가 로그에 남는 경우, 취소했는데 오류 토스트가 뜨는 경우

## 접근 방식

| 방식                                      | 장점                                                     | 단점                                                       |
| ----------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------- |
| **`supabase.auth.getUser(token)` (선택)** | 로그아웃·차단된 세션까지 정확히 거부. 새 환경변수 불필요 | 요청당 Supabase Auth 왕복 1회                              |
| `supabase.auth.getClaims(token)`          | 비대칭 서명 키면 로컬 검증이라 빠름                      | 프로젝트 서명 키 종류에 따라 결국 네트워크 호출. 확인 필요 |
| `jose`로 JWT secret 직접 검증             | 네트워크 없음                                            | 비밀값 환경변수 추가 필요, 세션 폐기 반영 안 됨            |

`getUser`를 선택한 이유: Gemini 분석이 수 초 걸려서 왕복 1회의 지연은 체감되지 않는다. 그리고 비밀값을 추가하지 않는 것이 가장 단순하다.

## 클라이언트 설계 (`app/services/gemini.ts` `streamAnalysisRemote`)

1. fetch 직전에 `supabase.auth.getSession()`으로 토큰을 조회한다.
   - AuthContext는 `user`만 들고 있어 토큰을 쓸 수 없다.
   - `getSession()`은 만료된 토큰을 갱신해서 돌려준다.
2. 조회 직후 `signal.throwIfAborted()`를 호출한다.
   - `getSession`은 signal을 받지 않으므로, 기다리는 동안 들어온 취소는 끝난 직후에 확인한다.
   - abort 오류는 다른 오류로 바꾸지 않고 그대로 던진다. 결과적으로 토스트가 뜨지 않고 fetch도 보내지 않는다.
3. 조회 결과에 따라 분류한다.

| 상황                                            | kind      | 로그 메시지      |
| ----------------------------------------------- | --------- | ---------------- |
| `getSession` 오류 + `isAuthRetryableFetchError` | `network` | 세션 조회 실패   |
| 그 외 `getSession` 오류                         | `auth`    | 세션 조회 실패   |
| 오류 없음 + 세션 없음                           | `auth`    | 로그인 세션 없음 |
| `getSession`이 throw (abort 아님)               | `server`  | 세션 조회 실패   |

4. 토큰은 `Authorization: Bearer <access_token>` 헤더로만 보낸다. 본문, URL, 로그에는 넣지 않는다.

## 서버 설계 (`api/analyze.js`)

처리 순서: CORS 헤더 → 메서드 검사(405) → **인증 검사** → 본문 검증 → Gemini 호출

- Supabase 클라이언트는 요청마다 인증 검사 함수 안에서 생성한다.
  - 계획 단계에서 변경(승인됨): 모듈 최상단에서 만들면 import 시점의 env와 전역 fetch가 고정돼 테스트의 env 주입·fetch stub이 먹지 않는다. 생성 비용은 무시할 수준이다.
  - URL과 anon 키는 기존 Vercel 환경변수 `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`를 `process.env`로 읽는다. anon 키는 공개값이다.
  - `persistSession: false`, `autoRefreshToken: false`로 둔다.
- 판정 규칙:

| 상황                                      | 응답                 | 로그                                          |
| ----------------------------------------- | -------------------- | --------------------------------------------- |
| 헤더 없음, 또는 Bearer 형식이 아님        | 401 `UNAUTHORIZED`   | `{ status: 401, code: "AUTH_MISSING_TOKEN" }` |
| `getUser` 오류 status 4xx, 또는 user 없음 | 401 `UNAUTHORIZED`   | `{ status, code: "AUTH_INVALID_TOKEN" }`      |
| 재시도성 오류, status 0·없음, 5xx, throw  | 500 `INTERNAL_ERROR` | `{ status, code: "AUTH_UNAVAILABLE" }`        |

- 인증 실패 로그에는 상태 숫자와 고정 코드만 남긴다. Supabase 에러 객체나 메시지, 헤더는 남기지 않는다.
  - 이는 `console.error(error)` 컨벤션의 의도적인 예외다. 이유는 코드 주석에 적는다.
- 401 응답 문구: "로그인이 필요합니다."

## 공유 코드와 화면

- `shared/constants/analysisStream.ts`: `ANALYSIS_HTTP_ERROR_CODES`에 `UNAUTHORIZED` 추가
- `app/types/index.ts`: `AnalysisErrorKind`에 `auth` 추가
- `app/utils/analysisError.ts`: 코드 `UNAUTHORIZED`와 상태 401을 `auth`로 매핑
- `app/features/dashboard/utils/analysisErrorMessage.ts`: `auth` 문구 "로그인이 만료되었습니다. 다시 로그인해주세요."

## 테스트와 확인

- `e2e/analyze-api.spec.ts`:
  - 기존 케이스에 Bearer 헤더 추가
  - 전역 fetch stub에서 `${E2E_SUPABASE_URL}/auth/v1/user`를 URL로 분기
  - 401(헤더 없음, 무효 토큰)과 500(Auth 장애) 케이스 추가
- 화면 흐름 E2E는 로컬 경로를 타므로 영향이 없을 것으로 예상한다. 구현 후 확인이 필요하다.
- 실제 확인은 Preview 배포에서 로그인/비로그인 두 경우로 한다. 로컬은 서버 경로를 타지 않는다.

## 구현자 판단에 맡김

- 토큰 조회 헬퍼를 별도 함수로 뺄지 여부
- 서버 인증 로직을 핸들러 내부에 둘지, 같은 파일의 함수로 분리할지

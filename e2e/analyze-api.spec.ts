// 브라우저 없이 서버 핸들러(api/analyze.js)를 직접 호출하는 테스트. 화면 fixture가 필요 없어 기본 test를 쓴다
// - 가짜 req/res로 호출하고, 상류 Gemini는 전역 fetch를 SSE 응답 stub으로 바꿔 흉내 낸다
// - api/analyze.js는 plain JS라 타입 선언이 없어 동적 import 후 시그니처를 직접 지정한다
import { expect, test } from "@playwright/test";
import { EventEmitter } from "node:events";

import { E2E_SUPABASE_URL } from "./support/env";

interface IFakeRequest {
  method: string;
  body?: unknown;
  headers?: Record<string, string>;
}

interface IHttpErrorBody {
  error: string;
  code: string;
}

type AnalyzeHandler = (
  request: IFakeRequest,
  response: FakeResponse
) => Promise<void>;

// api/analyze.js가 쓰는 Node ServerResponse 기능만 흉내 낸 응답
class FakeResponse extends EventEmitter {
  statusCode = 200;
  headers: Record<string, string> = {};
  chunks: string[] = [];
  jsonBody: unknown = undefined;
  writableEnded = false;
  writableFinished = false;
  isFlushed = false;

  setHeader(name: string, value: unknown) {
    this.headers[name.toLowerCase()] = String(value);
  }

  status(code: number) {
    this.statusCode = code;

    return this;
  }

  json(body: unknown) {
    this.jsonBody = body;
    this.end();

    return this;
  }

  writeHead(code: number, headers: Record<string, string>) {
    this.statusCode = code;

    Object.entries(headers).forEach(([name, value]) => {
      this.setHeader(name, value);
    });

    return this;
  }

  flushHeaders() {
    this.isFlushed = true;
  }

  write(chunk: string) {
    expect(this.writableEnded, "end 이후 write").toBe(false);

    this.chunks.push(chunk);

    return true;
  }

  end() {
    this.writableEnded = true;
    this.writableFinished = true;

    // Node처럼 정상 종료 뒤에도 close가 온다 (writableFinished라 abort하면 안 됨)
    setImmediate(() => {
      this.emit("close");
    });

    return this;
  }

  // 응답이 끝나기 전에 클라이언트가 연결을 끊은 상황
  disconnectClient() {
    this.emit("close");
  }

  getLines() {
    const lines = this.chunks
      .join("")
      .split("\n")
      .filter((line) => {
        return line.length > 0;
      })
      .map((line) => {
        return JSON.parse(line) as unknown;
      });

    return { lines };
  }

  getText() {
    return { text: `${this.chunks.join("")}${JSON.stringify(this.jsonBody)}` };
  }
}

const HANDLER_URL = new URL("../api/analyze.js", import.meta.url).href;

// 상류 오류 메시지 원문. 어떤 응답 본문에도 실리면 안 된다
const UPSTREAM_SECRET = "upstream-secret-detail";

const VALID_BODY = {
  imageBase64: "aGVsbG8=",
  mimeType: "image/png",
  language: "en",
};

const encoder = new TextEncoder();

/**
 * Gemini SSE 청크 한 개를 만든다.
 * @param text 모델 텍스트
 * @param finishReason 마지막 청크면 finishReason
 * @return event "data: ...\n\n" 형식 SSE 이벤트
 */
function buildSseEvent({
  text,
  finishReason,
}: {
  text: string;
  finishReason?: string;
}): { event: string } {
  const candidate = {
    content: { role: "model", parts: [{ text }] },
    index: 0,
    ...(finishReason ? { finishReason } : {}),
  };

  return { event: `data: ${JSON.stringify({ candidates: [candidate] })}\n\n` };
}

/**
 * SSE 이벤트들을 한 번에 돌려주는 200 응답을 만든다.
 * @param events SSE 이벤트 문자열
 * @return response text/event-stream 응답
 */
function buildSseResponse({ events }: { events: string[] }): {
  response: Response;
} {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      events.forEach((event) => {
        controller.enqueue(encoder.encode(event));
      });

      controller.close();
    },
  });

  return {
    response: new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
  };
}

/**
 * 상류 HTTP 오류 응답을 만든다 (Gemini 오류 본문 형태).
 * @param status 상류 상태 코드
 * @param message 상류 오류 메시지
 * @return response JSON 오류 응답
 */
function buildUpstreamErrorResponse({
  status,
  message,
}: {
  status: number;
  message: string;
}): { response: Response } {
  return {
    response: new Response(
      JSON.stringify({ error: { code: status, message, status: "ERROR" } }),
      { status, headers: { "content-type": "application/json" } }
    ),
  };
}

interface IStubbedFetch {
  getLastSignal: () => { signal: AbortSignal | null };
  getGeminiCallCount: () => { count: number };
}

// 테스트 요청에 기본으로 붙는 토큰. 어떤 로그에도 실리면 안 된다
const VALID_TOKEN = "e2e-valid-token";

const AUTH_USER_PATH = "/auth/v1/user";

/**
 * Supabase Auth getUser 성공 응답 (로그인한 사용자)
 * @return response 사용자 JSON 응답
 */
function buildAuthUserResponse(): { response: Response } {
  return {
    response: new Response(
      JSON.stringify({ id: "e2e-user", aud: "authenticated" }),
      { status: 200, headers: { "content-type": "application/json" } }
    ),
  };
}

/**
 * 전역 fetch를 Supabase Auth(getUser)와 Gemini 요청만 받는 stub으로 바꾼다 (afterEach에서 원복).
 * @param respond Gemini 요청 signal을 받아 응답을 만드는 함수
 * @param respondAuth getUser 요청 응답을 만드는 함수 (기본: 로그인한 사용자)
 * @return getLastSignal 마지막 Gemini 요청에 쓰인 AbortSignal, getGeminiCallCount Gemini 호출 횟수
 */
function stubFetch({
  respond,
  respondAuth = () => {
    return buildAuthUserResponse().response;
  },
}: {
  respond: ({ signal }: { signal: AbortSignal | null }) => Response;
  respondAuth?: () => Response;
}): IStubbedFetch {
  let lastSignal: AbortSignal | null = null;
  let geminiCallCount = 0;

  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);

    if (url.startsWith(`${E2E_SUPABASE_URL}${AUTH_USER_PATH}`)) {
      return respondAuth();
    }

    expect(url).toContain(":streamGenerateContent");

    geminiCallCount += 1;
    lastSignal = init?.signal ?? null;

    return respond({ signal: lastSignal });
  };

  return {
    getLastSignal: () => {
      return { signal: lastSignal };
    },
    getGeminiCallCount: () => {
      return { count: geminiCallCount };
    },
  };
}

/**
 * 핸들러를 호출하고 끝날 때까지 기다린다.
 * @param body 요청 본문
 * @param method HTTP 메서드
 * @param headers 요청 헤더 (기본: 유효한 Bearer 토큰)
 * @param whileRunning 핸들러가 도는 동안 응답 객체로 할 일 (연결 끊기 등)
 * @return response 핸들러가 채운 가짜 응답
 */
async function callHandler({
  body = VALID_BODY,
  method = "POST",
  headers = { authorization: `Bearer ${VALID_TOKEN}` },
  whileRunning,
}: {
  body?: unknown;
  method?: string;
  headers?: Record<string, string>;
  whileRunning?: ({ response }: { response: FakeResponse }) => Promise<void>;
} = {}): Promise<{ response: FakeResponse }> {
  const { default: handler } = (await import(HANDLER_URL)) as {
    default: AnalyzeHandler;
  };

  const response = new FakeResponse();
  const handlerPromise = handler({ method, body, headers }, response);

  if (whileRunning) await whileRunning({ response });

  await handlerPromise;

  return { response };
}

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;

// 테스트마다 바꿨다가 원래 값으로 되돌리는 서버 env
const STUBBED_ENV = {
  GEMINI_API_KEY: "e2e-dummy-gemini-key",
  VITE_SUPABASE_URL: E2E_SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: "e2e-dummy-anon-key",
};

const originalEnv = Object.fromEntries(
  Object.keys(STUBBED_ENV).map((name) => {
    return [name, process.env[name]];
  })
);

// 핸들러가 console.error로 남긴 인자 (테스트 출력을 덮지 않게 화면에는 찍지 않는다)
let loggedErrors: unknown[][] = [];

test.beforeEach(() => {
  Object.assign(process.env, STUBBED_ENV);

  loggedErrors = [];
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args);
  };

  // 기본: 인증은 통과, Gemini는 호출되면 안 됨 (Gemini를 쓰는 테스트는 stubFetch로 덮어쓴다)
  stubFetch({
    respond: () => {
      throw new Error("이 테스트에서는 Gemini를 호출하면 안 된다");
    },
  });
});

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;

  Object.entries(originalEnv).forEach(([name, value]) => {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  });
});

test("서버: 성공 → text 줄들 + done STOP, NDJSON 헤더", async () => {
  const { getLastSignal } = stubFetch({
    respond: () => {
      return buildSseResponse({
        events: [
          buildSseEvent({ text: '[{"word":' }).event,
          buildSseEvent({ text: '"apple"}]' }).event,
          buildSseEvent({ text: "", finishReason: "STOP" }).event,
        ],
      }).response;
    },
  });

  const { response } = await callHandler();

  expect(response.statusCode).toBe(200);
  expect(response.headers["content-type"]).toBe(
    "application/x-ndjson; charset=utf-8"
  );
  expect(response.headers["cache-control"]).toBe("no-cache, no-transform");
  expect(response.headers["x-accel-buffering"]).toBe("no");
  expect(response.isFlushed).toBe(true);
  expect(response.getLines().lines).toEqual([
    { type: "text", text: '[{"word":' },
    { type: "text", text: '"apple"}]' },
    { type: "done", finishReason: "STOP" },
  ]);
  expect(response.writableEnded).toBe(true);
  expect(getLastSignal().signal?.aborted).toBe(false);
});

const UPSTREAM_ERROR_CASES = [
  {
    name: "상류 400 + 파일 처리 불가",
    upstreamStatus: 400,
    message: `Unable to process input image. Please retry or report in https://developers.generativeai.google/guide/troubleshooting ${UPSTREAM_SECRET}`,
    status: 400,
    code: "UPSTREAM_BAD_REQUEST",
  },
  {
    name: "상류 400 일반 (요청·스키마 문제)",
    upstreamStatus: 400,
    message: `Request contains an invalid argument. ${UPSTREAM_SECRET}`,
    status: 502,
    code: "UPSTREAM_ERROR",
  },
  {
    name: "상류 400 + API 키 오류",
    upstreamStatus: 400,
    message: `API key not valid. Please pass a valid API key. API_KEY_INVALID ${UPSTREAM_SECRET}`,
    status: 500,
    code: "INTERNAL_ERROR",
  },
  {
    name: "상류 403",
    upstreamStatus: 403,
    message: `Permission denied. ${UPSTREAM_SECRET}`,
    status: 502,
    code: "UPSTREAM_ERROR",
  },
  {
    name: "상류 404",
    upstreamStatus: 404,
    message: `Model not found. ${UPSTREAM_SECRET}`,
    status: 502,
    code: "UPSTREAM_ERROR",
  },
  {
    name: "상류 422",
    upstreamStatus: 422,
    message: `Unprocessable. ${UPSTREAM_SECRET}`,
    status: 502,
    code: "UPSTREAM_ERROR",
  },
  {
    name: "상류 429",
    upstreamStatus: 429,
    message: `Resource exhausted. ${UPSTREAM_SECRET}`,
    status: 429,
    code: "RATE_LIMITED",
  },
  {
    name: "상류 500",
    upstreamStatus: 500,
    message: `Internal error. ${UPSTREAM_SECRET}`,
    status: 502,
    code: "UPSTREAM_ERROR",
  },
];

for (const {
  name,
  upstreamStatus,
  message,
  status,
  code,
} of UPSTREAM_ERROR_CASES) {
  test(`서버: ${name} → ${status} ${code}, 원문 메시지 노출 없음`, async () => {
    const { getGeminiCallCount } = stubFetch({
      respond: () => {
        return buildUpstreamErrorResponse({ status: upstreamStatus, message })
          .response;
      },
    });

    const { response } = await callHandler();

    // 인증 장애도 500 INTERNAL_ERROR를 내므로, 인증을 통과해 Gemini까지 갔는지 확인한다
    expect(getGeminiCallCount().count).toBe(1);

    const body = response.jsonBody as IHttpErrorBody;

    expect(response.statusCode).toBe(status);
    expect(body.code).toBe(code);
    expect(typeof body.error).toBe("string");
    expect(response.chunks).toEqual([]);
    expect(response.getText().text).not.toContain(UPSTREAM_SECRET);
  });
}

test("서버: 스트림 도중 SSE 오류 청크 → 마지막 줄 STREAM_ERROR, 원문 노출 없음", async () => {
  const errorEvent = `data: ${JSON.stringify({
    error: { code: 500, status: "INTERNAL", message: UPSTREAM_SECRET },
  })}\n\n`;

  stubFetch({
    respond: () => {
      return buildSseResponse({
        events: [buildSseEvent({ text: "[{" }).event, errorEvent],
      }).response;
    },
  });

  const { response } = await callHandler();
  const { lines } = response.getLines();

  expect(response.statusCode).toBe(200);
  expect(lines.at(-1)).toEqual({ type: "error", code: "STREAM_ERROR" });
  expect(response.getText().text).not.toContain(UPSTREAM_SECRET);
  expect(response.writableEnded).toBe(true);
});

test("서버: SSE 오류 청크가 아닌 도중 실패(연결 끊김) → 마지막 줄 INCOMPLETE_STREAM", async () => {
  stubFetch({
    respond: () => {
      // 첫 청크 뒤 상류 연결이 끊긴 상황 (ApiError가 아닌 읽기 오류)
      // start에서 바로 error하면 쌓인 청크까지 버려지므로, 첫 청크를 읽힌 다음 pull에서 끊는다
      let pullCount = 0;

      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pullCount += 1;

            if (pullCount === 1) {
              controller.enqueue(
                encoder.encode(buildSseEvent({ text: "[{" }).event)
              );
              return;
            }

            controller.error(new TypeError(`terminated ${UPSTREAM_SECRET}`));
          },
        },
        { highWaterMark: 0 }
      );

      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    },
  });

  const { response } = await callHandler();

  expect(response.statusCode).toBe(200);
  expect(response.getLines().lines).toEqual([
    { type: "text", text: "[{" },
    { type: "error", code: "INCOMPLETE_STREAM" },
  ]);
  expect(response.getText().text).not.toContain(UPSTREAM_SECRET);
  expect(response.writableEnded).toBe(true);
});

test("서버: 응답 도중 클라이언트가 끊으면 상류 요청을 abort하고 STREAM_ERROR를 쓰지 않는다", async () => {
  let markFirstChunkSent = () => {};

  const firstChunkSent = new Promise<void>((resolve) => {
    markFirstChunkSent = resolve;
  });

  const { getLastSignal } = stubFetch({
    respond: ({ signal }) => {
      // 첫 청크만 보내고 열어 둔다. abort되면 실제 fetch처럼 본문 스트림이 오류로 끝난다
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(buildSseEvent({ text: "[{" }).event)
          );
          markFirstChunkSent();

          signal?.addEventListener("abort", () => {
            controller.error(signal.reason);
          });
        },
      });

      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    },
  });

  const { response } = await callHandler({
    whileRunning: async ({ response: runningResponse }) => {
      await firstChunkSent;

      // 첫 줄이 클라이언트로 쓰인 뒤에 끊는다
      await expect
        .poll(() => {
          return runningResponse.chunks.length;
        })
        .toBe(1);

      runningResponse.disconnectClient();
    },
  });

  expect(getLastSignal().signal?.aborted).toBe(true);
  expect(response.getLines().lines).toEqual([{ type: "text", text: "[{" }]);
  expect(response.writableEnded).toBe(true);
});

test("서버: 405와 400 본문에 code가 붙는다", async () => {
  const { response: methodResponse } = await callHandler({ method: "GET" });

  expect(methodResponse.statusCode).toBe(405);
  expect(methodResponse.jsonBody).toEqual({
    error: "Method Not Allowed",
    code: "METHOD_NOT_ALLOWED",
  });

  const { response: invalidResponse } = await callHandler({
    body: { ...VALID_BODY, mimeType: "text/plain" },
  });

  expect(invalidResponse.statusCode).toBe(400);
  expect(invalidResponse.jsonBody).toEqual({
    error: "지원하지 않는 파일 형식입니다.",
    code: "INVALID_REQUEST",
  });
});

const UNAUTHORIZED_BODY = {
  error: "로그인이 필요합니다.",
  code: "UNAUTHORIZED",
};

const INTERNAL_ERROR_BODY = {
  error: "서버 오류가 발생했습니다.",
  code: "INTERNAL_ERROR",
};

// Supabase Auth 오류 원문. 어떤 로그·응답에도 실리면 안 된다
const AUTH_SECRET = "auth-secret-detail";

/**
 * 핸들러 로그와 응답 어디에도 토큰·Auth 원문이 없는지 확인한다.
 * @param response 핸들러가 채운 가짜 응답
 */
function expectNoSecretLeak({ response }: { response: FakeResponse }) {
  // Error는 JSON.stringify하면 {}가 되어 메시지가 빠지므로 이름·메시지·cause를 직접 펼친다
  const logged = loggedErrors
    .flat()
    .map((arg) => {
      if (arg instanceof Error) {
        return `${arg.name}: ${arg.message} ${String(arg.cause ?? "")}`;
      }

      return JSON.stringify(arg);
    })
    .join("\n");

  expect(logged).not.toContain(VALID_TOKEN);
  expect(logged).not.toContain(AUTH_SECRET);
  expect(response.getText().text).not.toContain(VALID_TOKEN);
  expect(response.getText().text).not.toContain(AUTH_SECRET);
}

for (const [name, headers] of [
  ["헤더 없음", {}],
  ["Bearer 형식 아님", { authorization: VALID_TOKEN }],
  ["빈 Bearer", { authorization: "Bearer " }],
] as const) {
  test(`서버: Authorization ${name} → 401 UNAUTHORIZED, Gemini 미호출, 고정 로그`, async () => {
    const { getGeminiCallCount } = stubFetch({
      respond: () => {
        throw new Error("Gemini를 호출하면 안 된다");
      },
    });

    const { response } = await callHandler({ headers });

    expect(response.statusCode).toBe(401);
    expect(response.jsonBody).toEqual(UNAUTHORIZED_BODY);
    expect(getGeminiCallCount().count).toBe(0);
    expect(loggedErrors).toEqual([
      [{ status: 401, code: "AUTH_MISSING_TOKEN" }],
    ]);
    expectNoSecretLeak({ response });
  });
}

test("서버: 무효 토큰(Auth 403) → 401, 로그에 토큰·원문 없음", async () => {
  const { getGeminiCallCount } = stubFetch({
    respond: () => {
      throw new Error("Gemini를 호출하면 안 된다");
    },
    respondAuth: () => {
      return new Response(
        JSON.stringify({ code: 403, error_code: "bad_jwt", msg: AUTH_SECRET }),
        { status: 403, headers: { "content-type": "application/json" } }
      );
    },
  });

  const { response } = await callHandler();

  expect(response.statusCode).toBe(401);
  expect(response.jsonBody).toEqual(UNAUTHORIZED_BODY);
  expect(getGeminiCallCount().count).toBe(0);
  expect(loggedErrors).toEqual([[{ status: 403, code: "AUTH_INVALID_TOKEN" }]]);
  expectNoSecretLeak({ response });
});

// Auth에 물어볼 수 없는 경우는 로그인 문제로 오해하지 않게 500
// 네트워크 끊김은 supabase-js가 fetch 예외를 직접 한 줄 더 찍는다 (원문이 지워진 "fetch failed"만 허용)
// logStatus로 두 경로(Auth 5xx 응답 / fetch 예외)를 구분한다
for (const [name, logStatus, respondAuth] of [
  [
    "Auth 503",
    503,
    () => {
      return new Response(JSON.stringify({ msg: AUTH_SECRET }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    },
  ],
  [
    "Auth 네트워크 끊김",
    0,
    () => {
      throw new TypeError(`fetch failed ${AUTH_SECRET}`);
    },
  ],
] as const) {
  test(`서버: ${name} → 500 INTERNAL_ERROR, 로그 AUTH_UNAVAILABLE, Gemini 미호출`, async () => {
    const { getGeminiCallCount } = stubFetch({
      respond: () => {
        throw new Error("Gemini를 호출하면 안 된다");
      },
      respondAuth,
    });

    const { response } = await callHandler();

    expect(response.statusCode).toBe(500);
    expect(response.jsonBody).toEqual(INTERNAL_ERROR_BODY);
    expect(getGeminiCallCount().count).toBe(0);
    expect(loggedErrors).toContainEqual([
      { status: logStatus, code: "AUTH_UNAVAILABLE" },
    ]);
    expectNoSecretLeak({ response });
  });
}

test("서버: Supabase env 누락 → 500 INTERNAL_ERROR, 로그 AUTH_UNAVAILABLE", async () => {
  delete process.env.VITE_SUPABASE_URL;

  const { response } = await callHandler();

  expect(response.statusCode).toBe(500);
  expect(response.jsonBody).toEqual(INTERNAL_ERROR_BODY);
  expect(loggedErrors).toEqual([[{ status: 500, code: "AUTH_UNAVAILABLE" }]]);
});

test("서버: Auth 네트워크 끊김 → 라이브러리 로그는 원문 없는 fetch failed 한 줄뿐", async () => {
  stubFetch({
    respond: () => {
      throw new Error("Gemini를 호출하면 안 된다");
    },
    respondAuth: () => {
      throw new TypeError(`fetch failed ${AUTH_SECRET}`);
    },
  });

  await callHandler();

  expect(loggedErrors).toHaveLength(2);
  expect(loggedErrors).toContainEqual([
    { status: 0, code: "AUTH_UNAVAILABLE" },
  ]);

  const libraryLog = loggedErrors.find(([arg]) => {
    return arg instanceof Error;
  });

  expect(libraryLog?.[0]).toBeInstanceOf(TypeError);
  expect((libraryLog?.[0] as TypeError).message).toBe("fetch failed");
});

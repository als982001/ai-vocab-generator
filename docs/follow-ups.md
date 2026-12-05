# 후속 작업

아직 처리하지 않은 개선 작업 목록이다. 작업을 끝내면 해당 항목을 지우거나 상태를 갱신한다.
버그 성격의 상세 분석은 `docs/known-issues.md`에 둔다.

## 1. CORS를 운영 도메인으로 축소

- 기록일: 2026-12-05
- 출처: 기능 점검
- 상태: 미해결 (우선순위 낮음)

### 현재

- `api/analyze.js`가 `Access-Control-Allow-Origin: *`와 `Access-Control-Allow-Credentials: true`를 설정한다. TODO 주석이 있다.
- OPTIONS(preflight) 처리가 없다.

같은 출처 요청이라 지금 당장 영향은 없다. 서버 인증이 들어가서 CORS만으로 막아야 할 위험도 줄었다.

## 2. 서버 본문 크기 검사와 클라이언트 한도 맞추기

- 기록일: 2026-12-05
- 출처: 기능 점검
- 상태: 미해결
- 상세: `docs/known-issues.md`의 "배포 경로에서 약 3.4MB 이상 파일이 413으로 막힘"

### 할 것

- 클라이언트 업로드 한도를 원본 약 3MB(base64 기준 4.5MB 이내)로 낮춘다.
- dropzone이 파일을 거부할 때 토스트를 띄운다. 지금은 `onDropRejected`가 없어서 아무 안내가 없다.
- `vercel.json`에 `maxDuration`을 명시한다. 클라이언트에는 그보다 약간 짧은 타임아웃을 걸어서, 응답이 없을 때 무한 스피너 대신 안내 문구로 끝나게 한다.

## 3. 로컬 `VITE_GEMINI_API_KEY` 제거, 로컬도 서버 경로로 통일

- 기록일: 2026-12-05
- 출처: 기능 점검, PR #51
- 상태: 미해결

### 현재

- 로컬(`localhost`)은 브라우저가 `VITE_GEMINI_API_KEY`로 Gemini를 직접 호출한다(`app/services/gemini.ts`, `app/utils/env.ts`).
- 그래서 서버 인증 경로를 로컬 화면에서 확인할 수 없다.
- 로컬 `build/` 결과물에는 키가 들어 있다.

### 주의

`claude.md`의 "보안: Gemini 키 노출" 경고 대상이다. `vercel dev`, `vercel link`, `vercel env pull`이 필요할 수 있으니, 진행 전에 사용자에게 먼저 경고하고 승인을 받는다.

## 4. 저장 실패가 묻히는 문제

- 기록일: 2026-12-05
- 출처: 기능 점검
- 상태: 미해결

### 현재

- `app/features/dashboard/hooks/useFileAnalysis.ts`: 분석 결과 저장을 `mutate`로 호출하고 onError가 없다. 저장이 실패해도 사용자는 알 수 없다.
- `app/services/analysis.ts`: `analyses`와 `words`를 따로 insert한다. `words` insert가 실패하면 단어 없는 `analyses` 행이 남는다.

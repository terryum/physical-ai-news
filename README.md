# Physical AI News

제조 피지컬 AI 관련 국내외 정부과제·뉴스 일일 모니터링 대시보드.

**Live**: https://physical-ai-news.terryum.ai

## Stack

- Next.js 16 App Router, 완전 정적 export (`output: "export"`)
- 크롤링: GitHub Actions cron → `public/data/items.json` 갱신
- 호스팅: Cloudflare Pages (GitHub 연동 없이 GH Actions → `wrangler pages deploy`)
- 소스 레지스트리: `config/sources.yaml`
- 소스 운영 문서: `docs/clipping-sources.md`

## 개발

```bash
npm install
npm run dev              # http://localhost:3000
npm run build            # out/ 정적 빌드 생성
```

## 배포

`main` 브랜치에 push하면 `.github/workflows/deploy.yml`이 자동으로 빌드 후 Cloudflare Pages에 배포합니다.
매일 예약 크롤은 `.github/workflows/crawl.yml`이 `items.json`을 갱신한 뒤 같은 workflow 안에서 Cloudflare Pages까지 배포합니다.
`wrangler`로 직접 배포하려면:

```bash
source ~/.config/claude-profiles/terry.env
export CLOUDFLARE_ACCOUNT_ID=8aeed63229bea7a24536210d873a5923
npm run build
npx wrangler pages deploy out --project-name=physical-ai-news --branch=main
```

## Cron 워크플로우

| Workflow | 스케줄 (UTC) | 역할 |
|---|---|---|
| `.github/workflows/crawl.yml` | `0 22 * * *` (KST 07:00) | 어댑터 실행 → `items.json` 커밋 → 정적 빌드 → Cloudflare Pages 배포 |
| `.github/workflows/deploy.yml` | push to `main` | `npm run build` → `wrangler pages deploy` |

## Secrets & Variables (GitHub Actions)

### Secrets
- `NAVER_CLIENT_ID` / `NAVER_CLIENT_SECRET` — Naver Search News API
- `BIZINFO_API_KEY` — BizInfo 정부과제 API
- `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` — Pages 배포

## 소스 추가 흐름

1. `docs/clipping-sources.md`의 "추가 후보" 섹션에 소스 후보를 적습니다.
2. 일반 소스는 `config/sources.yaml`에 추가합니다. 정부사업 게시판은 `config/government-boards.yaml`에 추가하고, 추적할 사업과 검색 별칭은 `config/government-programs.yaml`에 등록합니다.
3. `npm run build`와 크롤 스크립트로 검증한 뒤 배포합니다.


## 정부사업 수집 검증

예약 실행과 수동 실행은 출처별 수집 상태, 공식 대체 경로의 결과, 사업별 발견 여부를 GitHub Actions 요약에 기록합니다. 수집기는 첨부 PDF를 읽을 때 `pdftotext`를, HWPX를 읽을 때 `unzip`을 사용합니다.

```bash
node --import tsx --test tests/verify-government.ts
node --env-file-if-exists=.env.local --import tsx scripts/verify-government.ts
```

정부사업 읽기 검증은 공개 게시판을 조회하고 요약을 출력합니다. `--backfill` 옵션을 주면 지정한 공식 상세 페이지를 소급 수집해 로컬 `public/data/items.json`에 병합합니다.

`--source=ntis --source=kiro --max-pages=1`처럼 확인할 게시판과 페이지 수를 지정할 수 있습니다. 게시판 ID는 `config/government-boards.yaml`에서 확인합니다. GitHub Actions 요약에는 부분 실패, 정상 0건, 대체 출처의 수집 결과가 표시됩니다.

## 개인 ChatGPT 알림

크롤링은 `/data/government-alerts.json`에 신규 모집, 사전예고, 마감·자격 변경, 취소, 설명회 신청 시작과 회차별 알림 후보를 게시합니다. 공개 파일에는 공고와 공개 근거만 담습니다. 참여 기관 조합과 수신 설정은 개인 예약 작업에서 지정합니다.

ChatGPT의 Scheduled에서 매일 08:00과 20:00 한국시간에 실행되는 모니터링 작업 한 개를 등록합니다. GitHub의 `terryum/physical-ai-news` 기본 브랜치에서 `public/data/government-alerts.json`을 읽고, 접근이 실패하면 운영 사이트의 동일 파일을 읽도록 설정합니다. 아래 지침을 작업에 넣습니다.

> Asia/Seoul 기준으로 읽어 주세요. 최신 데이터의 `alerts`에서 이전 결과에 없는 `id`만 확인하세요. `dueDate`가 있으면 오늘 날짜에만 보고하고, 시작 시각이 지난 설명회와 마감된 모집을 제외하세요. 종료된 접수의 확인 요청도 제외하세요. 취소는 해당 공고를 이전에 안내했다면 보고하세요. 각 항목의 공고 제목, 마감 또는 회차, 공식 링크, 공고에서 확인한 참여 조건을 한국어로 남기고 결과에 처리한 ID를 포함하세요. 지원금·장비비 인정은 공개 근거로 확인된 내용만 단정하세요. 조회 실패나 최근 36시간 동안 갱신되지 않은 상태는 장애가 시작될 때 한 번 안내하세요. 새 항목이 없으면 업데이트를 보내지 마세요.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { SourceConfig, RawItem } from "./types";
import { CrawlerAdapter } from "./adapters/interface";
import { naverNewsAdapter } from "./adapters/naver-news";
import { googleRssAdapter } from "./adapters/google-rss";
import { namuCmsAdapter } from "./adapters/namu-cms";
import { htmlGovAdapter } from "./adapters/html-gov";
import { genericRssAdapter } from "./adapters/generic-rss";
import { hackernewsAdapter } from "./adapters/hackernews";
import { redditAdapter } from "./adapters/reddit";
import { hfPapersAdapter } from "./adapters/hf-papers";
import { scoreItem, scoreItems, ScoredItem } from "./pipeline/scorer";
import { dedup } from "./pipeline/dedup";
import { normalizeUrl, parseDate } from "./pipeline/normalize";
import { translateTrending } from "./pipeline/translate";
import { enrichTrendingThumbnails } from "./pipeline/og-image";
import type { Item } from "../src/data/types";
import { classifyGovernmentTitle } from "../src/data/government";
import { collectGovernment, reportGovernment, matchGovernmentPrograms, type BoardResult, type Program } from "./government/collect";
import { mergeGovernment } from "./government/merge";
import { writeGovernmentAlerts } from "./government/alerts";

// ESM/CJS 호환 __dirname 결정
const __dirnameCompat =
  typeof __dirname !== "undefined"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

// ── 어댑터 레지스트리 ──
const adapterByGroup: Record<string, CrawlerAdapter> = {
  A: naverNewsAdapter, // 네이버 뉴스 API (bizinfo/ntis는 별도 구현 필요 — 지금은 naver_news만)
  B: googleRssAdapter,
  C: namuCmsAdapter,
  D: htmlGovAdapter,
  F: genericRssAdapter, // 해외 트렌딩 RSS (arXiv, The Robot Report, IEEE Spectrum)
  G: redditAdapter, // 그룹 G 기본은 Reddit. HN/HF는 ID 기반 매핑.
};

// 그룹 A 소스별 어댑터 매핑
const groupAAdapters: Record<string, CrawlerAdapter> = {
  naver_news: naverNewsAdapter,
};
const SUPPORTED_A_SOURCES = new Set(Object.keys(groupAAdapters));

// 그룹 G 내 ID별 어댑터 (Reddit 외에 HN, HF 등 JSON/스크레이핑 소스)
const groupGAdapters: Record<string, CrawlerAdapter> = {
  hackernews: hackernewsAdapter,
  hf_daily_papers: hfPapersAdapter,
};

/**
 * 메인 크롤 오케스트레이터
 * @param phase "fast" | "slow" | "all"
 */
export async function crawl(phase: "fast" | "slow" | "all" = "all"): Promise<void> {
  const projectRoot = path.resolve(__dirnameCompat, "..");
  const configPath = path.join(projectRoot, "config", "sources.yaml");
  const outputPath = path.join(projectRoot, "public", "data", "items.json");

  // sources.yaml 로드
  const yamlContent = fs.readFileSync(configPath, "utf-8");
  const sources: SourceConfig[] = YAML.parse(yamlContent);

  console.log(`\n========================================`);
  console.log(`Physical AI News — Crawl (phase: ${phase})`);
  console.log(`========================================`);
  console.log(`총 ${sources.length}개 소스 로드\n`);

  // ── Phase 1: fast (그룹 A, B, C, D) ──
  if (phase === "fast" || phase === "all") {
    console.log(`── Phase 1: fast 소스 실행 ──\n`);

    const now = Date.now();
    const existingItems = loadExistingItems(outputPath);
    const government = collectGovernment(projectRoot, now, undefined, existingItems);
    const legacyGovernment = collectLegacyGovernment(sources);
    const fastSources = sources.filter(
      (s) => s.enabled && s.phase === "fast" && s.type !== "gov"
    );

    // 그룹 A에서 지원하는 소스만 필터
    const runnableFast = fastSources.filter((s) => {
      if (s.group === "A" && !SUPPORTED_A_SOURCES.has(s.id)) {
        console.log(`[${s.id}] 그룹 A 미구현 어댑터 — 스킵`);
        return false;
      }
      if (!adapterByGroup[s.group]) {
        console.log(`[${s.id}] 그룹 ${s.group} 어댑터 없음 — 스킵`);
        return false;
      }
      return true;
    });

    console.log(`실행 대상: ${runnableFast.length}개 소스\n`);

    // 병렬 실행
    const results = await Promise.allSettled(
      runnableFast.map(async (source) => {
        const adapter =
          source.group === "A"
            ? groupAAdapters[source.id]
            : source.group === "G"
              ? groupGAdapters[source.id] ?? redditAdapter
              : adapterByGroup[source.group];
        try {
          const items = await adapter.fetchItems(source);
          return { sourceId: source.id, items };
        } catch (err) {
          console.log(`[${source.id}] 어댑터 실행 에러:`, (err as Error).message);
          return { sourceId: source.id, items: [] as RawItem[] };
        }
      })
    );

    // 결과 수집
    const allRawItems: RawItem[] = [];
    for (const result of results) {
      if (result.status === "fulfilled") {
        allRawItems.push(...result.value.items);
      }
    }

    console.log(`\n── 수집 완료: 총 ${allRawItems.length}건 ──\n`);

    // 정규화
    const normalized = allRawItems.map((item) => ({
      ...item,
      url: normalizeUrl(item.url),
      publishedAt: item.publishedAt ? parseDate(item.publishedAt) ?? item.publishedAt : undefined,
    }));

    // 스코어링 (trending 소스는 영어 키워드 + upstream popularity 사용)
    const trendingSourceIds = new Set(
      sources.filter((s) => s.type === "trending").map((s) => s.id),
    );
    const scored = scoreItems(normalized, trendingSourceIds);
    const [{ results: governmentResults, programs }, legacyResults] = await Promise.all([government, legacyGovernment]);
    const allGovernment = [...governmentResults, ...legacyResults];

    // 중복 제거
    const deduped = dedup(scored);

    // 점수 내림차순 정렬
    deduped.sort((a, b) => b.score - a.score);

    console.log(`── 파이프라인 결과 ──`);
    console.log(`  정규화: ${normalized.length}건`);
    console.log(`  스코어링: ${scored.length}건`);
    console.log(`  중복제거: ${deduped.length}건\n`);

    // 소스 ID → itemType 맵 (sources.yaml의 type 필드 우선)
    const sourceTypeMap = new Map<string, "gov" | "news" | "trending">();
    for (const s of sources) {
      sourceTypeMap.set(s.id, s.type);
    }

    // Item 형태로 변환
    const allOutputItems = deduped.map((item) => toOutputItem(item, sourceTypeMap));
    const freshGovernment = toGovernmentItems(allGovernment.flatMap(({ items }) => items), programs);
    const finalGovernment = mergeGovernment(
      existingItems.filter((item) => item.itemType === "gov"),
      freshGovernment,
      now,
    );
    reportGovernment(allGovernment, programs, finalGovernment);
    allOutputItems.push(...finalGovernment);

    // itemType별 캡 — score 내림차순 후 상위 N건만 유지
    const CAP: Record<string, number> = {
      gov: Infinity,
      news: 100,
      trending: 100,
    };
    const outputItems: Item[] = [];
    for (const t of ["gov", "news", "trending"] as const) {
      const sub = allOutputItems
        .filter((i) => i.itemType === t)
        .sort((a, b) => b.score - a.score)
        .slice(0, CAP[t]);
      console.log(
        `  [cap] ${t}: ${allOutputItems.filter((i) => i.itemType === t).length} → ${sub.length}`,
      );
      outputItems.push(...sub);
    }

    // 뉴스·트렌딩의 읽음 상태와 번역·썸네일 캐시를 유지한다.
    const readState = new Map<string, { read: boolean; starred: boolean }>();
    const prevTranslations = new Map<string, string>();
    const prevThumbnails = new Map<string, string>();
    for (const item of existingItems) {
      if (item.read || item.starred) {
        readState.set(item.id, { read: item.read, starred: item.starred });
      }
      if (item.titleKo) prevTranslations.set(item.id, item.titleKo);
      if (item.thumbnailUrl) prevThumbnails.set(item.id, item.thumbnailUrl);
    }

    // 트렌딩 썸네일 enrichment (어댑터 추출 + 캐시 + OG fetch)
    const withThumbnails = await enrichTrendingThumbnails(outputItems, prevThumbnails);

    // 트렌딩 한국어 번역 (캡 적용 후 ≤100건만 대상). API key 미설정 시 스킵.
    const translated = await translateTrending(withThumbnails, prevTranslations);

    const final = translated.map((item) => {
      const state = readState.get(item.id);
      if (state && item.itemType !== "gov") return { ...item, ...state };
      return item;
    });

    // 저장
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    writeGovernmentAlerts(path.join(path.dirname(outputPath), "government-alerts.json"), existingItems, finalGovernment, allGovernment, now);
    writeItems(outputPath, final);
    console.log(`✓ ${outputPath} 에 ${final.length}건 저장\n`);
  }

  // ── Phase 2: slow (그룹 E — Playwright 필요) ──
  if (phase === "slow" || phase === "all") {
    console.log(`── Phase 2: slow 소스 ──\n`);

    const slowSources = sources.filter(
      (s) => s.enabled && s.phase === "slow"
    );

    for (const source of slowSources) {
      console.log(`[${source.id}] TODO: Playwright 필요 — 스킵`);
    }

    console.log(`\n그룹 E 소스 ${slowSources.length}개는 Playwright 설치 후 구현 예정\n`);
  }

  console.log(`========================================`);
  console.log(`크롤 완료 (phase: ${phase})`);
  console.log(`========================================\n`);
}

/** ScoredItem을 출력용 Item 형태로 변환 */
function toOutputItem(
  item: ScoredItem,
  sourceTypeMap: Map<string, "gov" | "news" | "trending">,
): Item {
  // sources.yaml에 등록된 type을 우선. 없으면 기존 휴리스틱(gov 키워드/허용 ID).
  const itemType =
    sourceTypeMap.get(item.sourceId) ??
    (item.sourceId.includes("gov") || isGovSource(item.sourceId) ? "gov" : "news");

  return {
    id: generateId(item),
    itemType,
    title: item.title,
    publishedAt: item.publishedAt ?? (itemType === "gov" ? "" : new Date().toISOString()),
    gov: item.gov,
    deadlineAt: item.deadlineAt,
    budgetKrwOk: item.budgetKrwOk,
    sourceName: item.sourceId,
    tier: item.tier,
    priority: item.priority,
    score: item.score,
    matchedKeywords: item.matchedKeywords,
    matchedCompanies: [],
    region: item.region,
    points: item.points,
    commentCount: item.commentCount,
    lang: item.lang,
    titleKo: item.titleKo,
    thumbnailUrl: item.thumbnailUrl,
    links: [{ label: "원문", url: item.url, kind: "canonical" }, ...(item.extraLinks ?? [])],
    relatedArticles: item.relatedArticles?.map((ra) => ({
      title: ra.title,
      url: ra.url,
      sourceName: ra.sourceId,
    })),
    read: false,
    starred: false,
  };
}

/** 정부 소스 ID 판별 */
const GOV_SOURCE_IDS = new Set([
  "bizinfo", "ntis", "msit", "motie", "mss", "keit", "kiat", "nipa",
  "kiria", "smtech", "tipa", "nia", "gbsa", "rndia", "iris", "srome",
  "smart_factory", "iitp",
]);

function isGovSource(sourceId: string): boolean {
  return GOV_SOURCE_IDS.has(sourceId);
}

/** 간단한 ID 생성 (소스ID + URL hash) */
function generateId(item: ScoredItem): string {
  const hash = simpleHash(item.gov?.rfpId ? `${item.url}#${item.gov.rfpId}` : item.url);
  return `${item.sourceId}-${hash}`;
}

function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash |= 0; // 32bit int
  }
  return Math.abs(hash).toString(36);
}

/** 기존 items.json 로드 */
function loadExistingItems(outputPath: string): Item[] {
  try {
    if (fs.existsSync(outputPath)) {
      const content = fs.readFileSync(outputPath, "utf-8");
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // 파싱 실패 시 빈 배열
  }
  return [];
}

async function collectLegacyGovernment(sources: SourceConfig[]): Promise<BoardResult[]> {
  return Promise.all(sources.filter((source) => source.enabled && source.type === "gov" && source.group === "D").map(async (source) => {
    const result: BoardResult = { id: source.id, sourceId: source.id, raw: 0, checked: 0,
      items: [], errors: [], fallback: [], backfill: 0 };
    try {
      result.items = (await htmlGovAdapter.fetchItems(source)).map((raw) => ({
        ...raw, url: normalizeUrl(raw.url),
        publishedAt: raw.publishedAt ? parseDate(raw.publishedAt) ?? raw.publishedAt : undefined,
        gov: { stage: classifyGovernmentTitle(raw.title, "policy")!, agency: raw.agency },
      }));
      result.raw = result.items.length;
      result.checked = result.raw;
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
    return result;
  }));
}

function toGovernmentItems(items: RawItem[], programs: Program[]): Item[] {
  const sourceTypes = new Map(items.map(({ sourceId }) => [sourceId, "gov" as const]));
  const programTerms = new Map(programs.map(({ id, name, aliases }) => [id, [name, ...aliases]]));
  return items.map((raw) => {
    matchGovernmentPrograms(raw, programs);
    const scored = scoreItem({ ...raw, description: undefined });
    const matched = (raw.gov?.programIds ?? []).flatMap((id) => programTerms.get(id) ?? []);
    if (matched.length || raw.gov?.topics?.length) {
      if (scored.priority === "P2") scored.priority = "P1";
      scored.matchedKeywords.push(...matched);
    }
    if (raw.gov?.stage === "recruitment" && raw.gov.programIds?.includes("robot-manufacturing-innovation")) scored.priority = "P0";
    return toOutputItem(scored, sourceTypes);
  });
}

function writeItems(outputPath: string, items: Item[]) {
  const tempPath = `${outputPath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(items, null, 2), "utf-8");
  fs.renameSync(tempPath, outputPath);
}

export async function verifyGovernment(backfill = false, maxPages?: number, sourceIds: string[] = []) {
  const root = path.resolve(__dirnameCompat, "..");
  const output = path.join(root, "public/data/items.json");
  const now = Date.now();
  const existing = loadExistingItems(output);
  const sources: SourceConfig[] = YAML.parse(fs.readFileSync(path.join(root, "config/sources.yaml"), "utf8"));
  const [{ results, programs }, legacy] = await Promise.all([
    collectGovernment(root, now, maxPages, existing, backfill, sourceIds),
    backfill || sourceIds.length ? Promise.resolve([]) : collectLegacyGovernment(sources),
  ]);
  results.push(...legacy);
  const fresh = toGovernmentItems(results.flatMap(({ items }) => items), programs);
  const final = mergeGovernment(existing.filter((item) => item.itemType === "gov"), fresh, now);
  reportGovernment(results, programs, final);
  if (backfill) {
    const matched = new Set(final.flatMap((item) => [item.id, ...(item.previousIds ?? [])]));
    writeGovernmentAlerts(path.join(path.dirname(output), "government-alerts.json"), existing, final, results, now);
    writeItems(output, [...final, ...existing.filter((item) => !matched.has(item.id))]);
  }
}

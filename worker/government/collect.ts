import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as cheerio from "cheerio";
import YAML from "yaml";
import { governmentStages, koreaTimestamp, normalizeGovernmentSearch, type GovernmentTopic } from "../../src/data/government";
import type { Item } from "../../src/data/types";
import type { RawItem } from "../types";
import { fetchBizinfo } from "../adapters/bizinfo";
import { boardApiDetail, boardApiPage, usesBoardApi } from "./board-api";
import { absoluteLink, parseBoard, parseDetail, type Board } from "./parse";

const WINDOW = 90 * 86400000;
const REQUEST_MS = 15_000;
const MAX_PAGES = 45;
const MAX_REQUESTS = 16;
const MAX_PER_HOST = 3;
const activeHosts = new Map<string, number>();
const pendingRequests: { host: string; start: () => void }[] = [];
let activeRequests = 0;

export interface Program {
  id: string;
  name: string;
  aliases: string[];
  agency: string;
  sources: string[];
  related?: boolean;
}

export interface BoardResult {
  id: string;
  sourceId: string;
  raw: number;
  items: RawItem[];
  errors: string[];
  fallback: string[];
  backfill: number;
  checked: number;
}

export function governmentConfig(root = process.cwd()) {
  const boards: Board[] = YAML.parse(readFileSync(resolve(root, "config/government-boards.yaml"), "utf8"));
  const programs: Program[] = YAML.parse(readFileSync(resolve(root, "config/government-programs.yaml"), "utf8"));
  const ids = new Set(boards.map(({ id }) => id));
  if (ids.size !== boards.length) throw new Error("정부사업 게시판 ID 중복");
  for (const board of boards) {
    if (board.fallback?.some((id) => !ids.has(id))) throw new Error(`공식 대체 게시판 미등록 (${board.id})`);
  }
  return { boards, programs };
}

const TOPICS = /피지컬AI|physicalai|제조ax|스마트공장|스마트팩토리|스마트제조|로봇|제조ai|제조dx|제조혁신|산단ax|산업단지ax|피부건강|화장품|k뷰티|지역거점ax/iu;
const FACTORY = /제조ax|스마트공장|스마트팩토리|스마트제조|로봇활용제조혁신|제조로봇|공정자동화|자율제조|로봇자동화|제조ai|제조현장|산단ax/iu;
const LAB = /자율실험실|실험실자동화|연구실자동화|실험자동화|자동화실험|자율실험|laboratoryautomation|selfdrivinglab|labautomation|바이오파운드리|biofoundry|로봇실험|실험로봇|스마트랩/iu;
const ROBOTICS = /피지컬ai|physicalai|로봇|휴머노이드|robotics/iu;
const RESEARCH = /연구개발|과제|산학|핵심기술|실증|기술개발|rfp|rnd/iu;

export function matchGovernmentPrograms(item: RawItem, programs: Program[]) {
  const content = normalizeGovernmentSearch(`${item.title} ${item.description ?? ""}`);
  const matches = programs.filter((program) =>
    program.sources.includes(item.sourceId) &&
    [program.name, ...program.aliases].some((name) => content.includes(normalizeGovernmentSearch(name))),
  );
  const topics: GovernmentTopic[] = [];
  if (FACTORY.test(content)) topics.push("factory");
  if (LAB.test(content)) topics.push("laboratory");
  if (ROBOTICS.test(content) && RESEARCH.test(content)) topics.push("roboticsResearch");
  if (item.gov) {
    item.gov.programIds = matches.map((program) => program.id);
    item.gov.topics = topics;
  }
  return matches.length > 0 || topics.length > 0 || TOPICS.test(content) || /\bM[.·-]\s*AX\b/i.test(`${item.title} ${item.description ?? ""}`);
}

function startRequests() {
  while (activeRequests < MAX_REQUESTS) {
    const index = pendingRequests.findIndex(({ host }) => (activeHosts.get(host) ?? 0) < MAX_PER_HOST);
    if (index === -1) return;
    const [{ host, start }] = pendingRequests.splice(index, 1);
    activeRequests++;
    activeHosts.set(host, (activeHosts.get(host) ?? 0) + 1);
    start();
  }
}

function download(url: string, init?: RequestInit, maxSize?: number) {
  const host = new URL(url).hostname.replace(/^www\./, "");
  return new Promise<{ url: string; data: Buffer }>((resolve, reject) => {
    pendingRequests.push({ host, start: async () => {
      try {
        const response = await fetch(url, {
          ...init,
          headers: { "User-Agent": "Mozilla/5.0 (compatible; PhysicalAINews/1.0)", Accept: "text/html,application/xml,*/*", ...init?.headers },
          signal: AbortSignal.timeout(REQUEST_MS),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`HTTP ${response.status}`);
        }
        if (maxSize && Number(response.headers.get("content-length")) > maxSize) {
          await response.body?.cancel();
          throw new Error("첨부 8MB 초과");
        }
        const data = Buffer.from(await response.arrayBuffer());
        if (maxSize && data.length > maxSize) throw new Error("첨부 8MB 초과");
        resolve({ url: response.url || url, data });
      } catch (error) {
        reject(error);
      } finally {
        activeRequests--;
        activeHosts.set(host, (activeHosts.get(host) ?? 1) - 1);
        startRequests();
      }
    } });
    startRequests();
  });
}

async function retryRead<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof Error) || !(error.name === "TimeoutError" || error.message === "fetch failed" ||
      /^HTTP (?:408|429|50[0234])$/.test(error.message))) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return read();
  }
}

export async function getPage(url: string, encoding = "utf-8") {
  const response = await download(url);
  return { html: new TextDecoder(encoding).decode(response.data), url: response.url };
}

async function postJson(url: string, data: Record<string, unknown>, headers: Record<string, string> = {}) {
  const response = await download(url, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
    body: JSON.stringify(data),
  });
  const result: unknown = JSON.parse(response.data.toString("utf8"));
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("공개 API 응답 구조 오류");
  return result as Record<string, unknown>;
}

function errorLabel(error: unknown) {
  if (!(error instanceof Error)) return "알 수 없는 오류";
  if (error.name === "TimeoutError" || error.name === "AbortError") return "타임아웃";
  if (error.message === "fetch failed") {
    const code = (error.cause as { code?: string } | undefined)?.code;
    return code ? `연결 실패 (${code})` : "연결 실패";
  }
  return error.message;
}

function listPage(board: Board, page: number) {
  const url = new URL(board.url);
  for (const [key, value] of Object.entries(board.query ?? {})) url.searchParams.set(key, value);
  if (board.pageParam && page > 1) url.searchParams.set(board.pageParam, String(page));
  return url.href;
}

async function readList(board: Board, cutoff: number, errors: string[], maxPages: number) {
  if (board.detailOnly) return [];
  if (board.id === "bizinfo") return fetchBizinfo(board.url, async (url) => (await getPage(url)).html, (keyword, error) => {
    errors.push(`API ${keyword}: ${errorLabel(error)}`);
  });
  const fromBoardApi = usesBoardApi(board);
  const items = new Map<string, RawItem>();
  for (let page = 1; page <= maxPages; page++) {
    try {
      const { items: rows, total } = await retryRead(() => fromBoardApi ? boardApiPage(board, page, postJson) : (async () => {
        const result = await getPage(listPage(board, page), board.encoding);
        const $ = cheerio.load(result.html);
        const total = $("[id^=page-total]").first().text() ||
          $(".current_page").first().text().match(/\/\s*(\d+)\s*$/)?.[1];
        return { items: parseBoard(result.html, board, result.url), total: Number(total) };
      })());
      if (!rows.length) break;
      if (rows.every((row) => items.has(row.url))) {
        errors.push(`목록 ${page}쪽 반복`);
        break;
      }
      for (const row of rows) items.set(row.url, row);
      if (!board.pageParam && !fromBoardApi) break;
      if (total && page >= total) break;
      if (rows.every((row) => koreaTimestamp(row.publishedAt ?? row.gov?.opensAt) < cutoff &&
        !(koreaTimestamp(row.deadlineAt, true) >= cutoff + WINDOW))) break;
      if (page === maxPages) errors.push(`목록 ${maxPages}쪽에서 확인 범위 종료`);
    } catch (error) {
      errors.push(`목록 ${page}쪽: ${errorLabel(error)}`);
      break;
    }
  }
  return [...items.values()];
}

type DocumentFormat = "pdf" | "hwpx" | "zip";

function extractAttachment(buffer: Buffer, format: DocumentFormat): string {
  const options = { encoding: "utf8" as const, timeout: 4000, maxBuffer: 1_000_000 };
  if (format === "pdf" && buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    const result = spawnSync("pdftotext", ["-f", "1", "-l", "20", "-layout", "-", "-"], { ...options, input: buffer });
    if (result.status === 0 && result.stdout.trim()) {
      const raw = spawnSync("pdftotext", ["-f", "1", "-l", "20", "-raw", "-", "-"], { ...options, input: buffer });
      return [result.stdout, raw.status === 0 ? raw.stdout : ""].join("\n");
    }
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") throw new Error("pdftotext 미설치");
  } else if ((format === "hwpx" || format === "zip") && buffer.subarray(0, 2).equals(Buffer.from("PK"))) {
    const directory = mkdtempSync(join(tmpdir(), "physical-ai-"));
    try {
      const path = join(directory, "notice.zip");
      writeFileSync(path, buffer);
      if (format === "zip") {
        const list = spawnSync("unzip", ["-Z1", path], options);
        if (list.status !== 0) throw new Error("ZIP 첨부 목록 확인 실패");
        return list.stdout.split(/\r?\n/).filter((name) => /\.(pdf|hwpx)$/i.test(name) &&
          /공고|제안|요강|RFP|설명회|일정/i.test(name) && !/[[\]*?]/.test(name)).slice(0, 8).map((name) => {
          const file = spawnSync("unzip", ["-p", path, name], { timeout: options.timeout, maxBuffer: 8_000_000 });
          if (file.status !== 0) throw new Error("ZIP 내 공고문 확인 실패");
          return extractAttachment(file.stdout, /\.pdf$/i.test(name) ? "pdf" : "hwpx");
        }).join("\n");
      }
      const result = spawnSync("unzip", ["-p", path, "Contents/section*.xml"], options);
      if (result.status === 0) {
        const $ = cheerio.load(result.stdout, { xmlMode: true });
        return $("hp\\:p").toArray().map((p) => $(p).find("hp\\:t").text()).join("\n");
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  throw new Error(`${format.toUpperCase()} 첨부 텍스트 변환 실패`);
}

async function attachmentText(html: string, base: string, errors: string[]) {
  const $ = cheerio.load(html);
  const files = new Map<string, { url: string; format: DocumentFormat; priority: number }>();
  $("a[href]").each((_, el) => {
    const a = $(el);
    const href = a.attr("href") ?? "";
    const url = absoluteLink(href, base);
    if (!url || new URL(url).origin !== new URL(base).origin) return;
    const hint = `${href} ${a.attr("title") ?? ""} ${a.text()} ${a.closest("li").find(".file, .name, .file_name").first().text()}`;
    const ext = hint.match(/\.(pdf|hwpx|zip)(?:\.data)?(?:[\s?&#()[\]]|$)/i)?.[1]?.toLowerCase() as DocumentFormat | undefined;
    if (!ext) return;
    if (/바로보기|미리보기/.test(a.text()) && !/다운로드|내려받기/.test(a.text())) return;
    const priority = /RFP|제안요청서|과제제안요구서|신청요강|공고문|설명회|일정/i.test(hint) ? 1 : 0;
    files.set(url, { url, format: ext, priority });
  });
  const texts = await Promise.allSettled([...files.values()].sort((a, b) => b.priority - a.priority).slice(0, 8).map(async ({ url, format }) => {
    const { data } = await download(url, undefined, 8_000_000);
    const text = extractAttachment(data, format);
    if (!text.trim()) throw new Error(`${format.toUpperCase()} 첨부에 읽을 수 있는 공고문 없음`);
    return text;
  }));
  return texts.flatMap((result) => {
    if (result.status === "fulfilled") return [result.value];
    errors.push(errorLabel(result.reason));
    return [];
  }).join("\n");
}

function inWindow(item: RawItem, now: number) {
  const published = koreaTimestamp(item.publishedAt ?? item.gov?.opensAt);
  const deadline = koreaTimestamp(item.deadlineAt, true);
  return deadline >= now || (item.gov?.sessions ?? []).some(({ date }) => koreaTimestamp(date, true) >= now) || published >= now - WINDOW ||
    (!Number.isFinite(published) && (!Number.isFinite(deadline) || deadline >= now - WINDOW));
}

export async function collectBoard(board: Board, programs: Program[], now: number, maxPages: number,
  existing: Item[], backfillOnly: boolean): Promise<BoardResult> {
  const sourceId = board.sourceId ?? board.id;
  const errors: string[] = [];
  const rows = await (backfillOnly
    ? (board.id === "smart_factory" ? boardApiPage(board, 1, postJson).then(({ items }) =>
      items.filter((item) => board.seed?.includes(item.url))) : Promise.resolve([] as RawItem[]))
    : readList(board, now - WINDOW, errors, maxPages)).catch((error: unknown) => {
    errors.push(errorLabel(error));
    return [] as RawItem[];
  });
  const backfillUrls = new Set(board.seed);
  const pending = new Map(rows.filter((item) => inWindow(item, now) &&
    (matchGovernmentPrograms(item, programs) || /공고|과제|RFP|기술개발|지원|실증|설명회|의견\s*수렴/i.test(item.title)))
    .map((item) => [item.url, item]));
  for (const url of backfillUrls) {
    if (!pending.has(url)) pending.set(url, { sourceId, title: "", url, gov: { stage: board.stage ?? "policy", agency: board.agency } });
  }
  if (!backfillOnly && !board.sourceId && board.id !== "bizinfo" && !board.detailOnly) {
    const host = new URL(board.url).hostname;
    for (const previous of existing) {
      const activeSession = previous.gov?.sessions?.some(({ date }) => koreaTimestamp(date, true) >= now);
      if (previous.sourceName !== sourceId || previous.gov?.cancelled || (!(koreaTimestamp(previous.deadlineAt, true) >= now) && !activeSession)) continue;
      const url = previous.links.find(({ kind }) => kind === "canonical")?.url;
      if (!url || new URL(url).hostname !== host || pending.has(url)) continue;
      pending.set(url, { sourceId, title: previous.title, url, publishedAt: previous.publishedAt,
        deadlineAt: previous.deadlineAt, gov: previous.gov ?? { stage: "recruitment", agency: board.agency } });
    }
  }
  const items: RawItem[] = [];
  const candidates = [...pending.values()];
  let backfill = 0;
  let detailErrors = 0;
  const details = new Set<string>();
  for (let i = 0; i < candidates.length; i += 10) {
    const batch = await Promise.all(candidates.slice(i, i + 10).map(async (row) => {
      if (board.id === "bizinfo") return row;
      try {
        if (usesBoardApi(board)) {
          const item = await boardApiDetail(board, row, postJson);
          if (backfillUrls.has(row.url)) backfill++;
          return item;
        }
        const read = () => getPage(row.url, board.encoding);
        const detail = await (backfillUrls.has(row.url) ? retryRead(read) : read());
        const item = parseDetail(detail.html, board, row);
        if (backfillUrls.has(row.url)) backfill++;
        const relevant = matchGovernmentPrograms(item, programs);
        // Generic R&D announcements can name the program only in an attached RFP.
        if (relevant || /과제|RFP|신규지원|통합\s*공고|기술개발/i.test(item.title)) {
          try {
            const attachmentErrors: string[] = [];
            const text = await attachmentText(detail.html, detail.url, attachmentErrors);
            if (attachmentErrors.length) {
              detailErrors++;
              for (const error of attachmentErrors) details.add(error);
            }
            return text ? parseDetail(detail.html, board, row, text) : item;
          } catch (error) {
            detailErrors++;
            details.add(errorLabel(error));
          }
        }
        return item;
      } catch (error) {
        detailErrors++;
        details.add(errorLabel(error));
        return row;
      }
    }));
    for (const item of batch) {
      if (!item.title || !matchGovernmentPrograms(item, programs)) continue;
      items.push(item);
      if (!item.gov || !item.description || !["recruitment", "preview"].includes(item.gov.stage)) continue;
      const sections = [...item.description.matchAll(/(?:RFP\s*관리번호|과제\s*고유번호)\s*[:：]?\s*([\p{L}\d][\p{L}\d.-]{4,})\s+(?:과제명|품목명|제안과제명)\s*[:：]?\s*(.{5,140}?)(?=\s+(?:사업명|지원|개발|공모|기술|연구|가\.|1\.)\s*[:：]|$)/giu)];
      const identifiers = new Set<string>();
      for (const [, rfpId, title] of sections) {
        if (identifiers.has(rfpId)) continue;
        identifiers.add(rfpId);
        const subtask = { ...item, title, description: title, gov: { ...item.gov, rfpId } };
        if (matchGovernmentPrograms(subtask, programs)) items.push(subtask);
      }
    }
  }
  if (detailErrors) errors.push(`상세·첨부 ${detailErrors}건: ${[...details].join(", ")}`);
  return { id: board.id, sourceId, raw: rows.length, items, errors, fallback: board.fallback ?? [],
    backfill, checked: candidates.length };
}

export async function collectGovernment(root: string, now = Date.now(), maxPages = MAX_PAGES,
  existing: Item[] = [], backfillOnly = false, sourceIds: string[] = []) {
  const { boards, programs } = governmentConfig(root);
  const unknown = sourceIds.filter((id) => !boards.some((board) => board.id === id));
  if (unknown.length) throw new Error(`등록되지 않은 게시판: ${unknown.join(", ")}`);
  const selected = boards.filter((board) => (!backfillOnly || board.seed?.length) &&
    (!sourceIds.length || sourceIds.includes(board.id)));
  const results = await Promise.all(selected.map((board) => collectBoard(board, programs, now, maxPages, existing, backfillOnly)));
  return { results, programs };
}

function tableCell(text: string) {
  return text.replace(/[|\r\n]/g, " ");
}

export function reportGovernment(results: BoardResult[], programs: Program[], final: Item[]) {
  const lines = [
    "## 정부사업 수집",
    "",
    "| 출처 | 상태 | 목록 원시 | 상세 후보 | 소급 | 선별 | 최종 원문 | 공식 대체 경로 결과 | 오류 |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |",
  ];
  const finalLinks = new Set(final.flatMap((item) => item.links.map(({ url }) => url)));
  for (const result of results) {
    const state = result.errors.length ? (result.raw || result.backfill ? "부분 실패" : "실패") : (result.raw || result.backfill ? "성공" : "정상 0건");
    const alternatives = result.errors.length ? result.fallback.map((id) => {
      const route = results.find((candidate) => candidate.id === id);
      return route ? `${id} ${route.items.length}건${route.errors.length ? " (오류 있음)" : ""}` : id;
    }).join(", ") : "";
    const publishedRows = result.items.filter((item) => finalLinks.has(item.url)).length;
    lines.push(`| ${result.id} | ${state} | ${result.raw} | ${result.checked} | ${result.backfill} | ${result.items.length} | ${publishedRows} | ${alternatives} | ${tableCell(result.errors.join("; "))} |`);
  }
  lines.push("", "| 관심 사업 | 담당기관 | 확인 출처 | 이번 실행 발견 | 보존 포함 단계 |", "| --- | --- | --- | --- | --- |");
  for (const program of programs) {
    const found = results
      .filter((result) => result.items.some((item) => item.gov?.programIds?.includes(program.id)))
      .map((result) => result.id);
    const stages = new Set(final.filter((item) => item.gov?.programIds?.includes(program.id)).map((item) => governmentStages[item.gov!.stage]));
    lines.push(`| ${program.name}${program.related ? " (연계)" : ""} | ${program.agency} | ${program.sources.join(", ")} | ${found.join(", ") || "미발견"} | ${[...stages].join(", ") || "없음"} |`);
  }
  lines.push("", `원시 ${results.reduce((count, result) => count + result.raw, 0)}건 · 정부 항목 최종 ${final.length}건`, "");
  const undetected = programs.filter((program) => !program.related &&
    !results.some((result) => result.items.some((item) => item.gov?.programIds?.includes(program.id))));
  lines.push(`이번 실행 미발견 ${undetected.length}건 · ${undetected.map((program) => program.name).join(", ") || "없음"}`, "");
  const summary = lines.join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

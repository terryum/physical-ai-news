import * as cheerio from "cheerio";
import type { Cheerio, CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";
import { classifyGovernmentTitle, type GovernmentStage, type GovernmentSession } from "../../src/data/government";
import type { ItemLink } from "../../src/data/types";
import type { RawItem } from "../types";

const DATE = String.raw`(20\d{2})\s*[.\-/년]?\s*(\d{1,2})\s*[.\-/월]?\s*(\d{1,2})(?!\d)\s*[.일]?\s*(?:\(\s*[월화수목금토일](?:요일)?\s*\))?`;
const CLOCK = String.raw`(?:\s*(오전|오후)?\s*(\d{1,2})\s*(?::\s*(\d{2})(?::\d{2})?|시(?:\s*(\d{1,2})분)?))?`;
const PERIOD = new RegExp(`${DATE}${CLOCK}\\s*(?:부터\\s*|[~～〜∼–—]\\s*|\\s+-\\s+)${DATE}${CLOCK}`);
const DAY = new RegExp(DATE);

function dateParts(parts: string[]): string | undefined {
  const [year, month, day, meridiem, hour, minute, koreanMinute] = parts;
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const calendar = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(+calendar) || calendar.toISOString().slice(0, 10) !== date) return;
  if (!hour) return date;
  const h = meridiem ? Number(hour) % 12 + (meridiem === "오후" ? 12 : 0) : Number(hour);
  const m = Number(minute ?? koreanMinute ?? 0);
  if (h > 24 || m > 59 || (h === 24 && m !== 0)) return;
  return `${date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+09:00`;
}

export function parsePeriod(text: string): { opensAt?: string; deadlineAt?: string } {
  const match = text.replace(/[‘’'](\d{2})(?=\s*[.년])/g, "20$1").match(PERIOD);
  if (!match) return {};
  return { opensAt: dateParts(match.slice(1, 8)), deadlineAt: dateParts(match.slice(8, 15)) };
}

function day(text: string) {
  const match = text.match(DAY);
  if (match) return dateParts(match.slice(1, 4));
  const english = text.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, 20\d{2}\b/);
  const timestamp = english ? Date.parse(`${english[0]} UTC`) : NaN;
  if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString().slice(0, 10);
}

export function absoluteLink(value: string | undefined, base: string): string | undefined {
  if (!value || /^[#?]?$/.test(value)) return;
  try {
    const url = new URL(value, base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    url.pathname = url.pathname.replace(/;jsessionid=[^/]+/gi, "");
    url.hash = "";
    return url.href;
  } catch {
    return;
  }
}

export function linkWith(base: string, path: string, params: Record<string, string>) {
  const url = new URL(path, base);
  url.search = new URLSearchParams(params).toString();
  return url.href;
}

function clean(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

function labeled($: CheerioAPI, scope: Cheerio<AnyNode>, label: RegExp): string {
  for (const el of scope.find("th,dt,.label,.s_title,li > em,li > strong,span > em,[data-title]").toArray()) {
    const node = $(el);
    const attribute = node.attr("data-title");
    if (label.test(clean(attribute ?? node.text()).replace(/[:：]$/, "").trim())) {
      const value = clean(attribute ? node.text() : node.next().text() || node.parent().clone().children().first().remove().end().text());
      if (value && !value.includes("담당부서,등록일")) return value;
    }
  }
  return "";
}

export interface Board {
  id: string;
  sourceId?: string;
  agency: string;
  url: string;
  row?: string;
  anchor?: string;
  listTitle?: string;
  listTitleAttribute?: string;
  detailTitle?: string;
  detailBody?: string;
  detailDate?: string;
  detailOnly?: boolean;
  stage?: GovernmentStage;
  pageParam?: string;
  query?: Record<string, string>;
  fallback?: string[];
  encoding?: string;
  seed?: string[];
}

function titleStage(board: Board, title: string, context = ""): GovernmentStage {
  if (board.stage === "policy") return "policy";
  const kind = classifyGovernmentTitle(title);
  if (kind) return kind;
  if (/공청회/.test(context)) return "event";
  if (/수요조사/.test(context)) return "survey";
  return board.stage ?? "policy";
}

function detailLink(board: Board, anchor: Cheerio<AnyNode>, row: Cheerio<AnyNode>, base: string) {
  const script = ["data-onclick", "data-href", "onclick", "href"].map((key) => anchor.attr(key)).join(" ") +
    " " + (row.attr("onclick") ?? "");
  const args = [...script.matchAll(/['"]([\w/-]+)['"]/g)].map((match) => match[1]);
  if (board.id.startsWith("mss") && /doBbsFView/.test(script) && args.length >= 4) {
    return linkWith(base, "View.do", { bcIdx: args[1], cbIdx: args[0], parentSeq: args[3] });
  }
  if ((board.sourceId ?? board.id) === "srome" && /f_detail/.test(script) && args.length >= 2) {
    return linkWith(base, "retrieveTaskAnncmInfoView.do", { prgmId: "XPG201040000", ancmId: args[0], bsnsYy: args[1] });
  }
  if (((board.sourceId ?? board.id) === "srome_demand" || board.id === "keit_itech") && args[0] && /\bf_|fn|javascript/.test(script) && /^\d{6}$/.test(args[0])) {
    return linkWith("https://srome.keit.re.kr", "/srome/biz/perform/opnnPrpsl/retrieveRndPlnnDtlView.do", {
      prgmId: "XPG201010000", sbjtPlnnAncmId: args[0],
    });
  }
  if ((board.sourceId ?? board.id) === "iris" && /f_bsnsAncm(?:List|BtinSituList)Form_view/.test(script) && args[0]) {
    const params: Record<string, string> = { ancmId: args[0] };
    if (/^20\d{2}$/.test(args[1] ?? "") && /^S\d+$/.test(args[2] ?? "") && /^\d+$/.test(args[3] ?? "")) {
      params.bsnsYyDetail = args[1];
      params.sorgnBsnsCd = args[2];
      params.bsnsAncmSn = args[3];
    }
    return linkWith(base, "retrieveBsnsAncmView.do", params);
  }
  if (board.id === "ntis" && /fn_view/.test(script) && /^\d+$/.test(args[0] ?? "")) {
    return linkWith(base, "view.do", { roRndUid: args[0] });
  }
  if (board.id === "kiat_business" && /^[\da-z]{20,}$/i.test(args[0] ?? "")) {
    return linkWith(base, "boardContentsView.do", { board_id: "90", contents_id: args[0] });
  }
  if (board.id.startsWith("smart_factory") && args.length >= 3 &&
      /noticeMatterDetail/.test(script) && /^\d{8}$/.test(args[0])) {
    return linkWith(base, "/usr/np/nm/ma/noticeMatterDetail", {
      bbsCd: args[0], bbsSn: args[1], bizClsfCd: args[2],
    });
  }
  if (board.id === "kiria" && /^IBUS_\d+$/.test(args[0] ?? "")) {
    return linkWith(base, "portalInfoBusinessWrite.do", { mode: "update", ibusCode: args[0] });
  }
  if (board.id === "kiria_noti" && /^NOTI_\d+$/.test(args[0] ?? "")) {
    return linkWith(base, "portalInfoNotiDetail.do", { notiSeq: args[0] });
  }
  const url = absoluteLink(anchor.attr("href"), base);
  if (!url) return;
  const parsed = new URL(url);
  if (board.sourceId === "kiro" || board.id === "kiro") {
    const bidx = parsed.searchParams.get("bidx");
    if (!bidx) return;
    return linkWith(base, parsed.pathname, { bidx, bgbn: parsed.searchParams.get("bgbn") || "R",
      gbn: parsed.searchParams.get("gbn") || (board.id === "kiro_notice" ? "R01" : "R11") });
  }
  if (board.id.startsWith("korea_robot_assoc")) parsed.searchParams.delete("rt_url");
  if (board.id === "bizinfo_public" && parsed.searchParams.has("pblancId")) {
    return linkWith(base, "/sii/siia/selectSIIA200Detail.do", { pblancId: parsed.searchParams.get("pblancId")! });
  }
  if (board.id === "bizinfo_event" && parsed.searchParams.has("eventInfoId")) {
    return linkWith(base, "/sie/siea/selectSIEA430Detail.do", { eventInfoId: parsed.searchParams.get("eventInfoId")! });
  }
  if (board.id === "khidi" && parsed.searchParams.has("linkId")) {
    return linkWith(base, "/board/view", { linkId: parsed.searchParams.get("linkId")!, menuId: "MENU01108" });
  }
  if (parsed.hostname.endsWith("motir.go.kr") && /\/view$/.test(parsed.pathname)) return parsed.origin + parsed.pathname;
  return parsed.href;
}

const EMPTY = /데이터가\s*존재하지\s*않습니다|등록된\s*(?:게시물|공고|자료|데이터|내용|내역|글)(?:이|가)?\s*없|검색\s*(?:된\s*)?(?:결과|데이터)(?:가|이)?\s*없|조회된\s*(?:결과|정보|게시물)(?:가|이)?\s*없|(?:총|전체|검색결과)\s*0\s*건/;
const APP_PERIOD = /^(?:(?:온라인|의견|참가)\s*)?(?:접수|신청|응모|수렴)\s*(?:기간|일시|일정)(?:\s*\/\s*상태)?$/;
const POSTED = /^(?:공고일(?:자)?|등록일(?:자)?|작성일(?:자)?|게시일(?:자)?)$/;
const REVISED = /정정|변경\s*공고|공고\s*변경|기간\s*연장|연장\s*공고|공고\s*연장|공고\s*취소|취소\s*공고|공고\s*철회/;
const CANCELLED = /(?:공고|모집|사업)\s*(?:취소|철회)|(?:취소|철회)\s*공고/;

export function parseBoard(html: string, board: Board, base = board.url): RawItem[] {
  const $ = cheerio.load(html);
  const items: RawItem[] = [];
  const inlineDates = new Map<string, string>();
  if (board.id === "msit") {
    const markup = $("script").map((_, el) => $(el).html()).get().join("\n");
    for (const match of markup.matchAll(/^\s*\$\('#td_'\+'REG_DT'\+'_(\d+)'\)\.html\('([^']+)'\)/gm)) {
      inlineDates.set(match[1], match[2]);
    }
  }
  $(board.row ?? "tbody tr").each((_, rowEl) => {
    const row = $(rowEl);
    const anchor = row.find(board.anchor ?? "a").first();
    const title = clean((board.id.startsWith("mss") ? row.attr("title") : undefined) ||
      (board.listTitleAttribute && anchor.attr(board.listTitleAttribute)?.replace(/\s*상세 내용$/, "")) ||
      (board.listTitle && row.find(board.listTitle).first().text()) || anchor.find(".title").first().text() || anchor.text());
    const url = detailLink(board, anchor, row, base);
    if (!title || !url || url === base) return;
    const cells = row.children("td").map((_, el) => clean($(el).text())).get();
    const content = clean(row.text());
    const agency = labeled($, row, /^(?:소관부처|중앙행정기관|부처명?|소관부처·지자체)$/) || clean(row.find(".inst_title").text()).split(" > ")[0] || board.agency;
    const separatePeriod = board.id === "ntis" ? [row.find('[data-title="접수일"]').text(), row.find('[data-title="마감일"]').text()] :
      board.id === "nrf_preview" ? cells.slice(3, 5) : [];
    const { opensAt, deadlineAt } = parsePeriod(separatePeriod.length ? separatePeriod.join(" ~ ") :
      labeled($, row, APP_PERIOD) || cells.find((cell) => PERIOD.test(cell)) || content);
    const dateId = row.find("[id^=td_REG_DT_]").attr("id")?.replace("td_REG_DT_", "") ?? "";
    const publishedAt = day(labeled($, row, POSTED) || inlineDates.get(dateId) ||
      (separatePeriod.length ? "" : cells.filter((cell) => !PERIOD.test(cell) && DAY.test(cell)).at(-1)) || "");
    const ir = (board.sourceId ?? board.id) === "iris" ? new URL(url).searchParams : undefined;
    const irisCallId = ir?.get("sorgnBsnsCd") ? `${ir.get("sorgnBsnsCd")}/${ir.get("bsnsAncmSn")}` : undefined;
    items.push({
      sourceId: board.sourceId ?? board.id, title, url, publishedAt, deadlineAt,
      description: clean(row.find(".bluebox, .program, .rfp, .etc_info").text()) || undefined,
      gov: { stage: titleStage(board, title, board.id === "keit_itech" ? cells[2] : ""), agency, opensAt,
        noticeNumber: noticeNumber(`공고번호 ${labeled($, row, /^공고번호$/)}`), subcallId: irisCallId,
        cancelled: CANCELLED.test(title) || /^(?:취소|철회)$/.test(row.find(".badge").first().text().trim()),
        revision: REVISED.test(title) },
    });
  });
  const pageText = clean($("body").clone().find("[v-if],script,template").remove().end().text());
  if (items.length === 0 && !EMPTY.test(pageText)) throw new Error("공고 목록 구조를 확인할 수 없음");
  return items;
}

export function noticeNumber(text: string) {
  const institutionNumber = text.match(/\b[A-Z]{2,10}(?:-[A-Z]{2,10})?-20\d{2}-\d{1,6}\b/);
  if (institutionNumber) return institutionNumber[0];
  const number = text.match(/(?:공고[\s_]*(?:번호[\s_:]*)?|제[\s_]*)[\s_]*(20\d{2}\s*[-–]\s*\d{1,6})\s*호?/);
  return number?.[1].replace(/[\s–]/g, (char) => char === "–" ? "-" : "");
}

function eventSessions(text: string, start?: string, end?: string): GovernmentSession[] {
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean);
  const regions = lines.find((line) => line.startsWith("개최지역"))?.replace(/^개최지역[:：]?\s*/, "").split(/\s*[·ㆍ,]\s*/);
  const dates = lines.map((line) => [...line.matchAll(/(\d{1,2})\.\s*(\d{1,2})\.\s*\(\s*[월화수목금토일]\s*\)/g)])
    .find((matches) => regions && regions.length > 1 && matches.length === regions.length);
  const hours = lines.find((line) => /행사\s*(?:일시|일정)/.test(line))?.match(/(\d{1,2}:\d{2})\s*[~～–-]\s*(\d{1,2}:\d{2})/);
  if (start && dates && regions) {
    return dates.flatMap((match, index) => {
      const year = Number(start.slice(0, 4)) + Number(Number(match[1]) < Number(start.slice(5, 7)));
      const date = day(`${year}-${match[1]}-${match[2]}`);
      return date ? [{ date, location: regions[index], startsAt: hours ? `${date}T${hours[1].padStart(5, "0")}:00+09:00` : undefined,
        endsAt: hours ? `${date}T${hours[2].padStart(5, "0")}:00+09:00` : undefined }] : [];
    });
  }
  if (start && (!end || end === start)) return [{ date: start, startsAt: hours ? `${start}T${hours[1].padStart(5, "0")}:00+09:00` : undefined }];
  return [];
}

export function parseDetail(html: string, board: Board, item: RawItem, attachmentText = ""): RawItem {
  const $ = cheerio.load(html);
  const heading = $(board.detailTitle ?? "article h1, .board-head h3, .board-view h3").first().clone();
  heading.find(".badge").remove();
  const detailTitle = clean(heading.text()) ||
    ((board.sourceId ?? board.id) === "iris" ? labeled($, $(".tstyle_view"), /^공고명$/) :
      board.id === "kiria" ? labeled($, $("#contents"), /^제목$/) : "");
  if (board.detailTitle && !detailTitle) throw new Error("상세 제목을 확인할 수 없음");
  const title = detailTitle || item.title;
  const publishedMeta = $("meta[property='article:published_time']").attr("content") ?? "";
  const scope = board.detailBody ? $(board.detailBody).first() : $("main, #content, #contents, article").first();
  const body = scope.length ? scope : $("body");
  const scopeText = clean(body.clone().find("script,style,nav,header,footer").remove().end().text());
  const embeddedMarkup = body.find("script").toArray().map((el) => $(el).html() ?? "")
    .flatMap((script) => [...script.matchAll(/getTextContent\('([^']+)'\)/g)].map((match) => match[1]));
  const embeddedText = embeddedMarkup.map((markup) => cheerio.load(cheerio.load(markup).text()).text()).join(" ");
  const searchableBody = `${scopeText} ${clean(embeddedText)}`;
  if (!title || (!scopeText && !attachmentText)) throw new Error("공고 상세 구조를 확인할 수 없음");
  const periodText = labeled($, body, APP_PERIOD);
  const periodFromText = (text: string) => {
    const label = /(?:신청|접수|모집)\s*(?:·\s*접수\s*)?(?:기간|일시|일정)\s*[:：]?\s*(.{0,155})/g;
    let first: ReturnType<typeof parsePeriod> = {};
    for (const match of text.matchAll(label)) {
      const period = parsePeriod(match[1]);
      if (!period.deadlineAt) continue;
      if (!first.deadlineAt) first = period;
      if (period.deadlineAt.includes("T") && period.deadlineAt.startsWith((first.deadlineAt ?? "").slice(0, 10))) return period;
    }
    return first;
  };
  const period = parsePeriod(periodText);
  const fromBody = periodFromText(searchableBody);
  const fromAttachment = periodFromText(clean(attachmentText));
  const eligibility = labeled($, body, /^(?:지원|신청|참여|공모)\s*(?:자격|대상)$|^지원대상\s*구분$/) ||
    clean(body.find("p").filter((_, el) => /^☞\s*(?:국내|중소|중견)/.test(clean($(el).text()))).first().text()).replace(/^☞\s*/, "") ||
    clean(attachmentText.match(/(?:신청|지원)\s*대상\s*[:：]\s*([^\n]+)/)?.[1] ??
      "").trim();
  const links: ItemLink[] = [...(item.extraLinks ?? [])];
  body.find("a[href]").each((_, el) => {
    const a = $(el);
    const url = absoluteLink(a.attr("href"), item.url);
    if (url && /신청(?:\s*하기|\s*사이트|\s*바로가기)|접수(?:\s*하기|\s*바로가기)|^온라인\s*신청$/.test(clean(a.text() || a.attr("title") || a.find("img").attr("alt") || ""))) {
      links.push({ url, label: "신청", kind: "apply" });
    }
  });
  for (const match of attachmentText.matchAll(/(?:신청|접수)\s*방법\s*[:：]?[^\n]{0,120}\((https?:\/\/[^)\s]+|(?:www\.)?smart-factory\.kr)\)/g)) {
    const uri = match[1].startsWith("http") ? match[1] : "https://www.smart-factory.kr/";
    const url = absoluteLink(uri, item.url);
    if (url) links.push({ url, label: "신청", kind: "apply" });
  }
  const stage = titleStage(board, title);
  const eventPeriodText = labeled($, body, /^(?:(?:행사|개최|설명회)\s*(?:일시|일정|기간|일자)|날짜)$/) ||
    body.find("p").map((_, element) => clean($(element).text())).get().find((line) =>
      /^(?:[ㅇ○◦]\s*)?(?:(?:행사|개최|설명회)\s*)?(?:일시|일정|기간|일자)\s*[:：]/.test(line)) ||
    attachmentText.split(/\r?\n/).find((line) => /(?:행사|개최|설명회)\s*(?:일시|일정|기간|일자)/.test(line)) || "";
  const eventPeriod = parsePeriod(eventPeriodText);
  const eventStart = (eventPeriod.opensAt ?? day(eventPeriodText))?.slice(0, 10);
  const abbreviatedEnd = eventPeriodText.match(/[~～]\s*(\d{1,2})\s*[.월]\s*(\d{1,2})\s*[.일]/);
  const eventEnd = eventPeriod.deadlineAt?.slice(0, 10) || (eventStart && abbreviatedEnd ?
    day(`${Number(eventStart.slice(0, 4)) + Number(Number(abbreviatedEnd[1]) < Number(eventStart.slice(5, 7)))}-${abbreviatedEnd[1]}-${abbreviatedEnd[2]}`) : undefined);
  const sessions = stage === "event" ? eventSessions(attachmentText || scope.text(), eventStart, eventEnd) : [];
  const openEndedRegistration = stage === "event" ? day(periodText || searchableBody.match(/(?:참가\s*)?(?:신청|접수)\s*기간\s*[:：]?\s*([^~～]{1,45})[~～]/)?.[1] || "") : undefined;
  const eventRegistration = stage === "event" ? (period.opensAt ?? openEndedRegistration) : undefined;
  const evidence = [eligibility, ...`${scope.text()}\n${attachmentText}`.split(/\r?\n/).map(clean).filter((line) =>
    line.length <= 320 && /중견기업|공동연구개발기관|주관연구개발기관|수요기업|수요기관|현물|지원금|정부지원연구개발비|연구시설[·ㆍ‧ ]*장비|공동활용/.test(line))];
  const budget = stage === "policy" ? title.match(/(?:(\d[\d,]*)\s*조\s*)?(\d[\d,]*)\s*억\s*원/) : undefined;
  const budgetKrwOk = budget ? Number((budget[1] ?? "0").replaceAll(",", "")) * 10000 + Number(budget[2].replaceAll(",", "")) : item.budgetKrwOk;
  const budgetBasis = stage === "policy" ? (
    /예산.{0,70}확정|확정.{0,25}예산/.test(title) ? "확정 예산" :
      /정부안|예산안|기금운용계획안/.test(title) ? "정부안" :
        /다년도|총사업비|사업기간.{0,40}총액/.test(title) ? "다년도 총액" : undefined
  ) : undefined;
  if (!item.gov) throw new Error("공고 단계 없음");
  const bestDate = (dates: (string | undefined)[]) => {
    const first = dates.find(Boolean);
    return first?.length === 10 ? dates.find((date) => date?.length && date.length > 10 && date.startsWith(first)) ?? first : first;
  };
  return {
    ...item, title, budgetKrwOk,
    publishedAt: day(labeled($, body, POSTED) || $(board.detailDate ?? ".top_info li").first().text() || publishedMeta) ?? item.publishedAt ??
      (board.id === "nrf_preview" ? (period.opensAt ?? fromBody.opensAt)?.slice(0, 10) : undefined),
    deadlineAt: stage === "event" ? period.deadlineAt : bestDate([period.deadlineAt, fromBody.deadlineAt, fromAttachment.deadlineAt, item.deadlineAt]),
    description: [item.description, searchableBody, clean(attachmentText)].filter(Boolean).join(" "),
    extraLinks: links,
    gov: {
      ...item.gov,
      stage: board.stage === "policy" ? "policy" : classifyGovernmentTitle(title) ?? item.gov.stage,
      agency: labeled($, body, /^(?:소관부처(?:·지자체)?|중앙행정기관|부처)$/) || item.gov.agency,
      opensAt: stage === "event" ? eventRegistration : bestDate([period.opensAt, fromBody.opensAt, fromAttachment.opensAt, item.gov.opensAt]),
      sessions: sessions.length ? sessions : item.gov.sessions,
      eventStartsOn: stage === "event" ? eventStart : undefined,
      eventEndsOn: stage === "event" ? eventEnd : undefined,
      noticeNumber: noticeNumber(`공고번호 ${labeled($, body, /^공고번호$/)}`) ?? noticeNumber(scopeText) ?? noticeNumber(attachmentText) ?? item.gov.noticeNumber,
      eligibility: eligibility || item.gov.eligibility,
      eligibilityEvidence: [...new Set(evidence.filter(Boolean))].slice(0, 12),
      budgetBasis: budgetBasis ?? item.gov.budgetBasis,
      cancelled: item.gov.cancelled || CANCELLED.test(title) || /^(?:공고\s*)?(?:취소|철회)$/.test(labeled($, body, /^(?:공고|접수)\s*상태$/)),
      revision: item.gov.revision || REVISED.test(title),
    },
  };
}

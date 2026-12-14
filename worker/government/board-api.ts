import * as cheerio from "cheerio";
import { classifyGovernmentTitle } from "../../src/data/government";
import type { RawItem } from "../types";
import { linkWith, noticeNumber, parseDetail, parsePeriod, type Board } from "./parse";

type Row = Record<string, unknown>;
type Post = (url: string, data: Row, headers?: Record<string, string>) => Promise<Row>;

function value(row: Row, key: string) {
  const entry = row[key];
  return typeof entry === "string" || typeof entry === "number" ? String(entry) : "";
}

function record(data: unknown): Row {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("공개 API 응답 구조 오류");
  return data as Row;
}

function records(data: unknown): Row[] {
  if (!Array.isArray(data)) throw new Error("공개 API 목록 구조 오류");
  return data.map(record);
}

export function usesBoardApi(board: Board) {
  return board.id.startsWith("smart_factory") || board.id === "iitp";
}

const SMART_CALLS = "/usr/bg/ba/ma/bsnsPbanc/";
const SMART_EVENTS = "/usr/np/nm/ma/";
const IITP = "/board-svc/api/bbs/A/";

function smartPost(board: Board, post: Post, route: string, params: Row) {
  return post(new URL(route, board.url).href, params, { reactDivision: "ReactDivision" });
}

function clean(value: string) {
  return cheerio.load(value).text().trim();
}

function required(row: Row, key: string) {
  const field = value(row, key);
  if (!field) throw new Error(`공개 API 필수 필드 누락 (${key})`);
  return field;
}

export async function boardApiPage(board: Board, page: number, post: Post) {
  const sourceId = board.sourceId ?? board.id;
  if (board.id === "iitp") {
    const response = await post(new URL(IITP + "list.do", board.url).href, {
      cms_menu_seq: 37, cpage: page, rows: 15, keyword: "", condition: "", sort: "latest",
    });
    if (response.result !== "SUCCESS") throw new Error("IITP 목록 응답 오류");
    const rows = page === 1 ? [...records(response.list), ...records(response.notice_list ?? [])] : records(response.list);
    const items: RawItem[] = rows.map((row) => {
      const title = clean(required(row, "title"));
      return {
        sourceId, title, publishedAt: value(row, "reg_dt"),
        url: linkWith(board.url, "view.do", { article_seq: required(row, "article_seq") }),
        gov: { stage: classifyGovernmentTitle(title, "policy")!, agency: board.agency },
      };
    });
    return { items, total: Number(record(response.pagination).totalpage) };
  }

  if (board.id === "smart_factory_event") {
    const response = await smartPost(board, post, SMART_EVENTS + "getList.do", {
      bbsCd: "00000002", currentPage: page, srcOption: "bdTitle", srcWrd: "", srcBizClsfCd: "",
    });
    const items: RawItem[] = records(response.resultMap ?? (response.resultCount === 0 ? [] : undefined)).map((row) => {
      const title = clean(required(row, "bbsTtl"));
      return {
        sourceId, title, publishedAt: value(row, "regDt"),
        url: linkWith(board.url, SMART_EVENTS + "noticeMatterDetail", {
          bbsCd: required(row, "bbsCd"), bbsSn: required(row, "bbsSn"), bizClsfCd: required(row, "bizClsfCd"),
        }),
        gov: { stage: classifyGovernmentTitle(title, "policy")!, agency: board.agency },
      };
    });
    return { items, total: Number(record(response.paginationInfo).totalPageCount) };
  }

  const response = await smartPost(board, post, SMART_CALLS + "selectBsnsPbancPage.do", {
    key: "list", currentPage: page, rcptStts: board.query?.rcptStts ?? "ING", ordrSe: "REG",
  });
  if (response.key !== "list") throw new Error("스마트공장 사업공고 목록 응답 오류");
  const items: RawItem[] = records(response.pbancList).map((row) => {
    const title = clean(value(row, "dtlPbancNm") || required(row, "pbancNm"));
    const { opensAt, deadlineAt } = parsePeriod(value(row, "rcptYmdDa2001") || value(row, "rcptYmdDa2002"));
    return {
      sourceId, title, publishedAt: value(row, "pbancYmd"), description: value(row, "bizClsfYrNm"), deadlineAt,
      url: linkWith(board.url, "/usr/bg/ba/ma/bsnsPbancDtl", {
        pbancId: required(row, "pbancId"), pbancSn: required(row, "pbancSn"),
      }),
      gov: { stage: classifyGovernmentTitle(title, "recruitment")!, agency: board.agency, opensAt,
        noticeNumber: noticeNumber(value(row, "pbancNo")) },
    };
  });
  return { items, total: Number(record(response.paginationInfo).totalPageCount) };
}

export async function boardApiDetail(board: Board, item: RawItem, post: Post): Promise<RawItem> {
  const params = Object.fromEntries(new URL(item.url).searchParams);
  let detail: Row;
  let heading: string;
  let body: string;
  let date: string;
  let number = item.gov?.noticeNumber;
  if (board.id === "iitp") {
    const response = await post(new URL(IITP + "view.do", board.url).href, {
      cms_menu_seq: 37, article_seq: params.article_seq, sort: "latest", cpage: 1, rows: 15, keyword: "", condition: "",
    });
    if (response.result !== "SUCCESS") throw new Error("IITP 상세 응답 오류");
    detail = record(record(response.data).view);
    heading = required(detail, "title");
    body = value(detail, "conts") || value(detail, "content");
    date = value(detail, "reg_dt");
  } else if (board.id === "smart_factory_event") {
    const response = await smartPost(board, post, SMART_EVENTS + "getView.do", params);
    detail = record(response.resultMap);
    heading = required(detail, "bbsTtl");
    body = value(detail, "bbsCn") || value(detail, "bbsTextCn");
    date = value(detail, "regDt");
  } else {
    const response = await smartPost(board, post, SMART_CALLS + "selectBsnsPbancDtlPage.do", { key: "info", ...params });
    if (response.key !== "info") throw new Error("스마트공장 사업공고 상세 응답 오류");
    detail = record(response.pbancInfo);
    heading = value(detail, "dtlPbancNm") || required(detail, "pbancNm");
    body = value(detail, "pbancCn");
    date = value(detail, "pbancYmd");
    number = noticeNumber(value(detail, "pbancNo")) ?? number;
  }
  const $ = cheerio.load("<main><h1></h1><section></section></main>");
  $("h1").text(clean(heading));
  $("section").html(body);
  if (!item.gov) throw new Error("공고 단계 없음");
  const parsed = parseDetail($.html(), { ...board, detailTitle: "h1", detailBody: "main" }, {
    ...item, title: clean(heading), publishedAt: date || item.publishedAt,
    gov: { ...item.gov, noticeNumber: number },
  });
  return parsed;
}

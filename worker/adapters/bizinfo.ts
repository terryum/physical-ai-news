import * as cheerio from "cheerio";
import { classifyGovernmentTitle } from "../../src/data/government";
import { absoluteLink, noticeNumber, parsePeriod } from "../government/parse";
import type { RawItem } from "../types";

export function parseBizinfo(xml: string, base: string): RawItem[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  if (!$("rss > channel").length || $("error, returnReasonCode").length) {
    throw new Error("기업마당 API 응답 형식 또는 인증 오류");
  }
  return $("channel > item").toArray().map((el) => {
    const field = (selectors: string) => $(el).children(selectors).first().text().trim();
    const title = field("pblancNm") || field("title");
    const url = absoluteLink(field("pblancUrl") || field("link"), base);
    if (!title || !url) throw new Error("기업마당 API 공고 링크 또는 제목 누락");
    const { opensAt, deadlineAt } = parsePeriod(field("reqstBeginEndDe") || field("reqstDt"));
    const description = cheerio.load(field("bsnsSumryCn") || field("description")).text();
    const application = absoluteLink(field("rceptEngnHmpgUrl"), base);
    const published = field("creatPnttm") || field("pubDate");
    return {
      sourceId: "bizinfo", title, url, description, deadlineAt,
      publishedAt: parsePeriod(`${published} ~ ${published}`).opensAt ?? (published || undefined),
      gov: {
        stage: classifyGovernmentTitle(title, "recruitment")!,
        agency: field("jrsdInsttNm") || field("author"),
        noticeNumber: noticeNumber(field("fileNm") + " " + description),
        opensAt,
        eligibility: field("trgetNm") || undefined,
      },
      extraLinks: application ? [{ label: "신청", kind: "apply", url: application }] : [],
    };
  });
}

export async function fetchBizinfo(base: string, read: (url: string) => Promise<string>,
  onFailure: (keyword: string, error: unknown) => void) {
  const credential = process.env.BIZINFO_API_KEY;
  if (!credential) throw new Error("BIZINFO_API_KEY 미설정");
  const keywords = ["스마트공장", "제조", "피지컬AI", "로봇", "화장품", "AI"];
  const requests = await Promise.allSettled(keywords.map(async (keyword) => {
    const url = new URL(base);
    url.search = new URLSearchParams({ crtfcKey: credential, dataType: "rss", searchCnt: "100", hashtags: keyword }).toString();
    return parseBizinfo(await read(url.href), base);
  }));
  return requests.flatMap((result, index) => {
    if (result.status === "fulfilled") return result.value;
    onFailure(keywords[index], result.reason);
    return [];
  });
}

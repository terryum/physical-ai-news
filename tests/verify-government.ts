import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { governmentStatus, hasApplicationDeadline } from "../src/data/government";
import type { Item } from "../src/data/types";
import { parseBizinfo } from "../worker/adapters/bizinfo";
import { boardApiDetail, boardApiPage } from "../worker/government/board-api";
import { collectBoard, governmentConfig, reportGovernment } from "../worker/government/collect";
import { mergeGovernment } from "../worker/government/merge";
import { buildGovernmentAlerts } from "../worker/government/alerts";
import { parseBoard, parseDetail } from "../worker/government/parse";
import type { RawItem } from "../worker/types";

const { boards } = governmentConfig();
const board = (id: string) => boards.find((entry) => entry.id === id)!;
const fixture = (name: string) => readFileSync(join(__dirname, "fixtures/government", name), "utf8");
const now = Date.parse("2026-12-03T12:00:00+09:00");

function item(raw: RawItem, id = raw.sourceId): Item {
  return {
    id, sourceName: raw.sourceId, itemType: "gov", title: raw.title, publishedAt: raw.publishedAt ?? "",
    deadlineAt: raw.deadlineAt, gov: raw.gov, budgetKrwOk: raw.budgetKrwOk,
    priority: "P1", tier: "T1", score: 25, matchedKeywords: [], matchedCompanies: [],
    read: false, starred: false, links: [{ url: raw.url, kind: "canonical", label: "원문" }, ...(raw.extraLinks ?? [])],
  };
}

function ministry() {
  const config = board("mss");
  const [row] = parseBoard(fixture("mss.html"), config);
  return item(parseDetail(fixture("mss-detail.html"), config, row,
    "□ 신청 기간 : ’26. 12. 7.(월) – ’27. 1. 6.(수) 17:00까지"));
}

test("SROME task and survey rows keep separate routes, dates and times", () => {
  const [task, next] = parseBoard(fixture("srome-task.html"), board("srome"));
  assert.match(task.url, /retrieveTaskAnncmInfoView\.do\?.*ancmId=I24578.*bsnsYy=2026/);
  assert.equal(task.deadlineAt, undefined);
  assert.equal(next.deadlineAt, "2026-10-26T18:00:00+09:00");
  const [survey] = parseBoard(fixture("srome-demand.html"), board("srome_demand"));
  assert.match(survey.url, /retrieveRndPlnnDtlView\.do\?.*sbjtPlnnAncmId=001026/);
  assert.equal(survey.publishedAt, "2026-11-13");
  assert.equal(governmentStatus(item(survey), now), "closed");
  assert.equal(hasApplicationDeadline(item(survey)), false);
});

test("official recruitment, Smart Factory and Bizinfo merge into one notice with exact KST boundaries", async () => {
  const official = ministry();
  assert.match(official.links[0].url, /View\.do\?bcIdx=1072666&cbIdx=310/);
  assert.equal(official.gov?.noticeNumber, "2026-637");
  assert.equal(official.deadlineAt, "2027-01-06T17:00:00+09:00");
  const [mirror] = parseBizinfo(fixture("bizinfo.xml"), board("bizinfo").url);
  const config = board("smart_factory");
  const { items: [listed] } = await boardApiPage(config, 1, async (url, params) => {
    assert.match(url, /selectBsnsPbancPage\.do$/);
    assert.equal(params.rcptStts, "ING");
    return JSON.parse(fixture("smart-factory.json"));
  });
  assert.match(listed.url, /bsnsPbancDtl\?pbancId=2027-U-0001&pbancSn=0/);
  const detailed = await boardApiDetail(config, listed, async (url, params) => {
    assert.match(url, /selectBsnsPbancDtlPage\.do$/);
    assert.equal(params.key, "info");
    return { key: "info", pbancInfo: { pbancNm: listed.title, pbancNo: "공고 제2026-637호",
      pbancCn: "<p>신청기간 2026.12.07 ~ 2027.01.06</p>" } };
  });
  const [merged, ...rest] = mergeGovernment([{ ...item(mirror), starred: true }], [official, item(detailed)], now);
  assert.equal(rest.length, 0);
  assert.equal(merged.id, official.id);
  assert.equal(merged.gov?.eligibility, "국내 중소·중견 제조기업");
  assert.equal(merged.gov?.opensAt, "2026-12-07T09:00:00+09:00");
  assert.equal(merged.deadlineAt, "2027-01-06T17:00:00+09:00");
  assert.equal(merged.starred, true);
  assert.ok(merged.previousIds?.includes("bizinfo"));
  assert.ok(merged.links.some(({ kind, url }) => kind === "apply" && url.includes("smart-factory.kr")));
  assert.ok(merged.links.some(({ kind, url }) => kind === "mirror" && url.includes("bizinfo.go.kr")));
  assert.equal(governmentStatus(merged, Date.parse("2026-12-07T08:59:59+09:00")), "upcoming");
  assert.equal(governmentStatus(merged, Date.parse("2026-12-07T09:00:00+09:00")), "open");
  assert.equal(governmentStatus(merged, Date.parse("2027-01-06T16:59:59+09:00")), "open");
  assert.equal(governmentStatus(merged, Date.parse("2027-01-06T17:00:00+09:00")), "closed");
});

test("a correction updates the deadline and aliases, and a cancellation leaves the deadline list", () => {
  const original = { ...ministry(), read: true };
  const correction = parseDetail(
    '<div class="board_view"><h4 id="sj">[정정] 2027년 스마트공장 구축지원사업 모집공고</h4><p>신청기간: 2026.12.07 ~ 2027.01.13 17:00</p></div>',
    board("mss"),
    { sourceId: "mss", url: "https://www.mss.go.kr/site/smba/ex/bbs/View.do?bcIdx=1072999&cbIdx=310",
      title: "", publishedAt: "2026-12-02", gov: { stage: "recruitment", agency: "중소벤처기업부" } },
  );
  const [amended] = mergeGovernment([original], [item(correction, "mss-amended")], now);
  assert.equal(amended.deadlineAt, "2027-01-13T17:00:00+09:00");
  assert.equal(amended.read, true);
  assert.ok(amended.previousIds?.includes(original.id));
  const [stillAmended] = mergeGovernment([amended], [ministry()], now);
  assert.equal(stillAmended.id, amended.id);
  const [cancelled] = mergeGovernment([amended], [{ ...amended, publishedAt: "2026-12-03",
    gov: { ...amended.gov!, cancelled: true } }], now);
  assert.equal(governmentStatus(cancelled, now), "cancelled");
  assert.equal(hasApplicationDeadline(cancelled), false);
});

test("budget basis is preserved and a survey with the same number remains separate", () => {
  const config = board("motie_policy");
  const budget = parseDetail(
    '<div class="board-detail"><div class="detail-tit">2027년 산업부 예산 13조 4,281억원 확정</div><ul><li><em>등록일</em><span>2026-12-03</span></li></ul></div>',
    config, { sourceId: config.id, url: config.seed![0], title: "", gov: { stage: "policy" } },
  );
  assert.equal(budget.gov?.budgetBasis, "확정 예산");
  assert.equal(budget.budgetKrwOk, 134281);
  assert.equal(hasApplicationDeadline(item(budget)), false);
  const official = ministry();
  const survey: Item = { ...official, id: "survey", gov: { ...official.gov!, stage: "survey" } };
  assert.equal(mergeGovernment([], [official, survey, item(budget)], now).length, 3);
});

test("a board timeout and a confirmed empty board have distinct results and preserve the last active notice", async (t) => {
  const config = { id: "fixture", agency: "중소벤처기업부", url: "https://government.example/board", fallback: ["fixture-alt"] };
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException("The request timed out", "TimeoutError");
  });
  const failed = await collectBoard(config, [], now, 1, [], false);
  assert.match(failed.errors[0], /타임아웃/);
  fetch.mock.mockImplementation(async () => new Response("<p>조회된 게시물이 없습니다.</p>"));
  const empty = await collectBoard({ ...config, id: "fixture-alt" }, [], now, 1, [], false);
  assert.deepEqual(empty.errors, []);
  assert.deepEqual(empty.items, []);
  const previous = { ...ministry(), publishedAt: "2026-07-01" };
  assert.equal(mergeGovernment([previous], failed.items.map((raw) => item(raw)), now)[0].id, previous.id);
  const log = t.mock.method(console, "log", () => {});
  reportGovernment([failed, empty], [], [previous]);
  assert.match(String(log.mock.calls[0].arguments[0]), /fixture \| 실패 .*fixture-alt 0건/);
  assert.match(String(log.mock.calls[0].arguments[0]), /fixture-alt \| 정상 0건/);
  assert.throws(() => parseBoard("<p>Service temporarily unavailable</p>", config), /목록 구조/);
});


test("IRIS stops at the last page reported by the listing", async (t) => {
  const config = board("iris");
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("retrieveBsnsAncmView.do")) return new Response(
      '<div class="tstyle_view"><ul><li><strong>공고명</strong><span>제조로봇 지원사업 모집</span></li></ul></div>',
    );
    assert.ok(!url.includes("pageIndex"));
    return new Response(`
      <span class="current_page">현재 페이지 <strong>1</strong>/1</span>
      <ul class="dbody"><li><strong class="title"><a href="" onclick="f_bsnsAncmListForm_view('024977'); return false;">
      제조로봇 지원사업 모집</a></strong></li></ul>
    `);
  });
  const result = await collectBoard(config, [], now, 3, [], false);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].url, "https://www.iris.go.kr/contents/retrieveBsnsAncmView.do?ancmId=024977");
  assert.deepEqual(result.errors, []);
});

test("NTIS detail links retain the announcement ID and separate date fields", () => {
  const [row] = parseBoard(`<table><tbody><tr><td data-title="공고명">
    <a href="/rndgate/eg/un/ra/view.do" onclick="fn_view('1284845'); return false;">연구실 로봇 도입 모집</a></td>
    <td data-title="부처명">과학기술정보통신부</td><td data-title="접수일">2026.12.07</td>
    <td data-title="마감일">2027.01.05</td></tr></tbody></table>`, board("ntis"));
  assert.match(row.url, /view\.do\?roRndUid=1284845$/);
  assert.equal(row.gov?.opensAt, "2026-12-07");
  assert.equal(row.deadlineAt, "2027-01-05");
  assert.equal(row.publishedAt, undefined);
});

test("IRIS announcements sharing one umbrella title remain separate", () => {
  const rows = parseBoard(`<ul class="dbody">${["S051721", "S051715"].map((id) => `<li>
    <a onclick="f_bsnsAncmListForm_view('025097','2027','${id}','1','22','2026/12/07','2027/01/05');">
    로봇 실증 연구개발사업 모집 공고</a></li>`).join("")}</ul>`, board("iris"));
  assert.notEqual(rows[0].url, rows[1].url);
  assert.equal(mergeGovernment([], rows.map((row) => item(row, row.url)), now).length, 2);
});

test("KIRIA and ministry copies of 2026-662 merge and preserve the exact PDF deadline", () => {
  const official = item(parseDetail(`<div class="board_view"><h3 id="sj">2027년도 로봇활용 제조혁신 지원사업 공고</h3>
    <table><tr><th>공고번호</th><td>제2026-662호</td></tr><tr><th>신청기간</th><td>2026-12-11 ~ 2027-01-21</td></tr></table></div>`,
  board("mss"), { sourceId: "mss", url: board("mss").seed![1], title: "", publishedAt: "2026-12-11",
    gov: { stage: "recruitment", agency: "중소벤처기업부" } },
  "◦ (신청기간) ’26. 12. 11.(금) ~ ’27. 1. 21.(목) 17시까지"));
  const [row] = parseBoard(`<table><tbody><tr><td><a href="javascript:fn_update('IBUS_000000000001277')">2027년도 로봇활용 제조혁신 지원사업 공고</a></td>
    <td>2026-12-11 ~ 2027-01-21</td><td>2026-12-11</td></tr></tbody></table>`, board("kiria"));
  assert.match(row.url, /portalInfoBusinessWrite\.do\?mode=update&ibusCode=IBUS_000000000001277$/);
  assert.equal(official.deadlineAt, "2027-01-21T17:00:00+09:00");
  const merged = mergeGovernment([item(row)], [official], now);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].gov?.noticeNumber, "2026-662");
  assert.equal(merged[0].sourceName, "mss");
});

test("briefing dates and new or revised deadlines create stable alert events", () => {
  const config = board("bizinfo_event");
  const raw = parseDetail(`<div class="support_project_detail"><h2 class="title">로봇활용 제조혁신 지원사업 지역별 설명회 개최 안내</h2>
    <dl><dt>행사기간</dt><dd>2026-12-14 ~ 2026-12-18</dd><dt>신청기간</dt><dd>2026.11.30. ~ 선착순</dd></dl></div>`,
  config, { sourceId: config.id, title: "", url: config.seed![0], gov: { stage: "event", topics: ["factory"] } },
  "행사일시 2026. 12. 14.(월) ~12. 18.(금), 14:00 ~ 16:00\n개최지역 대구· 안산· 부산· 대전· 광주\n12. 14.(월)  12. 15.(화)  12. 16.(수)  12. 17.(목)  12. 18.(금)");
  assert.equal(raw.gov?.opensAt, "2026-11-30");
  assert.deepEqual(raw.gov?.sessions?.map((session) => session.location), ["대구", "안산", "부산", "대전", "광주"]);
  const event = item(raw);
  const call = ministry();
  call.gov!.topics = ["factory"];
  const job = { ...call, id: "job", title: "제조 AX 담당 공모 직위 최종 합격자 공고" };
  const first = buildGovernmentAlerts([], [event, call, job], [], now);
  assert.equal(first.alerts.filter(({ kind }) => kind === "briefing").length, 5);
  assert.equal(first.alerts.filter(({ kind }) => kind === "new").length, 1);
  const again = buildGovernmentAlerts([event, call], [event, call], [], now + 1000, first);
  assert.deepEqual(again.alerts.map(({ id }) => id), first.alerts.map(({ id }) => id));
  const revised = { ...call, deadlineAt: "2027-01-10T17:00:00+09:00" };
  const next = buildGovernmentAlerts([event, call], [event, revised], [], now + 2000, again);
  assert.equal(next.alerts.find(({ kind }) => kind === "changed")?.previousDeadlineAt, call.deadlineAt);
  const cancelled = { ...revised, gov: { ...revised.gov!, cancelled: true } };
  const last = buildGovernmentAlerts([revised], [cancelled], [], now + 3000, next);
  assert.deepEqual(last.alerts.map(({ kind }) => kind), ["cancelled"]);
});

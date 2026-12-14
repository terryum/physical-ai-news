import { classifyGovernmentTitle, koreaTimestamp, normalizeGovernmentSearch } from "../../src/data/government";
import type { Item, ItemLink } from "../../src/data/types";

const RETENTION = 90 * 86400000;

function unique(values: string[]) {
  return [...new Set(values)];
}

function officialUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return value; }
  url.hostname = url.hostname.replace(/^www\./, "");
  url.hash = "";
  url.pathname = url.pathname.replace(/;jsessionid=[^/]+/gi, "");
  for (const key of ["pageIndex", "cpage", "rows", "curPage", "pageNum", "no1", "mno", "parentSeq", "target", "detailDDay", "chngRcveDeFrom", "chngRcveDeTo", "rt_url"]) {
    url.searchParams.delete(key);
  }
  const bizinfoId = url.searchParams.get("pblancId");
  if (url.hostname === "bizinfo.go.kr" && bizinfoId) return `bizinfo:${bizinfoId}`;
  if (url.hostname === "kiria.org") {
    const code = url.searchParams.get("ibusCode") ?? url.searchParams.get("busiSeq");
    if (code) return `kiria:${code}`;
  }
  const task = url.searchParams.get("taskAnncmSeq") ?? url.searchParams.get("ancmId");
  if (url.hostname === "srome.keit.re.kr" && task) return `srome:${task}`;
  const irisId = url.searchParams.get("ancmId");
  if (url.hostname === "iris.go.kr" && irisId) {
    return `iris:${irisId}:${url.searchParams.get("bsnsAncmSn") ?? ""}:${url.searchParams.get("sorgnBsnsCd") ?? ""}`;
  }
  url.searchParams.sort();
  return url.href.replace(/^https?:/, "");
}

function agency(item: Item) {
  const name = item.gov?.agency ?? item.sourceName;
  const groups: Record<string, RegExp> = {
    mss: /중소벤처기업부|^mss$|^smart_factory/,
    motie: /산업통상(?:자원)?부|^motie/,
    keit: /한국산업기술기획평가원|^srome|^keit/,
    msit: /과학기술정보통신부|^msit$/,
    kiria: /한국로봇산업진흥원|^kiria/,
    welfare: /보건복지부/,
  };
  return Object.entries(groups).find(([, pattern]) => pattern.test(name))?.[0] ?? normalizeGovernmentSearch(name);
}

function stage(item: Item) {
  return item.gov?.stage ?? classifyGovernmentTitle(item.title);
}

function title(item: Item) {
  return normalizeGovernmentSearch(item.title
    .replace(/^[[(【](?:정정|수정|변경|연장|취소|철회)[^\])】]*[\])】]\s*/, "")
    .replace(/[[(【](?:기간\s*)?(?:정정|수정|변경|연장|취소|철회)(?:\s*공고)?[\])】]/g, "")
    .replace(/(모집|공고)\s*(?:기간\s*)?(?:정정|수정|변경|연장|취소|철회)(?:\s*공고)?$/, "$1")
    .replace(/(변경|정정|연장|취소|철회)\s*공고$/, "공고")
    .replace(/(20\d{2})년도/g, "$1년"));
}

function periodKey(value: string | undefined) {
  if (!value) return "";
  const timestamp = koreaTimestamp(value);
  return Number.isFinite(timestamp) ? new Date(timestamp + 9 * 3600000).toISOString().slice(0, 10) : "";
}

function sameNotice(a: Item, b: Item) {
  // Number and URL comparisons still respect the distinction between a survey and a call.
  if (a.id === b.id || a.previousIds?.includes(b.id) || b.previousIds?.includes(a.id)) return true;
  if (stage(a) && stage(b) && stage(a) !== stage(b)) return false;
  if (a.gov?.rfpId !== b.gov?.rfpId) return false;
  if (a.gov?.subcallId !== b.gov?.subcallId && (a.gov?.subcallId || b.gov?.subcallId)) return false;
  const urls = new Set(a.links.filter(({ kind }) => kind === "canonical" || kind === "mirror").map(({ url }) => officialUrl(url)));
  if (b.links.some(({ kind, url }) => (kind === "canonical" || kind === "mirror") && urls.has(officialUrl(url)))) return true;
  const agencyA = agency(a);
  const agencyB = agency(b);
  if (agencyA === agencyB && a.gov?.noticeNumber && a.gov.noticeNumber === b.gov?.noticeNumber) {
    // IRIS can list several individual calls under the same umbrella notice number.
    if (a.sourceName !== "iris" && b.sourceName !== "iris") return true;
    if (title(a) === title(b)) return true;
  }
  if (stage(a) === "event" && stage(b) === "event") {
    const eventTitle = (item: Item) => normalizeGovernmentSearch(item.title
      .replace(/^\[[^\]]+\]\s*/, "").replace(/^20\d{2}년도?\s*/, "").replace(/\(\s*\d{1,2}\.\s*\d{1,2}\.[^)]*\)$/, ""));
    const firstDay = a.gov?.eventStartsOn ?? a.gov?.sessions?.[0]?.date;
    const otherDay = b.gov?.eventStartsOn ?? b.gov?.sessions?.[0]?.date;
    return eventTitle(a) === eventTitle(b) && (Boolean(firstDay && firstDay === otherDay) ||
      Math.abs(timestamp(a) - timestamp(b)) <= 14 * 86400000 ||
      Boolean(a.gov?.sessions?.some(({ date }) => b.gov?.sessions?.some((session) => session.date === date))));
  }
  if (title(a) !== title(b)) return false;
  const robotProgram = /로봇활용제조혁신지원사업/.test(title(a));
  const robotAgency = (item: Item) => /^(?:mss|kiria|bizinfo|smart_factory|korea_robot_assoc)/.test(item.sourceName);
  if (agencyA !== agencyB && !(robotProgram && robotAgency(a) && robotAgency(b))) return false;
  const startsA = periodKey(a.gov?.opensAt);
  const startsB = periodKey(b.gov?.opensAt);
  const endsA = periodKey(a.deadlineAt);
  const endsB = periodKey(b.deadlineAt);
  if (startsA && startsA === startsB && endsA && endsA === endsB) return true;
  // Legacy records only carried the closing date. Revisions may explicitly change it.
  if ((a.gov?.revision || b.gov?.revision) && /20\d{2}/.test(a.title)) return true;
  return Boolean(endsA && endsA === endsB && (!startsA || !startsB) &&
    periodKey(a.publishedAt) === periodKey(b.publishedAt));
}

function authority(item: Item) {
  if (item.sourceName === "mss") return 4;
  if (["bizinfo", "bizinfo_event", "iris", "ntis"].includes(item.sourceName)) return 1;
  if (item.sourceName === "smart_factory") return 2;
  return 3;
}

function timestamp(item: Item) {
  return koreaTimestamp(item.publishedAt) || 0;
}

function mergedLinks(primary: Item, sources: Item[]): ItemLink[] {
  const links = new Map<string, ItemLink>();
  for (const item of [primary, ...sources]) {
    for (const input of item.links) {
      let link = input;
      const oldKiria = input.url.match(/^https?:\/\/(?:www\.)?kiria\.org\/portal\/info\/portalInfoBusinessDetail\.do\?busiSeq=(IBUS_\d+)$/);
      if (oldKiria) link = { ...input, url: `https://www.kiria.org/portal/info/portalInfoBusinessWrite.do?mode=update&ibusCode=${oldKiria[1]}` };
      const key = `${link.kind === "apply" ? "apply" : "notice"}:${officialUrl(link.url)}`;
      if (links.has(key)) continue;
      links.set(key, link.kind === "canonical" && item !== primary
        ? { ...link, kind: "mirror", label: item.sourceName === "bizinfo" ? "기업마당" : item.sourceName === "smart_factory" ? "스마트공장 사업관리시스템" : "공식 대체 원문" }
        : link);
    }
  }
  return [...links.values()];
}

type RecordVersion = { item: Item; existing: boolean };

function mergeVersions(versions: RecordVersion[]): Item {
  const order = (a: RecordVersion, b: RecordVersion) =>
    Number(Boolean(b.item.gov?.revision)) - Number(Boolean(a.item.gov?.revision)) ||
    authority(b.item) - authority(a.item) ||
    (a.item.sourceName === b.item.sourceName ? Number(a.existing) - Number(b.existing) : 0) ||
    timestamp(b.item) - timestamp(a.item);
  const sorted = [...versions].sort(order);
  const activeEvent = stage(sorted[0].item) === "event";
  const start = activeEvent ? sorted.flatMap(({ item }) => item.gov?.opensAt ?? []).sort()[0] :
    sorted.find(({ item }) => item.gov?.opensAt)?.item.gov?.opensAt;
  const refinedStart = start?.length === 10 ? sorted.find(({ item }) =>
    item.gov?.opensAt?.includes("T") && periodKey(item.gov.opensAt) === start)?.item.gov?.opensAt : undefined;
  const preciseDeadline = sorted.find(({ item }) => item.deadlineAt)?.item;
  const knownDeadline = activeEvent ? sorted.find(({ item, existing }) => !existing && item.deadlineAt)?.item.deadlineAt :
    preciseDeadline?.deadlineAt;
  const refinedDeadline = knownDeadline?.length === 10
    ? sorted.find(({ item }) => item.deadlineAt?.includes("T") &&
      periodKey(item.deadlineAt) === knownDeadline)?.item.deadlineAt
    : undefined;
  const primary = sorted[0].item;
  const firstMetadata = sorted.find(({ item }) => item.gov)?.item.gov;
  const publishedAt = timestamp(primary) ? primary.publishedAt : (sorted.find(({ item }) => timestamp(item))?.item.publishedAt ?? primary.publishedAt);
  const all = sorted.map(({ item }) => item);
  const sessions = all.find((item) => item.gov?.sessions?.length)?.gov?.sessions;
  const priorities = ["P0", "P1", "P2"] as const;
  return {
    ...primary,
    publishedAt,
    deadlineAt: refinedDeadline ?? knownDeadline,
    priority: priorities.find((priority) => all.some((item) => item.priority === priority)) ?? primary.priority,
    gov: firstMetadata ? {
      ...firstMetadata,
      agency: firstMetadata.agency ?? all.find((item) => item.gov?.agency)?.gov?.agency,
      opensAt: refinedStart ?? start,
      eligibility: all.find((item) => item.gov?.eligibility && !/\s(?:및|또는)\s*$/.test(item.gov.eligibility))?.gov?.eligibility,
      noticeNumber: all.find((item) => item.gov?.noticeNumber)?.gov?.noticeNumber,
      budgetBasis: all.find((item) => item.gov?.budgetBasis)?.gov?.budgetBasis,
      programIds: unique(all.flatMap((item) => item.gov?.programIds ?? [])),
      sessions,
      eventStartsOn: all.find((item) => item.gov?.eventStartsOn)?.gov?.eventStartsOn ?? sessions?.[0]?.date,
      eventEndsOn: all.find((item) => item.gov?.eventEndsOn)?.gov?.eventEndsOn ?? sessions?.at(-1)?.date,
      topics: [...new Set(all.flatMap((item) => item.gov?.topics ?? []))],
      eligibilityEvidence: unique(all.flatMap((item) => item.gov?.eligibilityEvidence ?? [])).slice(0, 12),
    } : undefined,
    links: mergedLinks(primary, all),
    previousIds: unique(all.flatMap((item) => [item.id, ...(item.previousIds ?? [])])).filter((id) => id !== primary.id),
    matchedKeywords: unique(all.flatMap((item) => item.matchedKeywords)),
    budgetKrwOk: all.find((item) => item.budgetKrwOk)?.budgetKrwOk,
    read: all.some((item) => item.read),
    starred: all.some((item) => item.starred),
  };
}

export function mergeGovernment(existing: Item[], incoming: Item[], now: number): Item[] {
  const groups: RecordVersion[][] = [];
  for (const entry of [
    ...existing.map((item) => ({ item, existing: true })),
    ...incoming.map((item) => ({ item, existing: false })),
  ]) {
    const matches = groups.filter((group) => group.some(({ item }) => sameNotice(item, entry.item)));
    if (!matches.length) {
      groups.push([entry]);
      continue;
    }
    matches[0].push(entry);
    for (const group of matches.slice(1)) {
      matches[0].push(...group);
      groups.splice(groups.indexOf(group), 1);
    }
  }
  return groups.flatMap((group) => {
    const item = mergeVersions(group);
    return group.some(({ existing }) => !existing) ||
      koreaTimestamp(item.deadlineAt, true) >= now ||
      timestamp(item) >= now - RETENTION || item.gov?.sessions?.some(({ date }) => koreaTimestamp(date, true) >= now) ||
      item.read || item.starred || item.gov?.revision
      ? [item] : [];
  }).sort((a, b) => b.score - a.score || timestamp(b) - timestamp(a) || a.id.localeCompare(b.id));
}

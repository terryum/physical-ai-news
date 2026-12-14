import type { Item } from "./types";

export const governmentStages = {
  recruitment: "모집 공고",
  survey: "수요조사",
  preview: "사전예고",
  event: "설명회·공청회",
  policy: "예산·정책",
} as const;

export type GovernmentStage = keyof typeof governmentStages;

export const governmentTopics = {
  factory: "공장 로봇·제조 AX",
  laboratory: "연구실 자동화",
  roboticsResearch: "로봇·피지컬 AI R&D",
} as const;

export type GovernmentTopic = keyof typeof governmentTopics;

export interface GovernmentSession {
  date: string;
  location?: string;
  startsAt?: string;
  endsAt?: string;
}

export interface GovernmentNotice {
  stage: GovernmentStage;
  agency?: string;
  noticeNumber?: string;
  opensAt?: string;
  eligibility?: string;
  eligibilityEvidence?: string[];
  topics?: GovernmentTopic[];
  sessions?: GovernmentSession[];
  eventStartsOn?: string;
  eventEndsOn?: string;
  rfpId?: string;
  subcallId?: string;
  budgetBasis?: string;
  cancelled?: boolean;
  revision?: boolean;
  programIds?: string[];
}

export function classifyGovernmentTitle(title: string, fallback?: GovernmentStage): GovernmentStage | undefined {
  if (/(?:선정|평가|심사)\s*결과|지원\s*실적|선정\s*명단/.test(title)) return "policy";
  if (/설명회|공청회|간담회|웨비나|세미나|학술대회|워크숍|포럼/.test(title)) return "event";
  if (/수요\s*조사|수요\s*발굴/.test(title)) return "survey";
  if (/사전\s*(?:예고|공고|안내|공시)|공고\s*예정|공모\s*예고|통합\s*공고|의견\s*(?:수렴|접수)|과제\s*기획/.test(title)) return "preview";
  if (/예산|정책\s*발표|시행\s*계획\s*발표|추진\s*전략/.test(title)) return "policy";
  if (/모집|신규\s*지원|신청\s*공고|선정\s*계획|제안\s*요청|과제\s*(?:공고|공모)|참여\s*기업|입주\s*기업|사업\s*공고|지원\s*대상|지원\s*공고|공모/.test(title)) return "recruitment";
  return fallback;
}

export function koreaTimestamp(value: string | undefined, endOfDay = false): number {
  if (!value) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return Date.parse(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00"}+09:00`);
  }
  return Date.parse(value);
}

export function governmentStatus(item: Item, now: number): "open" | "upcoming" | "closed" | "cancelled" | undefined {
  if (item.gov?.cancelled) return "cancelled";
  if (now >= koreaTimestamp(item.deadlineAt, true)) return "closed";
  if (now < koreaTimestamp(item.gov?.opensAt)) return "upcoming";
  if (item.gov?.opensAt || item.deadlineAt) return "open";
  return item.status;
}

export function hasApplicationDeadline(item: Item): boolean {
  return item.itemType === "gov" &&
    (item.gov?.stage ?? classifyGovernmentTitle(item.title)) === "recruitment" &&
    !item.gov?.cancelled && Number.isFinite(koreaTimestamp(item.deadlineAt, true));
}

export function normalizeGovernmentSearch(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

const koreaDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
});
const koreaTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function formatGovernmentDate(value: string): string {
  const timestamp = koreaTimestamp(value);
  if (!Number.isFinite(timestamp)) return value;
  const day = koreaDate.format(timestamp).replaceAll("-", ".");
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? day : `${day} ${koreaTime.format(timestamp)} KST`;
}

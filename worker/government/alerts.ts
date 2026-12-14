import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { koreaTimestamp, normalizeGovernmentSearch, type GovernmentTopic } from "../../src/data/government";
import type { Item, ItemLink } from "../../src/data/types";
import type { BoardResult } from "./collect";

const DAY = 86_400_000;
const kstDate = (value: number) => new Date(value + 9 * 3_600_000).toISOString().slice(0, 10);

export interface GovernmentAlert {
  id: string;
  noticeId: string;
  kind: "new" | "preview" | "changed" | "cancelled" | "registration" | "briefing";
  title: string;
  occurredAt: string;
  publishedAt?: string;
  dueDate?: string;
  deadlineAt?: string;
  previousDeadlineAt?: string;
  noticeNumber?: string;
  location?: string;
  startsAt?: string;
  topics: GovernmentTopic[];
  eligibility?: string;
  evidence?: string[];
  links: ItemLink[];
}

interface AlertFeed {
  version: 1;
  generatedAt: string;
  sources: { id: string; status: "ok" | "empty" | "degraded" | "failed" }[];
  identities: Record<string, string>;
  alerts: GovernmentAlert[];
}

const ADMINISTRATIVE = /채용|공모\s*직위|합격자|서류전형|면접시험|(?:선정|심사|평가)\s*결과|수상기업|입찰|위탁운용사|행정\s*예고|멘토단|수준확인|정책자금\s*융자|공급기업(?:관|\s*pool)|통합\s*공고/i;
const DIRECT_SUPPORT = /로봇활용제조혁신|제조로봇|로봇자동화|공정자동화|로봇도입|로봇실증|지능형로봇|협동로봇|휴머노이드|스마트공장구축|스마트공장보급|자율제조|피지컬ai|physicalai|자율실험|실험실자동화|연구실자동화|labautomation|바이오파운드리/iu;
const DEVELOPMENT_CALL = /신규(?:지원)?(?:대상)?과제|기술개발|연구개발|rfp|실증/iu;

function alertCandidate(item: Item) {
  const gov = item.gov;
  if (!gov || (gov.topics?.length ?? 0) === 0 || ADMINISTRATIVE.test(item.title)) return false;
  const text = normalizeGovernmentSearch(item.title);
  if (gov.stage === "event") return /설명회|공청회/.test(text) &&
    (DIRECT_SUPPORT.test(text) || Boolean(gov.programIds?.length));
  if (DIRECT_SUPPORT.test(text)) return true;
  return DEVELOPMENT_CALL.test(text) && Boolean(item.deadlineAt) && (
    gov.topics?.includes("laboratory") ||
    gov.topics?.includes("roboticsResearch") && /로봇|휴머노이드|기계장비/.test(text) ||
    Boolean(gov.rfpId && gov.programIds?.length)
  );
}

export function buildGovernmentAlerts(previous: Item[], current: Item[], boards: BoardResult[], now: number, feed?: AlertFeed): AlertFeed {
  const generatedAt = new Date(now).toISOString();
  const today = kstDate(now);
  const previousById = new Map(previous.map((item) => [item.id, item]));
  const identities: Record<string, string> = {};
  const currentByNotice = new Map(current.filter(alertCandidate).map((item) => [
    [item.id, ...(item.previousIds ?? [])].map((id) => feed?.identities[id]).find(Boolean) ?? item.id,
    item,
  ]));
  const alerts = new Map((feed?.alerts ?? []).filter((event) => !event.dueDate &&
    (currentByNotice.has(event.noticeId) || event.kind === "cancelled" && !ADMINISTRATIVE.test(event.title)) &&
    koreaTimestamp(event.occurredAt) >= now - 30 * DAY &&
    (event.kind === "cancelled" || !event.deadlineAt || koreaTimestamp(event.deadlineAt, true) >= now))
    .map((event) => [event.id, event]));

  for (const item of current) {
    const gov = item.gov;
    if (!gov || !alertCandidate(item)) continue;
    const aliases = [item.id, ...(item.previousIds ?? [])];
    const old = aliases.map((id) => previousById.get(id)).find(Boolean);
    const noticeId = aliases.map((id) => feed?.identities[id]).find(Boolean) ?? old?.id ?? item.id;
    for (const id of aliases) identities[id] = noticeId;
    const relevantLinks = item.links.filter(({ kind }) => kind === "canonical" || kind === "apply");
    const emit = (kind: GovernmentAlert["kind"], key: string, fields: Partial<GovernmentAlert> = {}) => {
      const id = createHash("sha256").update(`${noticeId}:${kind}:${key}`).digest("hex").slice(0, 20);
      if (alerts.has(id)) return;
      alerts.set(id, { id, noticeId, kind, title: item.title, occurredAt: generatedAt, publishedAt: item.publishedAt, deadlineAt: item.deadlineAt,
        noticeNumber: gov.noticeNumber, topics: gov.topics ?? [], eligibility: gov.eligibility?.slice(0, 500),
        evidence: gov.eligibilityEvidence?.slice(0, 8), links: relevantLinks, ...fields });
    };
    if (gov.cancelled) {
      for (const [id, event] of alerts) {
        if (event.noticeId === noticeId && event.kind !== "cancelled") alerts.delete(id);
      }
      if (old && !old.gov?.cancelled) emit("cancelled", `${item.id}:${item.publishedAt}:${generatedAt}`);
      continue;
    }
    if (gov.stage === "event") {
      if (!/설명회|공청회/.test(item.title)) continue;
      const registrationTimestamp = koreaTimestamp(gov.opensAt);
      const registration = Number.isFinite(registrationTimestamp) ? kstDate(registrationTimestamp) : "";
      if (registration && registration >= today) emit("registration", registration, { dueDate: registration });
      for (const session of gov.sessions ?? []) {
        if (session.date < today || (session.startsAt && koreaTimestamp(session.startsAt) <= now) ||
          (session.endsAt && koreaTimestamp(session.endsAt) <= now)) continue;
        emit("briefing", `${session.date}:${session.location ?? ""}:${session.startsAt ?? ""}`, {
          dueDate: session.date, location: session.location, startsAt: session.startsAt, deadlineAt: undefined,
        });
      }
      continue;
    }
    if (gov.stage !== "recruitment" && gov.stage !== "preview" && gov.stage !== "survey") continue;
    const deadline = koreaTimestamp(item.deadlineAt, true);
    if (Number.isFinite(deadline) && deadline <= now) continue;
    if (gov.stage !== "recruitment" && !item.deadlineAt) continue;
    const firstTracked = !old?.gov?.topics?.length && !feed?.identities[noticeId];
    const recent = koreaTimestamp(item.publishedAt) >= now - 7 * DAY;
    if ((!old && (feed || recent || deadline > now)) || (firstTracked && recent) ||
      (!feed && gov.noticeNumber === "2026-662")) {
      emit(gov.stage === "recruitment" ? "new" : "preview", "first");
    } else if (old && feed && (old.deadlineAt !== item.deadlineAt && item.deadlineAt ||
      gov.eligibility && old.gov?.eligibility && gov.eligibility !== old.gov.eligibility)) {
      for (const [id, event] of alerts) {
        if (event.noticeId === noticeId && ["changed", "new", "preview"].includes(event.kind)) alerts.delete(id);
      }
      emit("changed", generatedAt, { previousDeadlineAt: old.deadlineAt });
    }
  }

  return {
    version: 1, generatedAt, identities,
    sources: boards.map(({ id, raw, backfill, errors }) => ({
      id, status: errors.length ? (raw || backfill ? "degraded" : "failed") : (raw || backfill ? "ok" : "empty"),
    })),
    alerts: [...alerts.values()].sort((a, b) => (a.dueDate ?? today).localeCompare(b.dueDate ?? today) ||
      b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id)),
  };
}

export function writeGovernmentAlerts(path: string, previous: Item[], current: Item[], boards: BoardResult[], now: number) {
  let feed: AlertFeed | undefined;
  try {
    feed = JSON.parse(readFileSync(path, "utf8")) as AlertFeed;
    if (feed.version !== 1 || !Array.isArray(feed.alerts) || !feed.identities) throw new Error("정부사업 알림 데이터 형식 오류");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(buildGovernmentAlerts(previous, current, boards, now, feed), null, 2) + "\n");
  renameSync(temp, path);
}

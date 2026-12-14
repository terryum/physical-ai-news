"use client";

import type { Item } from "@/data/types";
import { TrendingThumb } from "@/components/trending-thumb";
import { classifyGovernmentTitle, formatGovernmentDate, governmentStages, governmentStatus } from "@/data/government";

const priorityLabel: Record<string, string> = {
  P0: "필독",
  P1: "참고",
  P2: "관찰",
};

const tierLabel: Record<string, string> = {
  T0: "피지컬AI",
  T1: "스마트제조",
  T2: "ODM경쟁사",
  T3: "브랜드사",
};

const statusLabel: Record<string, string> = {
  open: "접수 중",
  upcoming: "접수 예정",
  closed: "마감",
  cancelled: "취소",
};

interface ItemRowProps {
  item: Item;
  onToggleRead: (id: string) => void;
  onToggleStar: (id: string) => void;
  trendingLang?: "ko" | "en";
  now: number;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

export function ItemRow({ item, onToggleRead, onToggleStar, trendingLang = "ko", now }: ItemRowProps) {
  const canonicalUrl = item.links.find(({ kind }) => kind === "canonical")?.url ?? item.links[0]?.url ?? "#";
  const isGov = item.itemType === "gov";
  const isTrending = item.itemType === "trending";
  const stage = isGov ? item.gov?.stage ?? classifyGovernmentTitle(item.title) : undefined;
  const status = stage === "recruitment" || stage === "survey" ? governmentStatus(item, now) : undefined;
  const typeLabel = stage ? governmentStages[stage] : isGov ? "정부 소식" : isTrending ? "트렌딩" : "뉴스";
  const displayTitle =
    isTrending && trendingLang === "ko" && item.titleKo ? item.titleKo : item.title;

  const isP0 = item.priority === "P0";

  return (
    <div
      className={`group rounded-lg border border-line-default p-3 transition-colors hover:border-accent/40 ${
        item.read ? "opacity-60" : ""
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="flex flex-col items-center gap-1.5 pt-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onToggleRead(item.id)}
            className={`h-2.5 w-2.5 rounded-full border transition-colors ${
              item.read
                ? "border-line-strong"
                : "bg-accent border-accent"
            }`}
            title={item.read ? "읽음" : "안읽음"}
            aria-label={item.read ? "읽음 표시 해제" : "읽음 표시"}
          />
          <button
            type="button"
            onClick={() => onToggleStar(item.id)}
            className={`text-sm leading-none transition-colors ${
              item.starred ? "text-accent" : "text-text-muted hover:text-accent"
            }`}
            title={item.starred ? "별표 해제" : "별표"}
            aria-label={item.starred ? "별표 해제" : "별표"}
          >
            {item.starred ? "★" : "☆"}
          </button>
        </div>

        {isTrending && (
          <TrendingThumb
            thumbnailUrl={item.thumbnailUrl}
            sourceName={item.sourceName}
            alt={displayTitle}
          />
        )}

        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-[10px] font-medium uppercase tracking-wide text-text-muted shrink-0">
              {typeLabel}
            </span>
            {isP0 && (
              <span className="text-[10px] font-semibold uppercase tracking-wide text-accent shrink-0">
                필독
              </span>
            )}
            <a
              href={canonicalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-text-primary group-hover:text-accent leading-snug transition-colors"
            >
              {displayTitle}
            </a>
          </div>
          {isTrending && trendingLang === "ko" && item.titleKo && (
            <div className="mt-0.5 text-[11px] text-text-muted truncate" title={item.title}>
              {item.title}
            </div>
          )}

          <div className="mt-1.5 flex items-center gap-x-3 gap-y-1 flex-wrap text-xs text-text-muted">
            <span>{priorityLabel[item.priority] ?? item.priority}</span>
            <span>·</span>
            <span>{tierLabel[item.tier] ?? item.tier}</span>
            <span>·</span>
            <span>{item.gov?.agency ?? item.sourceName}</span>
            {item.publishedAt && <span>게시 {isGov ? formatGovernmentDate(item.publishedAt.slice(0, 10)) : formatDate(item.publishedAt)}</span>}
            {item.gov?.noticeNumber && <span>공고번호 {item.gov.noticeNumber}</span>}
            {item.gov?.rfpId && <span>RFP {item.gov.rfpId}</span>}

            {isTrending && item.points ? <span>▲ {item.points}</span> : null}
            {isTrending && item.commentCount ? <span>💬 {item.commentCount}</span> : null}

            {(stage === "recruitment" || stage === "survey" || stage === "preview") && item.deadlineAt && (
              <span>
                {item.gov?.opensAt
                  ? `접수 ${formatGovernmentDate(item.gov.opensAt)} ~ ${formatGovernmentDate(item.deadlineAt)}`
                  : `마감 ${formatGovernmentDate(item.deadlineAt)}`}
              </span>
            )}
            {status && <span className="font-semibold text-text-secondary">{statusLabel[status]}</span>}
            {(item.gov?.budgetBasis || item.budgetKrwOk) && (
              <span>{[item.gov?.budgetBasis, item.budgetKrwOk ? `${item.budgetKrwOk.toLocaleString("ko-KR")}억원` : ""].filter(Boolean).join(" · ")}</span>
            )}
            {item.matchedCompanies.map((c) => (
              <span key={c} className="text-accent">
                #{c}
              </span>
            ))}
          </div>

          {item.gov?.eligibility && (
            <p className="mt-1 text-xs text-text-secondary">지원 대상 {item.gov.eligibility}</p>
          )}
          {stage === "event" && item.gov?.opensAt && (
            <p className="mt-1 text-xs text-text-secondary">참가 신청 시작 {formatGovernmentDate(item.gov.opensAt)}</p>
          )}
          {stage === "event" && Boolean(item.gov?.sessions?.length) && (
            <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-secondary">
              {item.gov?.sessions?.map((session) => (
                <li key={`${session.date}:${session.location}:${session.startsAt}`}>
                  {formatGovernmentDate(session.startsAt ?? session.date)} {session.location}
                </li>
              ))}
            </ul>
          )}
          {isGov && item.links.some(({ kind }) => kind === "apply" || kind === "mirror") && (
            <div className="mt-2 flex flex-wrap gap-3">
              {item.links.filter(({ kind }) => kind === "apply" || kind === "mirror").map((link) => (
                <a
                  key={`${link.kind}:${link.url}`}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-text-secondary hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 transition-colors"
                >
                  {link.label}
                </a>
              ))}
            </div>
          )}

          {item.relatedArticles && item.relatedArticles.length > 0 && (
            <div className="mt-2 pl-3 border-l border-line-default space-y-0.5">
              {item.relatedArticles.map((ra, idx) => (
                <div key={idx} className="flex items-baseline gap-1.5">
                  <a
                    href={ra.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-text-muted hover:text-accent transition-colors truncate"
                  >
                    {ra.title}
                  </a>
                  <span className="text-[10px] text-text-muted shrink-0">{ra.sourceName}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

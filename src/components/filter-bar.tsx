"use client";

import type { Filters, Priority, Tier, CompanyFilter } from "@/data/types";
import { COMPANY_FILTERS } from "@/data/types";
import { governmentStages, governmentTopics, type GovernmentStage, type GovernmentTopic } from "@/data/government";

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

interface FilterBarProps {
  filters: Filters;
  onChange: (filters: Filters) => void;
  counts: { total: number; gov: number; news: number; trending: number };
  trendingLang?: "ko" | "en";
  onTrendingLangChange?: (lang: "ko" | "en") => void;
}

function Chip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`inline-flex items-center justify-center rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
        selected
          ? "bg-accent/10 text-accent border-accent"
          : "bg-bg-surface text-text-secondary border-line-default hover:text-accent hover:border-accent/40"
      }`}
    >
      {children}
    </button>
  );
}

export function FilterBar({
  filters,
  onChange,
  counts,
  trendingLang = "ko",
  onTrendingLangChange,
}: FilterBarProps) {
  const togglePriority = (p: Priority) => {
    const next = filters.priorities.includes(p)
      ? filters.priorities.filter((x) => x !== p)
      : [...filters.priorities, p];
    onChange({ ...filters, priorities: next });
  };

  const toggleTier = (t: Tier) => {
    const next = filters.tiers.includes(t)
      ? filters.tiers.filter((x) => x !== t)
      : [...filters.tiers, t];
    onChange({ ...filters, tiers: next });
  };

  const toggleCompany = (c: CompanyFilter) => {
    const next = filters.companies.includes(c)
      ? filters.companies.filter((x) => x !== c)
      : [...filters.companies, c];
    onChange({ ...filters, companies: next });
  };

  return (
    <div className="space-y-3 rounded-xl border border-line-default bg-bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Chip
          selected={filters.itemType === "gov"}
          onClick={() => onChange({ ...filters, itemType: "gov" })}
        >
          정부사업 ({counts.gov})
        </Chip>
        <Chip
          selected={filters.itemType === "news"}
          onClick={() => onChange({ ...filters, itemType: "news" })}
        >
          뉴스 ({counts.news})
        </Chip>
        <Chip
          selected={filters.itemType === "trending"}
          onClick={() => onChange({ ...filters, itemType: "trending" })}
        >
          해외 트렌딩 ({counts.trending})
        </Chip>

        <span className="w-px h-5 bg-line-default mx-1" />

        <Chip
          selected={filters.sortBy === "latest"}
          onClick={() => onChange({ ...filters, sortBy: "latest" })}
        >
          최신순
        </Chip>
        {filters.itemType === "gov" && (
          <Chip
            selected={filters.sortBy === "deadline"}
            onClick={() => onChange({ ...filters, sortBy: "deadline", governmentStage: undefined })}
          >
            신청 마감
          </Chip>
        )}
        {filters.itemType === "trending" && (
          <>
            <Chip
              selected={filters.sortBy === "popular"}
              onClick={() => onChange({ ...filters, sortBy: "popular" })}
            >
              인기순
            </Chip>
            {onTrendingLangChange && (
              <>
                <span className="w-px h-5 bg-line-default mx-1" />
                <Chip selected={trendingLang === "ko"} onClick={() => onTrendingLangChange("ko")}>
                  한국어
                </Chip>
                <Chip selected={trendingLang === "en"} onClick={() => onTrendingLangChange("en")}>
                  English
                </Chip>
              </>
            )}
          </>
        )}
        {filters.itemType === "gov" && filters.sortBy === "deadline" && (
          <label className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-xs text-text-muted hover:text-accent transition-colors">
            <input
              type="checkbox"
              checked={filters.includeExpired}
              onChange={(e) =>
                onChange({ ...filters, includeExpired: e.target.checked })
              }
              className="h-3.5 w-3.5 cursor-pointer accent-accent"
            />
            마감 포함
          </label>
        )}

        <input
          type="text"
          aria-label="항목 검색"
          placeholder="검색..."
          value={filters.search}
          onChange={(e) => onChange({ ...filters, search: e.target.value })}
          className="ml-auto h-8 w-36 md:w-48 rounded-full border border-line-default bg-bg-base px-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent transition-colors"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-text-muted shrink-0">중요도</span>
        {(["P0", "P1", "P2"] as Priority[]).map((p) => (
          <Chip
            key={p}
            selected={filters.priorities.includes(p)}
            onClick={() => togglePriority(p)}
          >
            {priorityLabel[p]}
          </Chip>
        ))}

        <span className="w-px h-5 bg-line-default mx-1" />

        <span className="text-xs text-text-muted shrink-0">주제</span>
        {(["T0", "T1", "T2", "T3"] as Tier[]).map((t) => (
          <Chip
            key={t}
            selected={filters.tiers.includes(t)}
            onClick={() => toggleTier(t)}
          >
            {tierLabel[t]}
          </Chip>
        ))}
      </div>

      {filters.itemType === "gov" && (
        <div className="flex flex-wrap items-center gap-2">
          <Chip selected={!filters.governmentTopic} onClick={() => onChange({ ...filters, governmentTopic: undefined })}>
            전체 분야
          </Chip>
          {(Object.entries(governmentTopics) as [GovernmentTopic, string][]).map(([topic, label]) => (
            <Chip key={topic} selected={filters.governmentTopic === topic}
              onClick={() => onChange({ ...filters, governmentTopic: filters.governmentTopic === topic ? undefined : topic })}>
              {label}
            </Chip>
          ))}
        </div>
      )}

      {filters.itemType === "gov" && (
        <div className="flex flex-wrap items-center gap-2">
          <Chip
            selected={!filters.governmentStage}
            onClick={() => onChange({ ...filters, governmentStage: undefined })}
          >
            전체 단계
          </Chip>
          {(Object.entries(governmentStages) as [GovernmentStage, string][]).map(([stage, label]) => (
            <Chip
              key={stage}
              selected={filters.governmentStage === stage}
              onClick={() => onChange({
                ...filters,
                governmentStage: filters.governmentStage === stage ? undefined : stage,
                sortBy: stage !== "recruitment" && filters.sortBy === "deadline" ? "latest" : filters.sortBy,
              })}
            >
              {label}
            </Chip>
          ))}
        </div>
      )}

      {filters.itemType === "news" && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-text-muted shrink-0">기업</span>
          {COMPANY_FILTERS.map((c) => (
            <Chip
              key={c}
              selected={filters.companies.includes(c)}
              onClick={() => toggleCompany(c)}
            >
              {c}
            </Chip>
          ))}
        </div>
      )}
    </div>
  );
}

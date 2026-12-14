"use client";

import { useState, useMemo, useEffect } from "react";
import { FilterBar } from "./filter-bar";
import { ItemRow } from "./item-row";
import { TrendingHelp } from "./trending-help";
import { useLocalStorage } from "@/hooks/use-local-storage";
import type { Filters, Item } from "@/data/types";
import { DEFAULT_FILTERS } from "@/data/types";
import { classifyGovernmentTitle, governmentStatus, hasApplicationDeadline, koreaTimestamp, normalizeGovernmentSearch } from "@/data/government";

const PAGE_SIZE = 10;
const MAX_DISPLAY = 30;

function daysBetween(a: Date, b: Date) {
  return Math.abs(a.getTime() - b.getTime()) / (1000 * 60 * 60 * 24);
}

function formatLastUpdated(iso: string | null, source: string) {
  if (source === "seed") return "시드 데이터 (크롤링 대기 중)";
  if (!iso) return "알 수 없음";
  const d = new Date(iso);
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = String(d.getHours()).padStart(2, "0");
  const mins = String(d.getMinutes()).padStart(2, "0");
  return `${month}/${day} ${hours}:${mins} 크롤링`;
}

interface RadarDashboardProps {
  initialItems: Item[];
  dataSource: "crawled" | "seed";
  lastUpdated: string | null;
  defaultItemType?: "gov" | "news" | "trending";
}

export function RadarDashboard({
  initialItems,
  dataSource,
  lastUpdated,
  defaultItemType,
}: RadarDashboardProps) {
  const [trendingLangStored, setTrendingLangStored, trendingLangHydrated] =
    useLocalStorage<"ko" | "en">("radar-trending-lang", "ko");
  const [filters, setFilters] = useState<Filters>({
    ...DEFAULT_FILTERS,
    ...(defaultItemType ? { itemType: defaultItemType } : {}),
    ...(defaultItemType === "trending" ? { sortBy: "popular" as const } : {}),
  });
  // localStorage hydrate 후 filters.trendingLang 동기화
  const trendingLang = trendingLangHydrated ? trendingLangStored : "ko";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = window.setInterval(refresh, 1000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [readIds, setReadIds, readHydrated] = useLocalStorage<string[]>(
    "radar-read",
    []
  );
  const [starredIds, setStarredIds, starHydrated] = useLocalStorage<string[]>(
    "radar-starred",
    []
  );

  const items: Item[] = useMemo(
    () =>
      initialItems.map((item) => ({
        ...item,
        read: [item.id, ...(item.previousIds ?? [])].some((id) => readIds.includes(id)),
        starred: [item.id, ...(item.previousIds ?? [])].some((id) => starredIds.includes(id)),
      })),
    [initialItems, readIds, starredIds]
  );

  const filteredItems = useMemo(() => {
    const filtered = items
      .filter((item) => {
        if (item.itemType !== filters.itemType)
          return false;
        if (
          filters.priorities.length > 0 &&
          !filters.priorities.includes(item.priority)
        )
          return false;
        if (filters.tiers.length > 0 && !filters.tiers.includes(item.tier))
          return false;
        if (filters.dateRange !== "all") {
          const pub = new Date(item.publishedAt);
          const days =
            filters.dateRange === "today"
              ? 1
              : filters.dateRange === "7d"
                ? 7
                : 30;
          if (daysBetween(new Date(now), pub) > days) return false;
        }
        // Company filter (뉴스 전용)
        if (filters.companies.length > 0) {
          const titleLower = item.title.toLowerCase();
          const companyAliases: Record<string, string[]> = {
            "코스맥스": ["코스맥스", "cosmax"],
            "콜마": ["콜마", "kolmar"],
            "아모레퍼시픽": ["아모레", "amore"],
            "LG생건": ["lg생활건강", "lg생건", "lg h&h"],
          };
          const matched = filters.companies.some((c) => {
            const aliases = companyAliases[c] ?? [c];
            return aliases.some((a) => titleLower.includes(a.toLowerCase()));
          });
          if (!matched) return false;
        }

        if (filters.itemType === "gov") {
          const stage = item.gov?.stage ?? classifyGovernmentTitle(item.title);
          if (filters.governmentStage && stage !== filters.governmentStage) return false;
          if (filters.governmentTopic && !item.gov?.topics?.includes(filters.governmentTopic)) return false;
          if (filters.sortBy === "deadline" && (!hasApplicationDeadline(item) ||
            (!filters.includeExpired && governmentStatus(item, now) === "closed"))) return false;
        }

        if (filters.search) {
          const q = filters.search.trim().toLowerCase();
          const searchable = [
            item.title,
            item.sourceName,
            ...item.matchedKeywords,
            ...item.matchedCompanies,
            item.region ?? "",
            item.gov?.agency ?? "",
            item.gov?.noticeNumber ?? "",
            item.gov?.rfpId ?? "",
            item.gov?.eligibility ?? "",
            ...item.links.map(({ url }) => url),
          ]
            .join(" ")
            .toLowerCase();
          if (!searchable.includes(q)) {
            const normalized = filters.itemType === "gov" && normalizeGovernmentSearch(q);
            if (!normalized || !normalizeGovernmentSearch(searchable).includes(normalized)) return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        // 별표 먼저
        if (a.starred !== b.starred) return a.starred ? -1 : 1;

        if (filters.itemType === "gov" && filters.sortBy === "deadline") {
          return koreaTimestamp(a.deadlineAt, true) - koreaTimestamp(b.deadlineAt, true);
        }

        if (filters.sortBy === "popular") {
          return (b.points ?? 0) - (a.points ?? 0);
        }

        // 최신순: 게시일 내림차순
        return (
          (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0)
        );
      });

    // 최대 30개까지만 큐레이션
    return filters.itemType === "gov" ? filtered : filtered.slice(0, MAX_DISPLAY);
  }, [items, filters, now]);

  // 필터 변경 시 표시 개수 리셋
  const handleFilterChange = (newFilters: Filters) => {
    setFilters(newFilters);
    setVisibleCount(PAGE_SIZE);
  };

  const visibleItems = filteredItems.slice(0, visibleCount);
  const hasMore = visibleCount < filteredItems.length;

  const counts = useMemo(
    () => ({
      total: items.length,
      gov: items.filter((i) => i.itemType === "gov").length,
      news: items.filter((i) => i.itemType === "news").length,
      trending: items.filter((i) => i.itemType === "trending").length,
    }),
    [items]
  );

  const toggleItem = (id: string, update: typeof setReadIds) => {
    const previousIds = initialItems.find((item) => item.id === id)?.previousIds ?? [];
    const aliases = new Set([id, ...previousIds]);
    update((previous) => previous.some((value) => aliases.has(value))
      ? previous.filter((value) => !aliases.has(value))
      : [...previous, id]);
  };
  const toggleRead = (id: string) => toggleItem(id, setReadIds);
  const toggleStar = (id: string) => toggleItem(id, setStarredIds);

  if (!readHydrated || !starHydrated) {
    return (
      <div className="flex items-center justify-center h-64 text-text-muted">
        Loading...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <FilterBar
        filters={filters}
        onChange={handleFilterChange}
        counts={counts}
        trendingLang={trendingLang}
        onTrendingLangChange={setTrendingLangStored}
      />

      <div className="flex items-center justify-between gap-3 px-1">
        <p className="text-sm text-text-secondary">
          {visibleItems.length}건 표시 / 큐레이션 {filteredItems.length}건
        </p>
        <div className="flex items-center gap-2 shrink-0">
          <p className="text-xs text-text-muted">
            {formatLastUpdated(lastUpdated, dataSource)}
          </p>
          {filters.itemType === "trending" && <TrendingHelp />}
        </div>
      </div>

      <div className="space-y-2">
        {visibleItems.length === 0 ? (
          <div className="py-12 text-center text-text-muted">
            필터 조건에 맞는 항목이 없습니다.
          </div>
        ) : (
          <>
            {visibleItems.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                onToggleRead={toggleRead}
                onToggleStar={toggleStar}
                trendingLang={trendingLang}
                now={now}
              />
            ))}
            {hasMore && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() =>
                    setVisibleCount((prev) =>
                      Math.min(prev + PAGE_SIZE, filteredItems.length)
                    )
                  }
                  className="inline-flex items-center justify-center rounded-full border border-line-default bg-bg-surface px-4 py-1.5 text-sm text-text-secondary hover:text-accent hover:border-accent/40 transition-colors cursor-pointer"
                >
                  더보기 ({filteredItems.length - visibleCount}건 남음)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

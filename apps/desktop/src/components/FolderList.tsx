import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { reasonText } from "../clean-text";
import { engine, type NodeDto, type ScanId, type SortKey } from "../engine";
import { ago, percent, size, type Unit } from "../format";
import { Badges } from "./Badges";

const ROW_H = 56;
const PAGE = 200;
const OVERSCAN = 10;

export const KIND_COLOR = { dir: "var(--data-2)", file: "var(--data-4)", others: "var(--data-grey)" };

export interface TreeRow {
  node: NodeDto;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  loading: boolean;
  share: number;
}

/** Expandable hierarchical tree view of folders and files. */
export function FolderList(props: {
  scanId: ScanId;
  parent: NodeDto;
  sort: SortKey;
  unit: Unit;
  selectedId: number | null;
  checked: Map<number, NodeDto>;
  version: number;
  filterText?: string;
  onOpen: (n: NodeDto) => void;
  onUp: () => void;
  onSelect: (n: NodeDto) => void;
  onToggle: (n: NodeDto) => void;
  onCheck: (n: NodeDto) => void;
  onQuarantine?: (n: NodeDto) => void;
  onReveal?: (n: NodeDto) => void;
}) {
  const { scanId, parent, sort } = props;
  const bodyRef = useRef<HTMLDivElement>(null);

  // Root level children (paginated in PAGE=200 slices)
  const [rootPages, setRootPages] = useState<Map<number, NodeDto[]>>(new Map());
  const rootPagesRef = useRef(rootPages);
  rootPagesRef.current = rootPages;
  const rootLoading = useRef(new Set<number>());
  const [loadingMoreRoot, setLoadingMoreRoot] = useState(false);

  // Hierarchical expand states
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [childCache, setChildCache] = useState<Map<number, NodeDto[]>>(new Map());
  const childCacheRef = useRef(childCache);
  childCacheRef.current = childCache;
  const [loadingIds, setLoadingIds] = useState<Set<number>>(new Set());
  const [expandDepth, setExpandDepth] = useState<number>(0);

  // Context menu state
  const [ctxMenu, setCtxMenu] = useState<{ node: NodeDto; x: number; y: number } | null>(null);
  const anchorIdxRef = useRef<number | null>(null);

  const generation = useRef(0);
  const [view, setView] = useState({ top: 0, height: 600 });

  // Reset when folder, sort or tree version changes
  useEffect(() => {
    generation.current++;
    setRootPages(new Map());
    rootLoading.current = new Set();
    setLoadingMoreRoot(false);
    setExpandedIds(new Set());
    setChildCache(new Map());
    setLoadingIds(new Set());
    setExpandDepth(0);
    setCtxMenu(null);
    anchorIdxRef.current = null;
    bodyRef.current?.scrollTo({ top: 0 });
  }, [scanId, parent.id, sort, props.version]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  const loadRootPage = useCallback(
    async (page: number): Promise<NodeDto[]> => {
      const existing = rootPagesRef.current.get(page);
      if (existing) return existing;
      if (rootLoading.current.has(page)) return [];
      rootLoading.current.add(page);
      if (page > 0) setLoadingMoreRoot(true);
      const gen = generation.current;
      try {
        const rows = await engine.getChildren(scanId, parent.id, sort, PAGE, page * PAGE);
        if (gen === generation.current) {
          setRootPages((m) => new Map(m).set(page, rows));
        }
        return rows;
      } catch {
        rootLoading.current.delete(page);
        return [];
      } finally {
        if (page > 0 && gen === generation.current) setLoadingMoreRoot(false);
      }
    },
    [scanId, parent.id, sort],
  );

  // Load initial root page
  useEffect(() => {
    if (parent.childCount > 0 && !rootPages.has(0)) {
      void loadRootPage(0);
    }
  }, [parent.id, parent.childCount, rootPages, loadRootPage]);

  // Fetch children for expanding a branch, returning cached/fetched array and guarding generation
  const loadChildren = useCallback(
    async (node: NodeDto): Promise<NodeDto[]> => {
      const cached = childCacheRef.current.get(node.id);
      if (cached) return cached;
      if (loadingIds.has(node.id)) return [];
      const gen = generation.current;
      setLoadingIds((s) => new Set(s).add(node.id));
      try {
        const kids = await engine.getChildren(scanId, node.id, sort, 150, 0);
        if (gen !== generation.current) return [];
        setChildCache((m) => new Map(m).set(node.id, kids));
        return kids;
      } catch {
        return [];
      } finally {
        if (gen === generation.current) {
          setLoadingIds((s) => {
            const next = new Set(s);
            next.delete(node.id);
            return next;
          });
        }
      }
    },
    [scanId, sort, loadingIds],
  );

  // Toggle in-place expansion of a single folder
  const toggleExpand = useCallback(
    (node: NodeDto) => {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        if (next.has(node.id)) {
          next.delete(node.id);
        } else {
          next.add(node.id);
          void loadChildren(node);
        }
        return next;
      });
    },
    [loadChildren],
  );

  // Cascading async depth expansion (0 = collapse all, 1..3 = expand N levels)
  const applyExpandDepth = useCallback(
    async (targetDepth: number) => {
      const gen = generation.current;
      setExpandDepth(targetDepth);
      if (targetDepth === 0) {
        setExpandedIds(new Set());
        return;
      }

      const nextExp = new Set<number>();
      let frontier = rootPagesRef.current.get(0);
      if (!frontier && parent.childCount > 0) {
        frontier = await loadRootPage(0);
        if (gen !== generation.current) return;
      }
      let currentNodes = frontier ?? [];

      for (let level = 0; level < targetDepth; level++) {
        const dirs = currentNodes.filter((n) => n.isDir && n.childCount > 0).slice(0, 40);
        if (dirs.length === 0) break;
        for (const d of dirs) nextExp.add(d.id);
        setExpandedIds(new Set(nextExp));

        if (level + 1 >= targetDepth) {
          // Prefetch only direct children of last expanded layer
          await Promise.all(dirs.map((d) => loadChildren(d)));
          break;
        }
        const batch = await Promise.all(dirs.map((d) => loadChildren(d)));
        if (gen !== generation.current) return;
        currentNodes = batch.flat();
      }
    },
    [parent.childCount, loadRootPage, loadChildren],
  );

  const rootList = useMemo(() => {
    const out: NodeDto[] = [];
    const pageCount = rootPages.size;
    for (let p = 0; p < pageCount; p++) {
      const items = rootPages.get(p);
      if (!items) break;
      out.push(...items);
    }
    return out;
  }, [rootPages]);

  const hasMoreRoot = useMemo(() => {
    if (rootPages.size === 0) return false;
    const lastPage = rootPages.get(rootPages.size - 1);
    return !!lastPage && lastPage.length === PAGE && rootList.length < parent.childCount;
  }, [rootPages, rootList.length, parent.childCount]);

  // Track scroll position and autoload next root page near bottom
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const update = () => setView({ top: el.scrollTop, height: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);

  const metric = useCallback((n: NodeDto) => (sort === "apparent" ? n.apparent : n.onDisk), [sort]);
  const whole = metric(parent);
  const queryText = (props.filterText ?? "").trim().toLowerCase();

  // Flatten visible tree rows
  const visibleRows: TreeRow[] = useMemo(() => {
    const rows: TreeRow[] = [];

    function walk(list: NodeDto[], depth: number, parentSize: number) {
      for (const n of list) {
        const hasKids = n.isDir && n.childCount > 0;
        const isExp = expandedIds.has(n.id);
        const isLoading = loadingIds.has(n.id);
        const share = percent(metric(n), parentSize);
        const matches = !queryText || n.name.toLowerCase().includes(queryText);

        if (matches) {
          rows.push({
            node: n,
            depth,
            hasChildren: hasKids,
            expanded: isExp,
            loading: isLoading,
            share,
          });
        }

        if (hasKids && isExp) {
          const sub = childCache.get(n.id);
          if (sub && sub.length > 0) {
            walk(sub, depth + 1, metric(n));
          }
        }
      }
    }

    walk(rootList, 0, whole);
    return rows;
  }, [rootList, expandedIds, loadingIds, childCache, whole, metric, queryText]);

  const totalVisible = visibleRows.length;

  useEffect(() => {
    if (!hasMoreRoot || loadingMoreRoot) return;
    if (view.top + view.height >= totalVisible * ROW_H - 220) {
      void loadRootPage(rootPages.size);
    }
  }, [view.top, view.height, totalVisible, hasMoreRoot, loadingMoreRoot, rootPages.size, loadRootPage]);

  const first = Math.max(0, Math.floor(view.top / ROW_H) - OVERSCAN);
  const last = Math.min(totalVisible - 1, Math.ceil((view.top + view.height) / ROW_H) + OVERSCAN);

  // Keyboard navigation
  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const rowEl = target.closest<HTMLElement>("[data-idx]");
    if (!rowEl || e.ctrlKey || e.metaKey) return;
    const idx = Number(rowEl.dataset.idx);
    const item = visibleRows[idx];
    if (!item) return;
    const rtl = document.documentElement.dir === "rtl";
    const onSubButton = !!target.closest("input, .drill-btn, .tree-chevron-btn");

    const focusIdx = (nextIdx: number) => {
      const btn = bodyRef.current?.querySelector<HTMLElement>(`[data-idx="${nextIdx}"] .open-row-btn`);
      btn?.focus();
    };

    if (e.key === "ArrowDown" && idx < totalVisible - 1) {
      e.preventDefault();
      if (e.shiftKey) {
        const anchor = anchorIdxRef.current ?? idx;
        anchorIdxRef.current = anchor;
        const lo = Math.min(anchor, idx + 1);
        const hi = Math.max(anchor, idx + 1);
        for (let k = lo; k <= hi; k++) {
          const r = visibleRows[k];
          if (r && !r.node.protected) props.onCheck(r.node);
        }
      } else {
        anchorIdxRef.current = idx + 1;
      }
      focusIdx(idx + 1);
    } else if (e.key === "ArrowUp" && idx > 0) {
      e.preventDefault();
      if (e.shiftKey) {
        const anchor = anchorIdxRef.current ?? idx;
        anchorIdxRef.current = anchor;
        const lo = Math.min(anchor, idx - 1);
        const hi = Math.max(anchor, idx - 1);
        for (let k = lo; k <= hi; k++) {
          const r = visibleRows[k];
          if (r && !r.node.protected) props.onCheck(r.node);
        }
      } else {
        anchorIdxRef.current = idx - 1;
      }
      focusIdx(idx - 1);
    } else if (e.key === (rtl ? "ArrowLeft" : "ArrowRight")) {
      e.preventDefault();
      if (item.hasChildren && !item.expanded) {
        toggleExpand(item.node);
      }
    } else if (e.key === (rtl ? "ArrowRight" : "ArrowLeft")) {
      e.preventDefault();
      if (item.hasChildren && item.expanded) {
        toggleExpand(item.node);
      } else if (item.depth > 0) {
        // Focus parent row in tree instead of exiting whole folder
        for (let p = idx - 1; p >= 0; p--) {
          if (visibleRows[p]!.depth === item.depth - 1) {
            focusIdx(p);
            break;
          }
        }
      } else {
        props.onUp();
      }
    } else if (e.key === " " && !onSubButton && !item.node.protected) {
      e.preventDefault();
      anchorIdxRef.current = idx;
      props.onToggle(item.node);
    } else if (e.key === "Enter" && !onSubButton) {
      e.preventDefault();
      anchorIdxRef.current = idx;
      props.onSelect(item.node);
    }
  };

  const rows = [];
  for (let i = first; i <= last; i++) {
    const item = visibleRows[i];
    if (!item) continue;
    const { node: n, depth, hasChildren, expanded, loading: rowLoading, share } = item;
    const isSelected = n.id === props.selectedId;
    const style = {
      top: i * ROW_H,
      height: `${ROW_H}px`,
      paddingInlineStart: `${depth * 20 + 8}px`,
    };

    rows.push(
      <li
        key={`${n.id}-${depth}`}
        data-idx={i}
        className={`row tree-row ${isSelected ? "selected" : ""}`}
        style={style}
        data-selected={isSelected}
        aria-expanded={hasChildren ? expanded : undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          props.onSelect(n);
          setCtxMenu({
            node: n,
            x: Math.min(e.clientX, window.innerWidth - 200),
            y: Math.min(e.clientY, window.innerHeight - 190),
          });
        }}
      >
        {/* Checkbox for cleanup selection */}
        <label className="pick" title={n.protected ? `مسار محمي: ${reasonText(n.protected)}` : undefined}>
          <span className="sr-only">{n.protected ? `${n.name} محمي: ${reasonText(n.protected)}` : `تحديد ${n.name}`}</span>
          <input
            type="checkbox"
            disabled={!!n.protected}
            checked={props.checked.has(n.id)}
            onChange={() => props.onToggle(n)}
          />
        </label>

        {/* Tree branch expand/collapse toggle */}
        {hasChildren ? (
          <button
            type="button"
            className="tree-chevron-btn"
            onClick={(e) => {
              e.stopPropagation();
              toggleExpand(n);
            }}
            title={expanded ? "طي التفرع" : "توسيع التفرع"}
            aria-label={expanded ? `طي ${n.name}` : `توسيع ${n.name}`}
          >
            {rowLoading ? (
              <span className="tree-spinner" />
            ) : (
              <svg
                className={`tree-chevron ${expanded ? "expanded" : ""}`}
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z" />
              </svg>
            )}
          </button>
        ) : (
          <span className="tree-chevron-spacer" />
        )}

        {/* Folder/File icon */}
        <span className="tree-icon" aria-hidden="true">
          {n.isDir ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill={KIND_COLOR.dir}>
              <path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill={KIND_COLOR.file}>
              <path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z" />
            </svg>
          )}
        </span>

        {/* Row content button */}
        <button
          type="button"
          className="open open-row-btn"
          onClick={() => props.onSelect(n)}
          onDoubleClick={() => n.isDir && n.childCount > 0 && props.onOpen(n)}
          aria-label={`${n.name}، ${n.isDir ? "مجلد" : "ملف"}، ${size(metric(n), props.unit)}`}
        >
          <span className="line1">
            <span className={`name ${n.isDir ? "dir-name" : ""}`}>{n.name}</span>
            <Badges flags={n.flags} />
            {n.modified > 0 && <span className="muted small">{ago(n.modified * 1000)}</span>}
            <span className="num small">{size(metric(n), props.unit)}</span>
          </span>
          <span className="track">
            <span
              className="fill"
              style={{
                width: `${share}%`,
                background: n.isDir ? KIND_COLOR.dir : KIND_COLOR.file,
              }}
            />
          </span>
        </button>

        {/* Dedicated "Open / Drill-down" button for directories */}
        {n.isDir && n.childCount > 0 && (
          <button
            type="button"
            className="drill-btn"
            onClick={(e) => {
              e.stopPropagation();
              props.onOpen(n);
            }}
            title={`دخول مجلد ${n.name}`}
            aria-label={`دخول مجلد ${n.name}`}
          >
            دخول ↵
          </button>
        )}
      </li>,
    );
  }

  return (
    <div className="tree-container">
      {/* Tree Expand Depth Toolbar */}
      <div className="tree-toolbar">
        <span className="muted small">تفرّع الشجرة:</span>
        <div className="seg tree-depth-seg" role="group" aria-label="مستويات توسيع الشجرة">
          <button
            type="button"
            aria-pressed={expandDepth === 0}
            onClick={() => applyExpandDepth(0)}
            title="طي جميع التفرعات والرجوع للمستوى الحالي"
          >
            طي الكل
          </button>
          <button
            type="button"
            aria-pressed={expandDepth === 1}
            onClick={() => applyExpandDepth(1)}
            title="توسيع المستوى الأول"
          >
            مستوى 1
          </button>
          <button
            type="button"
            aria-pressed={expandDepth === 2}
            onClick={() => applyExpandDepth(2)}
            title="توسيع المستوى الثاني"
          >
            مستوى 2
          </button>
          <button
            type="button"
            aria-pressed={expandDepth === 3}
            onClick={() => applyExpandDepth(3)}
            title="توسيع المستوى الثالث"
          >
            مستوى 3
          </button>
        </div>
      </div>

      <div ref={bodyRef} className="list-body" tabIndex={-1}>
        {parent.childCount === 0 ? (
          <p className="muted" style={{ padding: 16 }}>
            هذا المجلد فارغ.
          </p>
        ) : (
          <>
            <ul
              className="rows"
              style={{ height: totalVisible * ROW_H, ["--row-h" as string]: `${ROW_H}px` }}
              aria-label={`شجرة محتويات ${parent.name}`}
              onKeyDown={onKeyDown}
            >
              {rows}
            </ul>
            {hasMoreRoot && (
              <div style={{ padding: "8px 12px", borderTop: "1px solid var(--line)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span className="muted small">
                  معروض {rootList.length} من {parent.childCount} عنصر
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={loadingMoreRoot}
                  onClick={() => void loadRootPage(rootPages.size)}
                >
                  {loadingMoreRoot ? "جارٍ التحميل…" : "عرض المزيد"}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {ctxMenu && (
        <div
          role="menu"
          className="card"
          style={{
            position: "fixed",
            left: ctxMenu.x,
            top: ctxMenu.y,
            zIndex: 40,
            minWidth: 185,
            display: "flex",
            flexDirection: "column",
            padding: 4,
            background: "var(--surface-raised)",
            border: "1px solid var(--accent)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {ctxMenu.node.isDir && ctxMenu.node.childCount > 0 && (
            <button
              type="button"
              role="menuitem"
              className="btn"
              style={{ justifyContent: "flex-start", border: 0 }}
              onClick={() => {
                const target = ctxMenu.node;
                setCtxMenu(null);
                props.onOpen(target);
              }}
            >
              فتح المجلد
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="btn"
            style={{ justifyContent: "flex-start", border: 0 }}
            onClick={() => {
              const target = ctxMenu.node;
              setCtxMenu(null);
              if (props.onReveal) props.onReveal(target);
              else void engine.reveal(scanId, target.id).catch(() => {});
            }}
          >
            إظهار في المستكشف
          </button>
          <button
            type="button"
            role="menuitem"
            className="btn"
            style={{ justifyContent: "flex-start", border: 0 }}
            onClick={() => {
              const target = ctxMenu.node;
              setCtxMenu(null);
              void engine.getPath(scanId, target.id).then((p) => navigator.clipboard.writeText(p)).catch(() => {});
            }}
          >
            نسخ المسار
          </button>
          {!ctxMenu.node.protected && props.onQuarantine && (
            <button
              type="button"
              role="menuitem"
              className="btn btn-danger"
              style={{ justifyContent: "flex-start", border: 0 }}
              onClick={() => {
                const target = ctxMenu.node;
                setCtxMenu(null);
                props.onQuarantine!(target);
              }}
            >
              نقل إلى الحجر الآمن
            </button>
          )}
        </div>
      )}
    </div>
  );
}

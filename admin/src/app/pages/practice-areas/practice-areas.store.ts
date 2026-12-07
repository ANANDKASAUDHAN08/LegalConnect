import { Injectable, OnDestroy, signal, computed } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, ActivatedRoute } from '@angular/router';
import { Observable, Subject, Subscription } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { AdminApiService } from '../../core/admin-api.service';
import { environment } from '../../../environments/environment';
import { DialogService } from '../../shared/services/dialog.service';
import { ToastService } from '../../shared/services/toast.service';
import { SelectOption } from '../../shared/components/select/select.component';
import { ExportConfig } from '../../shared/components/export-modal/export-modal.component';
import { cleanAuditLogs, describeAuditLog, AuditEntryView } from './audit-log.utils';
import { PRACTICE_AREA_EXPORT_COLUMNS, exportPracticeAreasCatalog } from './practice-areas-export.utils';
import {
  applyPatchToAreaList,
  buildReorderedSlice,
  computeAnalyticsToggleDelta,
  mergeSavedAreaIntoList
} from './practice-areas-mutations.utils';
import {
  ALLOWED_ADVOCATE_FILTERS,
  ALLOWED_HEALTH_FILTERS,
  ALLOWED_SORT_FIELDS,
  ALLOWED_STATUS_FILTERS,
  DEFAULT_PRACTICE_AREA_COLUMNS,
  PRACTICE_AREA_COLUMN_DEFS,
  PRACTICE_AREA_SORT_OPTIONS,
  buildActiveFilterPills,
  buildAdvocateOptions,
  buildCategoryOptions,
  buildHealthOptions,
  buildStatusOptions,
  sanitizePracticeArea,
  titleCaseText
} from './practice-areas-options.utils';
import {
  AuditLogDto,
  DrilldownFilterType,
  PracticeAreaAdminItem,
  PracticeAreaAdvocateFilter,
  PracticeAreaAnalyticsData,
  PracticeAreaColumns,
  PracticeAreaFacets,
  PracticeAreaHealthFilter,
  PracticeAreaPresetFilter,
  PracticeAreaQueryParams,
  PracticeAreaSortField,
  PracticeAreaStatusFilter,
  PracticeAreaToggleResponse,
  PracticeDemandGap,
  computeHealthScore,
  isSensitiveArea
} from './practice-areas.models';

export type PreviewDrawerTab =
  | 'overview'
  | 'acts'
  | 'faqs'
  | 'procedure'
  | 'checklist'
  | 'lawyers'
  | 'landmarks'
  | 'history';

/**
 * Unified feature store managing Practice Areas catalog queries, facets,
 * analytics telemetry, bulk & single mutations, reordering, export, and overlays.
 */
@Injectable()
export class PracticeAreasStore implements OnDestroy {
  readonly destroy$ = new Subject<void>();
  private listFetchSub?: Subscription;
  private historyFetchSub?: Subscription;
  private lookupFetchSub?: Subscription;
  private analyticsFetchSub?: Subscription;
  private demandGapsFetchSub?: Subscription;
  private analyticsTargetSub?: Subscription;
  private routeAreaSub?: Subscription;
  private demandGapsLoaded = false;
  pendingAreaId: string | null = null;

  readonly columnDefs = PRACTICE_AREA_COLUMN_DEFS;
  readonly sortOptions = PRACTICE_AREA_SORT_OPTIONS;
  readonly exportColumns = PRACTICE_AREA_EXPORT_COLUMNS;

  // Core catalog, filters, sort & pagination state
  areas = signal<PracticeAreaAdminItem[]>([]);
  lookupAreas = signal<PracticeAreaAdminItem[]>([]);
  facets = signal<PracticeAreaFacets | null>(null);
  categories = signal<string[]>([]);
  isLoading = signal(true);
  listError = signal(false);
  isLookupLoading = signal(false);
  isRefreshing = signal(false);
  isBulkMutating = signal(false);
  isBackfilling = signal(false);
  mutatingIds = signal<Set<string>>(new Set<string>());
  dismissingGapIds = signal<Set<string>>(new Set<string>());
  search = signal('');
  filterCategory = signal('All');
  filterStatus = signal<PracticeAreaStatusFilter>('all');
  filterHealth = signal<PracticeAreaHealthFilter>('all');
  filterAdvocates = signal<PracticeAreaAdvocateFilter>('all');
  filterSortOrderPinned = signal<boolean>(false);
  activePreset = signal<PracticeAreaPresetFilter>('all');
  sortBy = signal<PracticeAreaSortField>('sortOrder');
  sortDir = signal<'asc' | 'desc'>('asc');
  viewMode = signal<'cards' | 'table'>('cards');
  total = signal(0);
  page = signal(1);
  limit = signal(50);
  totalPages = signal(1);
  selectedIds = signal<Set<string>>(new Set<string>());
  columnVisibility = signal<PracticeAreaColumns>({ ...DEFAULT_PRACTICE_AREA_COLUMNS });
  draggedIndex = signal<number | null>(null);
  activeTab = signal<'list' | 'analytics'>('list');

  // Analytics & Demand Gaps
  analytics = signal<PracticeAreaAnalyticsData | null>(null);
  isAnalyticsLoading = signal(true);
  analyticsError = signal(false);
  demandGaps = signal<PracticeDemandGap[]>([]);
  isDemandGapsLoading = signal(true);

  // Overlays & modals
  editorOpen = signal(false);
  editorMode = signal<'create' | 'edit'>('create');
  editingArea = signal<PracticeAreaAdminItem | null>(null);
  previewDrawerOpen = signal(false);
  previewArea = signal<PracticeAreaAdminItem | null>(null);
  previewInitialTab = signal<PreviewDrawerTab>('overview');
  previewRefreshTrigger = signal(0);
  historyModalOpen = signal(false);
  historyArea = signal<PracticeAreaAdminItem | null>(null);
  historyAreaName = signal('');
  historyLogs = signal<AuditLogDto[]>([]);
  historyAuditEntries = computed<AuditEntryView[]>(() => this.historyLogs().map(describeAuditLog));
  isHistoryLoading = signal(false);
  importModalOpen = signal(false);
  selectedAliasToMap = signal<string | null>(null);
  isMappingAlias = signal<boolean>(false);
  isExportModalOpen = signal(false);
  isExporting = signal(false);
  openActionMenuArea = signal<PracticeAreaAdminItem | null>(null);

  // Derived selectors
  enrichedAreas = computed(() =>
    this.areas().map(a => ({ ...a, health: computeHealthScore(a), isSensitive: isSensitiveArea(a) }))
  );
  selectedCount = computed(() => this.selectedIds().size);
  isAllSelected = computed(() => {
    const list = this.enrichedAreas();
    const set = this.selectedIds();
    return list.length > 0 && list.every(a => set.has(a.id));
  });

  categoryOptions = computed<SelectOption[]>(() => buildCategoryOptions(this.categories(), this.facets(), this.enrichedAreas()));
  statusOptions = computed<SelectOption[]>(() => buildStatusOptions(this.facets(), this.enrichedAreas()));
  healthOptions = computed<SelectOption[]>(() => buildHealthOptions(this.facets(), this.enrichedAreas()));
  advocateOptions = computed<SelectOption[]>(() => buildAdvocateOptions(this.facets(), this.enrichedAreas()));

  activeFilterPills = computed(() =>
    buildActiveFilterPills({
      search: this.search(),
      filterCategory: this.filterCategory(),
      filterStatus: this.filterStatus(),
      filterHealth: this.filterHealth(),
      filterAdvocates: this.filterAdvocates(),
      filterSortOrderPinned: this.filterSortOrderPinned(),
      statusOptions: this.statusOptions(),
      healthOptions: this.healthOptions(),
      advocateOptions: this.advocateOptions()
    })
  );

  isFilterActive = computed(() => this.activeFilterPills().length > 0);
  canReorder = computed(() => !this.isFilterActive() && this.sortBy() === 'sortOrder' && this.sortDir() === 'asc');

  totalAreasCount = computed(() => (this.analytics()?.summary?.total ?? this.facets()?.totalCatalog ?? this.total()) || this.enrichedAreas().length);
  publishedCount = computed(() => this.analytics()?.summary?.published ?? this.facets()?.status?.published ?? this.enrichedAreas().filter(a => a.isPublished).length);
  featuredCount = computed(() => this.analytics()?.summary?.featured ?? this.facets()?.status?.featured ?? this.enrichedAreas().filter(a => a.isFeatured).length);
  popularCount = computed(() => this.analytics()?.summary?.popular ?? this.facets()?.status?.popular ?? this.enrichedAreas().filter(a => a.popular).length);
  zeroAdvocatesCount = computed(() => {
    const serverList = this.analytics()?.zeroAdvocatePublishedAreas;
    return Array.isArray(serverList) ? serverList.length : (this.facets()?.advocates?.zero ?? this.enrichedAreas().filter(a => (a.advocateCount || 0) === 0).length);
  });
  totalAdvocatesCount = computed(() => {
    const serverAdv = this.analytics()?.summary?.totalAdvocates;
    return typeof serverAdv === 'number' ? serverAdv : this.enrichedAreas().reduce((sum, a) => sum + (a.advocateCount || 0), 0);
  });
  sensitiveAreasCount = computed(() => this.facets()?.status?.sensitive ?? this.enrichedAreas().filter(a => a.isSensitive).length);
  avgHealthScore = computed(() => {
    const serverScore = this.analytics()?.completeness?.avgHealthScore;
    if (typeof serverScore === 'number') return serverScore;
    const arr = this.enrichedAreas();
    return arr.length === 0 ? 0 : Math.round(arr.reduce((sum, a) => sum + a.health.score, 0) / arr.length);
  });

  constructor(
    private api: AdminApiService,
    private toast: ToastService,
    private dialog: DialogService,
    private router: Router,
    private route: ActivatedRoute
  ) { }

  ngOnDestroy(): void {
    this.listFetchSub?.unsubscribe();
    this.historyFetchSub?.unsubscribe();
    this.lookupFetchSub?.unsubscribe();
    this.analyticsFetchSub?.unsubscribe();
    this.demandGapsFetchSub?.unsubscribe();
    this.analyticsTargetSub?.unsubscribe();
    this.routeAreaSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  get isNoColumnsVisible(): boolean { return Object.values(this.columnVisibility()).every(v => !v); }
  get columnVisibilityMap(): Record<string, boolean> { return { ...this.columnVisibility() }; }

  onColumnVisibilityChange(next: Record<string, boolean>): void {
    const cur = this.columnVisibility();
    this.columnVisibility.set({
      order: next['order'] ?? cur.order,
      area: next['area'] ?? cur.area,
      health: next['health'] ?? cur.health,
      advocates: next['advocates'] ?? cur.advocates,
      rating: next['rating'] ?? cur.rating,
      fees: next['fees'] ?? cur.fees,
      dimensions: next['dimensions'] ?? cur.dimensions,
      status: next['status'] ?? cur.status
    });
  }

  resetColumnVisibility(): void {
    this.columnVisibility.set({ ...DEFAULT_PRACTICE_AREA_COLUMNS });
    this.toast.info('Restored default table columns.');
  }
  isRowSelected(id: string): boolean { return this.selectedIds().has(id); }
  isMutating(id: string): boolean { return this.mutatingIds().has(id); }

  private setAreaMutating(id: string, busy: boolean): void {
    const next = new Set(this.mutatingIds());
    if (busy) next.add(id);
    else next.delete(id);
    this.mutatingIds.set(next);
  }

  toggleSelect(id: string): void {
    const next = new Set(this.selectedIds());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.selectedIds.set(next);
  }

  toggleSelectAll(): void {
    if (this.isAllSelected()) this.clearSelection();
    else this.selectedIds.set(new Set(this.enrichedAreas().map(a => a.id)));
  }

  clearSelection(): void { this.selectedIds.set(new Set<string>()); }

  // ── Catalog & Telemetry Reads ──

  buildListParams(overridePage?: number, overrideLimit?: number): PracticeAreaQueryParams {
    const params: PracticeAreaQueryParams = {
      page: overridePage ?? this.page(),
      limit: overrideLimit ?? this.limit(),
      sortBy: this.sortBy(),
      sortDir: this.sortDir()
    };
    if (this.search().trim()) params.search = this.search().trim();
    if (this.filterCategory() !== 'All') params.category = this.filterCategory();
    if (this.filterStatus() !== 'all') params.status = this.filterStatus();
    if (this.filterHealth() !== 'all') params.health = this.filterHealth();
    if (this.filterAdvocates() !== 'all') params.advocates = this.filterAdvocates();
    if (this.filterSortOrderPinned()) params.pinned = true;
    return params;
  }

  loadLookup(): void {
    this.isLookupLoading.set(true);
    this.lookupFetchSub?.unsubscribe();
    this.lookupFetchSub = this.api.getPracticeAreasLookup().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        if (Array.isArray(res?.data)) this.lookupAreas.set(res.data.map(a => sanitizePracticeArea(a)));
        this.isLookupLoading.set(false);
      },
      error: () => {
        this.isLookupLoading.set(false);
        if (this.lookupAreas().length === 0) {
          this.toast.warning('Full catalog lookup unavailable; showing loaded page items.');
        }
      }
    });
  }

  /** Fetches the paginated catalog slice and global facet counts from the server. */
  loadAreas(syncOpenPreview = true, showSuccessToast = false): void {
    this.isLoading.set(true);
    this.listError.set(false);
    this.listFetchSub?.unsubscribe();
    this.listFetchSub = this.api.getPracticeAreas(this.buildListParams()).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        const sanitized = (res.data || []).map(a => sanitizePracticeArea(a));
        this.areas.set(sanitized);
        this.categories.set(res.categories || []);
        if (res.facets) this.facets.set(res.facets);
        this.total.set(res.total || 0);
        if (typeof res.page === 'number' && res.page > 0) this.page.set(res.page);
        this.totalPages.set(res.totalPages || 1);
        this.isLoading.set(false);
        this.isRefreshing.set(false);

        const validIds = new Set(sanitized.map(a => a.id));
        this.selectedIds.set(new Set([...this.selectedIds()].filter(id => validIds.has(id))));
        this.syncOverlaysWithList(sanitized, syncOpenPreview);

        if (showSuccessToast) {
          this.toast.success(`Catalog synced (${res.total ?? sanitized.length} practice areas).`);
        }
        this.resolvePendingArea(sanitized);
      },
      error: () => {
        this.toast.error('Failed to load practice areas');
        this.listError.set(true);
        this.isLoading.set(false);
        this.isRefreshing.set(false);
        this.resolvePendingArea(this.areas());
      }
    });
  }

  /** Forces a full refresh of active catalog data and background telemetry. */
  refreshCatalog(): void {
    this.isRefreshing.set(true);
    this.loadAreas(true, true);
    if (this.lookupAreas().length > 0 || this.selectedAliasToMap() !== null) {
      this.loadLookup();
    }
    this.loadAnalytics();
    if (this.activeTab() === 'analytics' || this.demandGapsLoaded) {
      this.loadDemandGaps();
    }
  }

  loadAnalytics(): void {
    this.isAnalyticsLoading.set(true);
    this.analyticsError.set(false);
    this.analyticsFetchSub?.unsubscribe();
    this.analyticsFetchSub = this.api.getPracticeAreaAnalytics().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => { this.analytics.set(res.data || null); this.isAnalyticsLoading.set(false); },
      error: () => { this.analyticsError.set(true); this.isAnalyticsLoading.set(false); this.toast.error('Failed to load practice area analytics'); }
    });
  }

  /** Lazily loads zero-result citizen demand gaps the first time Analytics is visited (or on refresh). */
  loadDemandGapsIfNeeded(): void {
    if (!this.demandGapsLoaded) {
      this.loadDemandGaps();
    }
  }

  loadDemandGaps(): void {
    this.isDemandGapsLoading.set(true);
    this.demandGapsFetchSub?.unsubscribe();
    this.demandGapsFetchSub = this.api.getPracticeAreaDemandGaps().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        this.demandGapsLoaded = true;
        this.demandGaps.set(res.data || []);
        this.isDemandGapsLoading.set(false);
      },
      error: () => { this.isDemandGapsLoading.set(false); this.toast.error('Failed to load citizen demand gaps'); }
    });
  }

  dismissDemandGap(gap: PracticeDemandGap): void {
    if (!gap?._id || this.dismissingGapIds().has(gap._id)) return;
    const gapId = gap._id;
    const nextPending = new Set(this.dismissingGapIds());
    nextPending.add(gapId);
    this.dismissingGapIds.set(nextPending);
    this.api.dismissPracticeAreaDemandGap(gapId).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        const cleaned = new Set(this.dismissingGapIds());
        cleaned.delete(gapId);
        this.dismissingGapIds.set(cleaned);
        this.demandGaps.set(this.demandGaps().filter(g => g._id !== gapId));
        this.toast.success(res?.message || `Dismissed "${gap.query}"`);
      },
      error: () => {
        const cleaned = new Set(this.dismissingGapIds());
        cleaned.delete(gapId);
        this.dismissingGapIds.set(cleaned);
        this.toast.error('Failed to dismiss demand gap');
      }
    });
  }

  // ── Filter, Sort & View Controls ──

  onSearchChange(val: string): void { this.search.set(val); this.page.set(1); this.loadAreas(); }
  clearSearch(): void { this.search.set(''); this.page.set(1); this.loadAreas(); }
  onPageChange(p: number): void { this.page.set(p); this.loadAreas(); }
  onLimitChange(l: number): void { this.limit.set(l); this.page.set(1); this.loadAreas(); }
  setCategory(cat: string): void { this.filterCategory.set(cat || 'All'); this.page.set(1); this.loadAreas(); }
  setStatus(status: string): void {
    this.filterStatus.set((ALLOWED_STATUS_FILTERS.has(status) ? status : 'all') as PracticeAreaStatusFilter);
    this.page.set(1); this.loadAreas();
  }
  setHealth(health: string): void {
    this.filterHealth.set((ALLOWED_HEALTH_FILTERS.has(health) ? health : 'all') as PracticeAreaHealthFilter);
    this.page.set(1); this.loadAreas();
  }
  setAdvocates(adv: string): void {
    this.filterAdvocates.set((ALLOWED_ADVOCATE_FILTERS.has(adv) ? adv : 'all') as PracticeAreaAdvocateFilter);
    this.page.set(1); this.loadAreas();
  }
  toggleSortDirection(): void { this.sortDir.set(this.sortDir() === 'asc' ? 'desc' : 'asc'); this.page.set(1); this.loadAreas(); }
  onSortSelect(by: string): void {
    const typedBy = (ALLOWED_SORT_FIELDS.has(by) ? by : 'sortOrder') as PracticeAreaSortField;
    this.sortBy.set(typedBy);
    this.sortDir.set(typedBy === 'advocates' || typedBy === 'rating' || typedBy === 'health' || typedBy === 'views' ? 'desc' : 'asc');
    this.page.set(1); this.loadAreas();
  }
  setSorting(by: PracticeAreaSortField): void {
    if (this.sortBy() === by) this.sortDir.set(this.sortDir() === 'asc' ? 'desc' : 'asc');
    else {
      this.sortBy.set(by);
      this.sortDir.set(by === 'advocates' || by === 'rating' || by === 'health' || by === 'views' ? 'desc' : 'asc');
    }
    this.page.set(1); this.loadAreas();
  }
  applyPreset(preset: PracticeAreaPresetFilter): void {
    if (this.activePreset() === preset && preset !== 'all') { this.applyPreset('all'); return; }
    this.activePreset.set(preset);
    this.filterCategory.set('All');
    this.filterHealth.set(preset === 'low-health' ? 'needs-work' : 'all');
    this.filterAdvocates.set(preset === 'zero-lawyers' ? 'zero' : 'all');
    this.filterSortOrderPinned.set(preset === 'pinned');
    this.filterStatus.set(preset === 'published' || preset === 'popular' || preset === 'featured' || preset === 'sensitive' ? preset : 'all');
    this.page.set(1); this.loadAreas();
  }
  removeFilter(key: string): void {
    if (key === 'search') { this.clearSearch(); return; }
    if (key === 'category') this.filterCategory.set('All');
    if (key === 'status') this.filterStatus.set('all');
    if (key === 'health') this.filterHealth.set('all');
    if (key === 'advocates') this.filterAdvocates.set('all');
    if (key === 'pinned') this.filterSortOrderPinned.set(false);
    this.activePreset.set('all'); this.page.set(1); this.loadAreas();
  }
  resetAllFilters(): void {
    this.search.set(''); this.filterCategory.set('All'); this.filterStatus.set('all');
    this.filterHealth.set('all'); this.filterAdvocates.set('all');
    this.filterSortOrderPinned.set(false); this.activePreset.set('all');
    this.page.set(1); this.loadAreas();
  }
  switchView(view: 'cards' | 'table' | 'analytics'): void {
    if (view === 'analytics') {
      this.activeTab.set('analytics');
      this.loadDemandGapsIfNeeded();
    } else {
      this.activeTab.set('list');
      this.viewMode.set(view);
    }
    this.router.navigate([], { relativeTo: this.route, queryParams: { view: view === 'cards' ? null : view }, queryParamsHandling: 'merge' });
  }
  drilldownCategory(cat: string): void { this.setCategory(cat); this.switchView('table'); }
  drilldownFilter(type: DrilldownFilterType): void {
    if (type === 'zero-advocates') { this.applyPreset('zero-lawyers'); this.switchView('table'); return; }
    if (type === 'low-health') { this.applyPreset('low-health'); this.switchView('table'); return; }
    this.filterHealth.set(type); this.page.set(1); this.loadAreas(); this.switchView('table');
  }

  // ── Bulk & Area Write Mutations ──

  bulkSetPublish(publish: boolean): void { this.runBulkUpdate({ isPublished: publish }, publish ? 'Published' : 'Moved to draft'); }
  bulkSetFeatured(featured: boolean): void { this.runBulkUpdate({ isFeatured: featured }, featured ? 'Marked as featured' : 'Removed featured status'); }
  bulkSetPopular(popular: boolean): void { this.runBulkUpdate({ popular }, popular ? 'Marked as popular' : 'Removed popular status'); }

  private runBulkUpdate(patch: Record<string, boolean>, successLabel: string): void {
    const ids = Array.from(this.selectedIds());
    if (ids.length === 0 || this.isBulkMutating()) return;
    this.isBulkMutating.set(true);
    this.api.bulkUpdatePracticeAreasStatus(ids, patch).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        this.isBulkMutating.set(false);
        this.toast.success(`${successLabel} (${res?.modifiedCount ?? ids.length} updated)`);
        this.clearSelection(); this.loadAreas(); this.loadAnalytics();
      },
      error: (err: HttpErrorResponse) => {
        this.isBulkMutating.set(false);
        this.toast.error(err?.error?.message || `Bulk update failed for ${ids.length} selected area(s)`);
      }
    });
  }

  bulkDelete(): void {
    const ids = Array.from(this.selectedIds());
    if (ids.length === 0 || this.isBulkMutating()) return;
    this.dialog.danger(`Delete ${ids.length} Practice Area(s)?`, 'This action cannot be undone. All selected practice areas will be permanently removed.', 'Delete All', 'Cancel')
      .then(confirmed => {
        if (!confirmed || this.isBulkMutating()) return;
        const deletingPage = ids.length >= this.enrichedAreas().length && this.page() > 1;
        this.isBulkMutating.set(true);
        this.api.bulkDeletePracticeAreas(ids).pipe(takeUntil(this.destroy$)).subscribe({
          next: (res) => {
            this.isBulkMutating.set(false);
            this.toast.success(`Deleted ${res?.deletedCount ?? ids.length} practice area(s)`);
            this.clearSelection();
            if (deletingPage) this.page.set(this.page() - 1);
            this.loadAreas();
            if (this.lookupAreas().length > 0) this.loadLookup();
            this.loadAnalytics();
          },
          error: (err: HttpErrorResponse) => {
            this.isBulkMutating.set(false);
            this.toast.error(err?.error?.message || 'Failed to delete selected practice areas');
          }
        });
      });
  }

  togglePopular(area: PracticeAreaAdminItem): void {
    if (!area?.id || this.isMutating(area.id)) return;
    this.toggleAreaFlag(area, 'popular', this.api.togglePopularPracticeArea(area.id), 'popular', 'Popularity status updated', 'Failed to toggle popular status');
  }
  togglePublish(area: PracticeAreaAdminItem): void {
    if (!area?.id || this.isMutating(area.id)) return;
    this.toggleAreaFlag(area, 'isPublished', this.api.togglePublishPracticeArea(area.id), 'published', 'Publish status updated', 'Failed to toggle publish status');
  }
  toggleFeatured(area: PracticeAreaAdminItem): void {
    if (!area?.id || this.isMutating(area.id)) return;
    this.toggleAreaFlag(area, 'isFeatured', this.api.toggleFeaturedPracticeArea(area.id), 'featured', 'Featured status updated', 'Failed to toggle featured status');
  }

  private toggleAreaFlag(
    area: PracticeAreaAdminItem,
    prop: 'popular' | 'isPublished' | 'isFeatured',
    request$: Observable<PracticeAreaToggleResponse>,
    summaryKey: 'popular' | 'published' | 'featured',
    defaultSuccessMsg: string,
    errorMsg: string
  ): void {
    const prevValue = Boolean(area[prop]);
    this.setAreaMutating(area.id, true);
    request$.pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        this.setAreaMutating(area.id, false);
        const nextValue = res?.data?.[prop] ?? !prevValue;
        this.toast.success(res.message || defaultSuccessMsg);
        this.patchLocalArea(area.id, { [prop]: nextValue, ...(res?.data?.version ? { version: res.data.version } : {}) });
        if (nextValue !== prevValue) this.analytics.set(computeAnalyticsToggleDelta(this.analytics(), area, summaryKey, nextValue ? 1 : -1));
      },
      error: () => {
        this.setAreaMutating(area.id, false);
        this.toast.error(errorMsg);
      }
    });
  }

  private patchLocalArea(areaId: string, patch: Partial<PracticeAreaAdminItem>): void {
    const { nextAreas, updatedItem } = applyPatchToAreaList(this.areas(), areaId, patch);
    this.areas.set(nextAreas);
    const curPreview = this.previewArea();
    if (this.previewDrawerOpen() && curPreview && (curPreview.id === areaId || curPreview._id === areaId)) {
      this.previewArea.set({ ...curPreview, ...patch });
      this.previewRefreshTrigger.update(n => n + 1);
    }
    const curHistory = this.historyArea();
    if (this.historyModalOpen() && curHistory && (curHistory.id === areaId || curHistory._id === areaId)) {
      this.openHistory(updatedItem || { ...curHistory, ...patch });
    }
  }

  /** Moves an item up or down one slot in priority order and persists the page slice rank. */
  movePriority(area: PracticeAreaAdminItem, direction: 'up' | 'down'): void {
    if (!this.canReorder()) { this.toast.info('Clear filters and sort by Priority (Asc) to reorder items.'); return; }
    const list = this.enrichedAreas();
    const currentIndex = list.findIndex(a => a.id === area.id);
    if (currentIndex === -1) return;
    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= list.length) { this.toast.info(direction === 'up' ? 'Already at the top of the list' : 'Already at the bottom of the list'); return; }
    const plan = buildReorderedSlice(list, this.areas(), currentIndex, targetIndex, this.page(), this.limit());
    this.persistReorder(plan, `Moved "${area.name}" to Priority #${plan?.targetRank}`, 'Failed to save new order');
  }

  /** Applies a drag-and-drop row reorder within the current page slice. */
  applyDrop(targetIndex: number): void {
    const sourceIndex = this.draggedIndex();
    this.draggedIndex.set(null);
    if (sourceIndex === null || sourceIndex === targetIndex) return;
    const plan = buildReorderedSlice(this.enrichedAreas(), this.areas(), sourceIndex, targetIndex, this.page(), this.limit());
    this.persistReorder(plan, `"${plan?.moved.name}" is now Priority #${plan?.targetRank}`, 'Failed to persist order');
  }

  private persistReorder(
    plan: ReturnType<typeof buildReorderedSlice>,
    successMsg: string,
    errorMsg: string
  ): void {
    if (!plan) return;
    this.areas.set(plan.nextAreas);
    this.api.reorderPracticeAreas(plan.payload, plan.offset).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => this.toast.success(successMsg),
      error: () => { this.toast.error(errorMsg); this.loadAreas(); }
    });
  }

  pinToTop(area: PracticeAreaAdminItem): void {
    if (!area?.id || this.isMutating(area.id)) return;
    this.setAreaMutating(area.id, true);
    if ((area.sortOrder || 0) > 0) {
      this.api.updatePracticeArea(area.id, { sortOrder: 0 }).pipe(takeUntil(this.destroy$)).subscribe({
        next: () => { this.setAreaMutating(area.id, false); this.toast.success(`Removed priority pin for "${area.name}"`); this.loadAreas(); },
        error: () => { this.setAreaMutating(area.id, false); this.toast.error('Failed to unpin'); }
      });
    } else {
      this.api.pinPracticeAreaToTop(area.id).pipe(takeUntil(this.destroy$)).subscribe({
        next: (res) => { this.setAreaMutating(area.id, false); this.toast.success(res?.message || `Pinned "${area.name}" to Top (#1 Priority)`); this.loadAreas(); },
        error: () => { this.setAreaMutating(area.id, false); this.toast.error('Failed to pin to top'); }
      });
    }
  }

  autoSequenceAll(): void {
    if (this.isBulkMutating()) return;
    if (!this.canReorder()) { this.toast.info('Clear filters and sort by Priority (Asc) before auto-sequencing.'); return; }
    const totalCount = this.total() || this.enrichedAreas().length;
    if (totalCount === 0) return;
    this.dialog.confirm({
      title: `Auto-Sequence ${totalCount} Practice Areas?`,
      message: `This will sequentially assign priority ranks (#1 to #${totalCount}) across the catalog.`,
      confirmText: 'Sequence All', cancelText: 'Cancel', type: 'info'
    }).then(confirmed => {
      if (!confirmed || this.isBulkMutating()) return;
      this.isBulkMutating.set(true);
      this.api.autoSequencePracticeAreas().pipe(takeUntil(this.destroy$)).subscribe({
        next: (res) => { this.isBulkMutating.set(false); this.toast.success(res?.message || `Sequenced ${totalCount} practice areas (#1 to #${totalCount})`); this.loadAreas(); },
        error: () => { this.isBulkMutating.set(false); this.toast.error('Failed to save sequential ordering'); this.loadAreas(); }
      });
    });
  }

  deleteArea(area: PracticeAreaAdminItem): void {
    if (!area?.id || this.isMutating(area.id)) return;
    this.dialog.danger(`Delete "${area.name}"?`, 'This action cannot be undone. The practice area will be permanently removed from the public portal.', 'Delete', 'Cancel')
      .then(confirmed => {
        if (!confirmed || this.isMutating(area.id)) return;
        const deletingLast = this.enrichedAreas().length <= 1 && this.page() > 1;
        this.setAreaMutating(area.id, true);
        this.api.deletePracticeArea(area.id).pipe(takeUntil(this.destroy$)).subscribe({
          next: () => {
            this.setAreaMutating(area.id, false);
            this.toast.success('Practice area deleted');
            if (deletingLast) this.page.set(this.page() - 1);
            this.loadAreas();
            if (this.lookupAreas().length > 0) this.loadLookup();
            this.loadAnalytics();
          },
          error: () => { this.setAreaMutating(area.id, false); this.toast.error('Failed to delete practice area'); }
        });
      });
  }

  /** Populates default search aliases on catalog entries that currently have none. */
  backfillAliases(): void {
    if (this.isBackfilling()) return;
    this.isBackfilling.set(true);
    this.api.backfillPracticeAreaAliases().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        this.isBackfilling.set(false);
        if (res.updatedCount === 0) {
          this.toast.info('All canonical practice areas already have default aliases.');
          return;
        }
        this.toast.success(res.message || 'Aliases backfilled successfully');
        this.loadAreas();
        if (this.lookupAreas().length > 0) this.loadLookup();
        this.loadAnalytics();
      },
      error: () => {
        this.isBackfilling.set(false);
        this.toast.error('Failed to backfill default aliases');
      }
    });
  }

  async handleExportConfirm(config: ExportConfig): Promise<void> {
    if (this.isExporting()) return;
    this.isExporting.set(true);
    try {
      const msg = await exportPracticeAreasCatalog({
        api: this.api, config, enrichedAreas: this.enrichedAreas(), currentAreasCount: this.areas().length,
        selectedIds: this.selectedIds(), isFilterActive: this.isFilterActive(), totalFiltered: this.total(),
        totalCatalog: this.totalAreasCount(), buildListParams: (p, l) => this.buildListParams(p, l)
      });
      if (!msg) this.toast.warning('No practice areas available to export.');
      else this.toast.success(msg);
    } catch (err: unknown) {
      this.toast.error(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      this.isExporting.set(false);
      this.isExportModalOpen.set(false);
    }
  }

  // ── Overlays & Navigation Helpers ──

  /** Opens the public citizen portal page for a published practice area. */
  openLivePortal(area: PracticeAreaAdminItem): void {
    if (!area?.id) return;
    if (area.isPublished === false) {
      this.toast.warning(`"${area.name}" is a Draft and hidden from citizens. Publish it first to view live.`);
      return;
    }
    const popup = window.open(
      `${environment.userAppUrl}/specializations?area=${encodeURIComponent(area.id)}`,
      '_blank',
      'noopener,noreferrer'
    );
    if (!popup) {
      this.toast.warning('Popup blocked by browser. Allow popups to preview on citizen portal.');
    }
  }
  openPreview(area: PracticeAreaAdminItem, updateUrl = true, tab: PreviewDrawerTab = 'overview'): void {
    this.previewInitialTab.set(tab); this.previewArea.set(area); this.previewDrawerOpen.set(true);
    if (updateUrl && (area.id || area._id)) this.syncUrlPreview((area.id || area._id)!);
  }
  closePreview(updateUrl = true): void { this.previewDrawerOpen.set(false); this.previewArea.set(null); if (updateUrl) this.syncUrlPreview(null); }
  syncUrlPreview(areaId: string | null): void {
    this.router.navigate([], { relativeTo: this.route, queryParams: { area: areaId || null, inspect: null, id: null }, queryParamsHandling: 'merge' });
  }
  openAnalyticsPreview(deficit: { id: string }): void { this.resolveAnalyticsTarget(deficit, 'Failed to load practice area preview', a => this.openPreview(a)); }
  openAnalyticsEdit(deficit: { id: string }): void { this.resolveAnalyticsTarget(deficit, 'Failed to load practice area for editing', a => this.openEdit(a)); }
  private resolveAnalyticsTarget(deficit: { id: string }, errorMessage: string, onResolved: (area: PracticeAreaAdminItem) => void): void {
    const localMatch = this.areas().find(a => a.id === deficit.id || a._id === deficit.id);
    if (localMatch) { onResolved(localMatch); return; }
    this.analyticsTargetSub?.unsubscribe();
    this.analyticsTargetSub = this.api.getPracticeArea(deficit.id).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => { if (res?.data) onResolved(sanitizePracticeArea(res.data)); },
      error: () => this.toast.error(errorMessage)
    });
  }

  openCreate(initialData?: Partial<PracticeAreaAdminItem>): void {
    this.editorMode.set('create'); this.editingArea.set(initialData ? (initialData as PracticeAreaAdminItem) : null); this.editorOpen.set(true);
  }
  openEdit(area: PracticeAreaAdminItem): void { this.editorMode.set('edit'); this.editingArea.set(area); this.editorOpen.set(true); }
  closeEditor(): void { this.editorOpen.set(false); this.editingArea.set(null); }

  onEditorSaved(savedArea?: PracticeAreaAdminItem | null): void {
    let refreshedPreview = false;
    if (savedArea) {
      const { nextAreas, merged } = mergeSavedAreaIntoList(this.areas(), savedArea);
      this.areas.set(nextAreas);
      const curPreview = this.previewArea();
      if (this.previewDrawerOpen() && curPreview && (curPreview.id === merged.id || (merged._id && curPreview._id === merged._id))) {
        this.previewArea.set({ ...curPreview, ...merged });
        this.previewRefreshTrigger.update(n => n + 1);
        refreshedPreview = true;
      }
      const curHistory = this.historyArea();
      if (this.historyModalOpen() && curHistory && (curHistory.id === merged.id || (merged._id && curHistory._id === merged._id))) {
        this.openHistory(merged);
      }
    }
    this.loadAreas(!refreshedPreview);
    if (this.lookupAreas().length > 0) this.loadLookup();
    this.loadAnalytics();
    if (this.activeTab() === 'analytics' || this.demandGapsLoaded) this.loadDemandGaps();
  }

  openHistory(area: PracticeAreaAdminItem): void {
    const targetId = area.id;
    this.historyArea.set(area); this.historyAreaName.set(area.name); this.historyLogs.set([]); this.isHistoryLoading.set(true); this.historyModalOpen.set(true);
    this.historyFetchSub?.unsubscribe();
    this.historyFetchSub = this.api.getPracticeAreaHistory(targetId).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => { if (this.historyArea()?.id === targetId) { this.historyLogs.set(cleanAuditLogs(res.data || [])); this.isHistoryLoading.set(false); } },
      error: () => { if (this.historyArea()?.id === targetId) { this.toast.error('Failed to load edit history'); this.isHistoryLoading.set(false); } }
    });
  }
  closeHistory(): void { this.historyModalOpen.set(false); this.historyArea.set(null); this.historyLogs.set([]); }
  openHistoryInDrawer(area: PracticeAreaAdminItem): void { this.closeHistory(); this.openPreview(area, true, 'history'); }
  editFromHistory(area: PracticeAreaAdminItem): void { this.closeHistory(); this.openEdit(area); }

  promptMapAlias(alias: string): void { this.selectedAliasToMap.set(alias); if (this.lookupAreas().length === 0) this.loadLookup(); }
  cancelMapAlias(): void { this.selectedAliasToMap.set(null); this.isMappingAlias.set(false); }
  confirmMapAlias(payload: { alias: string; areaId: string }): void {
    if (!payload.alias || !payload.areaId || this.isMappingAlias()) return;
    this.isMappingAlias.set(true);
    this.api.addPracticeAreaAlias(payload.areaId, payload.alias).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        this.toast.success(`Mapped alias "${payload.alias}"`);
        this.cancelMapAlias();
        if (Array.isArray(res?.data?.aliases)) this.patchLocalArea(payload.areaId, { aliases: res.data.aliases, ...(res.data.version ? { version: res.data.version } : {}) });
        if (this.lookupAreas().length > 0) this.loadLookup();
        this.loadAnalytics();
        if (this.activeTab() === 'analytics' || this.demandGapsLoaded) this.loadDemandGaps();
      },
      error: () => { this.toast.error('Failed to add alias'); this.isMappingAlias.set(false); }
    });
  }

  private resolveSuggestedCategory(): string {
    const existing = this.categories();
    const generalMatch = existing.find(c => /^(general practice|general)$/i.test(c.trim()));
    if (generalMatch) return generalMatch;
    return existing.length === 1 ? existing[0] : '';
  }

  createAreaFromGap(query: string): void {
    this.openCreate({
      name: titleCaseText(query),
      category: this.resolveSuggestedCategory(),
      description: `Comprehensive legal advisory and counsel in ${query}.`,
      aliases: [query]
    });
  }
  createAreaFromSpec(spec: string): void {
    this.openCreate({
      name: titleCaseText(spec),
      category: this.resolveSuggestedCategory(),
      description: `Verified specialized practice in ${spec}.`,
      aliases: [spec]
    });
  }
  openImportModal(): void { this.importModalOpen.set(true); }
  closeImportModal(): void { this.importModalOpen.set(false); }
  onImportCompleted(): void {
    this.loadAreas();
    if (this.lookupAreas().length > 0) this.loadLookup();
    this.loadAnalytics();
  }
  openExportModal(): void { this.isExportModalOpen.set(true); }
  closeActionMenu(): void { this.openActionMenuArea.set(null); }

  /** Resolves a deep-linked ?area= route parameter from loaded list or via single-area API fetch. */
  openAreaFromRoute(areaId: string, candidateList = this.areas()): void {
    const clean = String(areaId || '').trim();
    if (!clean) return;
    if (this.previewDrawerOpen() && (this.previewArea()?.id === clean || this.previewArea()?._id === clean)) return;

    this.routeAreaSub?.unsubscribe();
    const match = candidateList.find(a => a.id === clean || a._id === clean);
    if (match) {
      this.openPreview(match, false);
      return;
    }

    this.routeAreaSub = this.api.getPracticeArea(clean).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => { if (res?.data) this.openPreview(sanitizePracticeArea(res.data), false); },
      error: () => {
        this.toast.warning('Requested practice area could not be found.');
        this.syncUrlPreview(null);
      }
    });
  }

  cancelRouteAreaResolution(): void {
    this.routeAreaSub?.unsubscribe();
    this.pendingAreaId = null;
  }

  private syncOverlaysWithList(sanitized: PracticeAreaAdminItem[], syncOpenPreview: boolean): void {
    if (syncOpenPreview && this.previewDrawerOpen() && this.previewArea()) {
      const cur = this.previewArea()!;
      const match = sanitized.find(a => a.id === cur.id || (cur._id && a._id === cur._id));
      if (match) { this.previewArea.set({ ...match }); this.previewRefreshTrigger.update(n => n + 1); }
    }
    if (this.historyModalOpen() && this.historyArea()) {
      const cur = this.historyArea()!;
      const match = sanitized.find(a => a.id === cur.id || (cur._id && a._id === cur._id));
      if (match) this.historyArea.set({ ...match });
    }
  }

  resolvePendingArea(sanitized: PracticeAreaAdminItem[]): void {
    if (!this.pendingAreaId) return;
    const clean = this.pendingAreaId;
    this.pendingAreaId = null;
    this.openAreaFromRoute(clean, sanitized);
  }
}
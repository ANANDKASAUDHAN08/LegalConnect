import { Component, OnInit, OnDestroy, ViewChild, ChangeDetectionStrategy, ChangeDetectorRef, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { AdminApiService } from '../../core/admin-api.service';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';
import { TooltipDirective } from '../../shared/directives/tooltip.directive';
import { ToastService } from '../../shared/services/toast.service';
import { DialogService } from '../../shared/services/dialog.service';
import { AdminReviewItem } from '../../core/models/admin.models';
import { ActivatedRoute, Params, Router, RouterLink } from '@angular/router';
import { SelectComponent, SelectOption } from '../../shared/components/select/select.component';
import { Subscription } from 'rxjs';
import { smartLoading } from '../../core/utils/smart-loading.operator';
import { ActionMenuComponent } from '../../shared/components/action-menu/action-menu.component';
import { PaginationComponent } from '../../shared/components/pagination/pagination.component';
import { ColumnCustomizerComponent, ColumnDef } from '../../shared/components/column-customizer/column-customizer.component';
import { AdminSearchInputComponent, AdminEmptyStateComponent } from '../../shared/components/data-table/data-table-helpers.component';
import { DateRangePickerComponent, DateRangeEvent } from '../../shared/components/date-range-picker/date-range-picker.component';
import { TableSelection, sortByField, handleTableKeyboardNav } from '../../core/utils/table.utils';
import { SwrCacheService } from '../../core/services/admin-swr-cache.service';
import { maskPhone, maskEmail } from '../../core/utils/security-utils';
import { AdminIconComponent } from '../../shared/components/icon/icon.component';
import { ExportModalComponent, ExportConfig } from '../../shared/components/export-modal/export-modal.component';
import { CsvExporter } from '../../core/utils/csv-exporter';

import { AdminSavedViewsComponent } from '../../shared/components/saved-views/saved-views.component';
import { AdminActiveFiltersBarComponent } from '../../shared/components/active-filters-bar/active-filters-bar.component';

@Component({
  selector: 'admin-reviews',
  standalone: true,
  imports: [
    CommonModule, FormsModule, RouterLink, SkeletonComponent, TooltipDirective, SelectComponent,
    ActionMenuComponent, PaginationComponent, ColumnCustomizerComponent,
    AdminSearchInputComponent, AdminEmptyStateComponent, DateRangePickerComponent,
    ExportModalComponent, AdminSavedViewsComponent, AdminIconComponent, AdminActiveFiltersBarComponent
  ],
  templateUrl: './reviews.component.html',
  styleUrl: './reviews.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ReviewsComponent implements OnInit, OnDestroy {
  maskPhone = maskPhone;
  maskEmail = maskEmail;
  reviews: AdminReviewItem[] = [];
  isLoading = false;
  isInitialLoad = true;
  private routeSub?: Subscription;

  // Sorting state matching Users/Lawyers page
  sortBy = 'createdAt';
  sortOrder: 'asc' | 'desc' = 'desc';

  // Pagination matching Users/Lawyers page
  pagination = { page: 1, limit: 10, total: 0, pages: 1 };

  // Filters
  ratingFilter = '';
  moderationFilter = '';
  search = '';

  // Date range filter matching Users/Lawyers/Support
  startDate = '';
  endDate = '';

  get activeMetricCard(): 'all' | 'approved' | 'pending' | 'flagged' | 'hidden' {
    if (this.moderationFilter === 'Approved') return 'approved';
    if (this.moderationFilter === 'Pending') return 'pending';
    if (this.moderationFilter === 'Flagged') return 'flagged';
    if (this.moderationFilter === 'Hidden') return 'hidden';
    return 'all';
  }

  // Column Customizer setup matching Users/Lawyers page
  columnDefs: ColumnDef[] = [
    { key: 'reviewer', label: 'Reviewer Details' },
    { key: 'target', label: 'Target Advocate' },
    { key: 'rating', label: 'Star Rating' },
    { key: 'comment', label: 'Feedback Comment' },
    { key: 'status', label: 'Moderation Status' },
    { key: 'submitted', label: 'Submitted Date' }
  ];

  columnVisibility: Record<string, boolean> = {
    reviewer: true,
    target: true,
    rating: true,
    comment: true,
    status: true,
    submitted: true
  };

  get isNoColumnsVisible(): boolean {
    return Object.values(this.columnVisibility).every(v => !v);
  }

  get isAnyColumnHidden(): boolean {
    return Object.values(this.columnVisibility).some(v => !v);
  }

  get hasQueryFilter(): boolean {
    return !!(this.search || this.ratingFilter || this.moderationFilter || this.startDate || this.endDate || this.isAnyColumnHidden);
  }

  resetColumnVisibility(): void {
    const keys = Object.keys(this.columnVisibility);
    const reset: Record<string, boolean> = {};
    keys.forEach(k => reset[k] = true);
    this.columnVisibility = reset;
    this.cdr.markForCheck();
  }

  // Inspection Modal
  selectedReview: AdminReviewItem | null = null;
  flagReasonInput = '';

  // Bulk Selection
  selectedReviewIds: Set<number> = new Set();

  // Floating Action Menu ViewChild
  @ViewChild('actionMenu') actionMenuRef!: ActionMenuComponent;
  openActionMenuId: number | null = null;

  ratingOptions: SelectOption[] = [
    { label: 'All Ratings', value: '', icon: 'info', color: '#38bdf8' },
    { label: '5 Stars Only', value: '5', icon: 'star', color: '#f59e0b' },
    { label: '4 Stars Only', value: '4', icon: 'star', color: '#f59e0b' },
    { label: '3 Stars Only', value: '3', icon: 'star', color: '#eab308' },
    { label: '2 Stars Only', value: '2', icon: 'star', color: '#f97316' },
    { label: '1 Star Only', value: '1', icon: 'star', color: '#ef4444' }
  ];

  moderationOptions: SelectOption[] = [
    { label: 'All Moderation Statuses', value: '', icon: 'info', color: '#38bdf8' },
    { label: 'Approved & Public', value: 'Approved', icon: 'check', color: '#10b981' },
    { label: 'Pending Audit Queue', value: 'Pending', icon: 'clock', color: '#f59e0b' },
    { label: 'Flagged / Quarantined', value: 'Flagged', icon: 'shield', color: '#f43f5e' },
    { label: 'Hidden / Rejected', value: 'Hidden', icon: 'archive', color: '#64748b' }
  ];

  selection = new TableSelection<number>();

  get reviewIds(): number[] {
    return this.reviews.map(r => r.id);
  }

  get isAllPageSelected(): boolean {
    return this.reviews.length > 0 && this.reviews.every(r => this.selection.isSelected(r.id));
  }

  isAllSelected(): boolean {
    return this.isAllPageSelected;
  }

  toggleSelectAll(event?: Event): void {
    if (this.isAllPageSelected) {
      this.selection.clear();
    } else {
      this.reviews.forEach(r => this.selection.selectedIds.add(r.id));
    }
    this.cdr.markForCheck();
  }

  constructor(
    private api: AdminApiService,
    private toast: ToastService,
    private dialog: DialogService,
    private route: ActivatedRoute,
    private router: Router,
    public swrCache: SwrCacheService,
    private cdr: ChangeDetectorRef
  ) { }

  ngOnInit(): void {
    this.routeSub = this.route.queryParams.subscribe((params: Params) => {
      this.ratingFilter = params['rating'] || '';
      this.moderationFilter = params['moderation'] || (
        params['card'] === 'approved' ? 'Approved' :
          params['card'] === 'pending' ? 'Pending' :
            params['card'] === 'flagged' ? 'Flagged' :
              params['card'] === 'hidden' ? 'Hidden' : ''
      );
      this.search = params['search'] || '';
      this.startDate = params['startDate'] || '';
      this.endDate = params['endDate'] || '';
      this.sortBy = params['sort'] || 'createdAt';
      this.sortOrder = params['sortOrder'] || 'desc';
      this.pagination.page = parseInt(params['page'], 10) || 1;
      if (params['limit']) {
        const l = parseInt(params['limit'], 10);
        if (!isNaN(l) && l > 0) this.pagination.limit = l;
      }
      this.cdr.markForCheck();
      this.fetchReviews();
    });
  }

  ngOnDestroy(): void {
    if (this.rowClickTimeout) {
      clearTimeout(this.rowClickTimeout);
    }
    this.routeSub?.unsubscribe();
  }

  focusedRowIndex = -1;

  @HostListener('window:keydown', ['$event'])
  handleKeyboardShortcut(event: KeyboardEvent): void {
    handleTableKeyboardNav(event, {
      getListLength: () => this.reviews.length,
      getFocusedIndex: () => this.focusedRowIndex,
      setFocusedIndex: (idx) => { this.focusedRowIndex = idx; this.cdr.markForCheck(); },
      onEnter: (idx) => { if (this.reviews[idx]) this.openInspectionModal(this.reviews[idx]); },
      onEscape: () => { this.selectedReview = null; this.openActionMenuId = null; this.cdr.markForCheck(); }
    });
  }

  openInspectionModal(review: AdminReviewItem): void {
    this.selectedReview = review;
    this.cdr.markForCheck();
  }

  private updateUrlParams(): void {
    const queryParams: Params = {};
    if (this.search) queryParams['search'] = this.search;
    if (this.ratingFilter) queryParams['rating'] = this.ratingFilter;
    if (this.moderationFilter) queryParams['moderation'] = this.moderationFilter;
    if (this.startDate) queryParams['startDate'] = this.startDate;
    if (this.endDate) queryParams['endDate'] = this.endDate;
    if (this.sortBy && this.sortBy !== 'createdAt') queryParams['sort'] = this.sortBy;
    if (this.sortOrder && this.sortOrder !== 'desc') queryParams['sortOrder'] = this.sortOrder;
    if (this.pagination.page > 1) queryParams['page'] = this.pagination.page;
    if (this.pagination.limit && this.pagination.limit !== 10) queryParams['limit'] = this.pagination.limit;

    this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      replaceUrl: true
    });
  }

  get isFilterActive(): boolean {
    return this.hasQueryFilter;
  }

  toggleMetricFilter(type: 'all' | 'approved' | 'pending' | 'flagged' | 'hidden'): void {
    if (this.activeMetricCard === type && type !== 'all') {
      this.moderationFilter = '';
    } else {
      if (type === 'approved') this.moderationFilter = 'Approved';
      else if (type === 'pending') this.moderationFilter = 'Pending';
      else if (type === 'flagged') this.moderationFilter = 'Flagged';
      else if (type === 'hidden') this.moderationFilter = 'Hidden';
      else this.moderationFilter = '';
    }
    this.onFilterChange();
  }

  onDateRangeChange(event: DateRangeEvent): void {
    this.startDate = event.startDate || '';
    this.endDate = event.endDate || '';
    this.pagination.page = 1;
    this.updateUrlParams();
  }

  refreshData(): void {
    this.swrCache.invalidate('reviews');
    this.fetchReviews();
  }

  onSearchChange(query: string): void {
    this.search = query;
    this.pagination.page = 1;
    this.updateUrlParams();
  }

  removeFilter(type: string): void {
    if (type === 'search') this.search = '';
    if (type === 'rating') this.ratingFilter = '';
    if (type === 'moderation') this.moderationFilter = '';
    if (type === 'dateRange') { this.startDate = ''; this.endDate = ''; }
    this.pagination.page = 1;
    this.updateUrlParams();
  }

  get activeFilterPills(): { key: 'search' | 'rating' | 'moderation' | 'dateRange'; label: string }[] {
    const pills: { key: 'search' | 'rating' | 'moderation' | 'dateRange'; label: string }[] = [];
    if (this.search) pills.push({ key: 'search', label: `Search: "${this.search}"` });
    if (this.ratingFilter) pills.push({ key: 'rating', label: `Rating: ${this.ratingFilter} Stars` });
    if (this.moderationFilter) pills.push({ key: 'moderation', label: `Status: ${this.moderationFilter}` });
    if (this.startDate || this.endDate) pills.push({ key: 'dateRange', label: `Date: ${this.startDate || '...'} to ${this.endDate || '...'}` });
    return pills;
  }

  onFilterChange(): void {
    this.pagination.page = 1;
    this.updateUrlParams();
  }

  private updateDropdownCounts(): void {
    const total = this.pagination.total || this.reviews.length;
    const approved = this.reviews.filter(r => r.moderationStatus === 'Approved' || (!r.moderationStatus && r.rating >= 4)).length;
    const pending = this.reviews.filter(r => r.moderationStatus === 'Pending' || (!r.moderationStatus && r.rating === 3)).length;
    const flagged = this.reviews.filter(r => r.moderationStatus === 'Flagged' || (!r.moderationStatus && r.rating <= 2)).length;
    const hidden = this.reviews.filter(r => r.moderationStatus === 'Hidden').length;

    this.moderationOptions = [
      { label: 'All Moderation Statuses', value: '', icon: 'info', color: '#38bdf8', count: total },
      { label: 'Approved & Public', value: 'Approved', icon: 'check', color: '#10b981', count: approved },
      { label: 'Pending Audit Queue', value: 'Pending', icon: 'clock', color: '#f59e0b', count: pending },
      { label: 'Flagged / Quarantined', value: 'Flagged', icon: 'shield', color: '#f43f5e', count: flagged },
      { label: 'Hidden / Rejected', value: 'Hidden', icon: 'archive', color: '#64748b', count: hidden }
    ];
  }

  get activeQueryParamsObj(): Record<string, string> {
    const obj: Record<string, string> = {};
    if (this.ratingFilter) obj['rating'] = this.ratingFilter;
    if (this.moderationFilter) obj['moderation'] = this.moderationFilter;
    if (this.search) obj['search'] = this.search;
    if (this.startDate) obj['startDate'] = this.startDate;
    if (this.endDate) obj['endDate'] = this.endDate;
    if (this.sortBy && this.sortBy !== 'createdAt') obj['sort'] = this.sortBy;
    if (this.sortOrder && this.sortOrder !== 'desc') obj['sortOrder'] = this.sortOrder;
    return obj;
  }

  onSavedViewApply(savedParams: Record<string, string>): void {
    this.ratingFilter = savedParams?.['rating'] || '';
    this.moderationFilter = savedParams?.['moderation'] || '';
    this.search = savedParams?.['search'] || '';
    this.startDate = savedParams?.['startDate'] || '';
    this.endDate = savedParams?.['endDate'] || '';
    this.sortBy = savedParams?.['sort'] || 'createdAt';
    this.sortOrder = savedParams?.['sortOrder'] === 'asc' ? 'asc' : 'desc';
    this.pagination.page = 1;
    this.updateUrlParams();
    this.cdr.markForCheck();
  }

  resetFilters(): void {
    this.search = '';
    this.ratingFilter = '';
    this.moderationFilter = '';
    this.startDate = '';
    this.endDate = '';
    this.sortBy = 'createdAt';
    this.sortOrder = 'desc';
    this.pagination.page = 1;
    this.resetColumnVisibility();
    this.selection.clear();
    this.updateUrlParams();
  }

  onColumnVisibilityChange(visibility: Record<string, boolean>): void {
    this.columnVisibility = visibility;
    this.cdr.markForCheck();
  }

  onSortChange(event: { key: string; order: 'asc' | 'desc' }): void {
    this.sortBy = event.key;
    this.sortOrder = event.order;
    this.pagination.page = 1;
    this.swrCache.invalidate('reviews');
    this.updateUrlParams();
  }

  sortData(list: AdminReviewItem[]): AdminReviewItem[] {
    return sortByField(list, this.sortBy, this.sortOrder, {
      rating: (r: AdminReviewItem) => Number(r.rating) || 0
    });
  }

  fetchReviews(): void {
    const params = {
      rating: this.ratingFilter ? Number(this.ratingFilter) : undefined,
      moderationStatus: this.moderationFilter || undefined,
      search: this.search || undefined,
      startDate: this.startDate || undefined,
      endDate: this.endDate || undefined,
      sort: this.sortBy,
      sortOrder: this.sortOrder,
      page: this.pagination.page,
      limit: this.pagination.limit
    };

    interface ReviewListPayload {
      data?: AdminReviewItem[];
      items?: AdminReviewItem[];
      pagination?: { page?: number; limit?: number; total?: number; totalItems?: number; pages?: number; totalPages?: number };
    }

    // 0ms Instant SWR Cache Hydration
    const cached = this.swrCache.get<{ data?: AdminReviewItem[]; pagination?: { page: number; limit: number; total: number; pages: number } }>('reviews', params);
    if (cached) {
      this.reviews = this.sortData(cached.data || []);
      if (cached.pagination) this.pagination = cached.pagination;
      this.isInitialLoad = false;
      this.isLoading = false;
      this.cdr.markForCheck();
    }

    const showLoader = this.isInitialLoad && !cached;

    this.api.getReviews(params).pipe(
      smartLoading((val: boolean) => { this.isLoading = val; this.cdr.markForCheck(); }, showLoader)
    ).subscribe({
      next: (res: ReviewListPayload | AdminReviewItem[]) => {
        const envelope = Array.isArray(res) ? null : res;
        const rawItems = Array.isArray(res) ? res : (envelope?.data || envelope?.items || []);
        this.reviews = this.sortData(rawItems);
        const p = envelope?.pagination || {};
        const total = p.total ?? p.totalItems ?? this.reviews.length;
        const limit = p.limit || this.pagination.limit || 10;
        const pages = p.pages ?? p.totalPages ?? (Math.ceil(total / limit) || 1);
        const pageMeta = {
          page: p.page || this.pagination.page || 1,
          limit,
          total,
          pages
        };
        this.pagination = pageMeta;
        this.updateDropdownCounts();
        this.swrCache.set('reviews', params, { data: rawItems, pagination: pageMeta });
        this.isInitialLoad = false;
        this.cdr.markForCheck();
      },
      error: (err: HttpErrorResponse) => {
        if (!cached) {
          this.toast.error(err?.error?.message || 'Failed to load reviews.');
        }
        this.isInitialLoad = false;
        this.cdr.markForCheck();
      }
    });
  }

  onPageChange(page: number): void {
    this.pagination.page = page;
    this.updateUrlParams();
    this.fetchReviews();
  }

  onLimitChange(limit: number): void {
    this.pagination.limit = Number(limit) || 10;
    this.pagination.page = 1;
    this.updateUrlParams();
    this.fetchReviews();
  }

  get totalReviewsCount(): number {
    return this.pagination.total || this.reviews.length;
  }

  get averageRating(): string {
    if (this.reviews.length === 0) return '0.0';
    const sum = this.reviews.reduce((acc, r) => acc + r.rating, 0);
    return (sum / this.reviews.length).toFixed(1);
  }

  get pendingAuditCount(): number {
    return this.reviews.filter(r => r.moderationStatus === 'Pending' || (r.rating === 3 && !r.moderationStatus)).length;
  }

  get flaggedCount(): number {
    return this.reviews.filter(r => r.moderationStatus === 'Flagged').length;
  }

  get verifiedClientCount(): number {
    return this.reviews.filter(r => !!r.consultationId).length;
  }

  getRatingCount(star: number): number {
    return this.reviews.filter(r => r.rating === star).length;
  }

  getRatingPercentage(star: number): number {
    if (this.reviews.length === 0) return 0;
    return Math.round((this.getRatingCount(star) / this.reviews.length) * 100);
  }

  getReviewerInitial(rev: AdminReviewItem): string {
    const name = rev.userName || rev.userRole || 'A';
    return name.trim().charAt(0).toUpperCase();
  }

  getReviewerName(rev: AdminReviewItem): string {
    if (rev.userName && rev.userName.trim()) {
      return rev.userName;
    }
    return 'Anonymous Client';
  }

  private rowClickTimeout: ReturnType<typeof setTimeout> | null = null;

  onRowClick(id: number): void {
    if (this.rowClickTimeout) {
      clearTimeout(this.rowClickTimeout);
    }
    this.rowClickTimeout = setTimeout(() => {
      this.toggleReviewSelection(id);
      this.rowClickTimeout = null;
      this.cdr.markForCheck();
    }, 250);
  }

  onRowDblClick(rev: AdminReviewItem): void {
    if (this.rowClickTimeout) {
      clearTimeout(this.rowClickTimeout);
      this.rowClickTimeout = null;
    }
    this.openInspectModal(rev);
  }

  // Inspection Modal
  selectedPolicyReason = 'POLICY-101';
  redactInputText = '';
  auditLogs: Array<{ id?: number | string; action?: string; performedBy?: string; adminEmail?: string; reasonCode?: string; notes?: string; createdAt?: string; timestamp?: string }> = [];
  isLoadingAuditHistory = false;
  activeDrawerTab: 'overview' | 'redact' | 'dispute' | 'history' = 'overview';

  policyOptions: SelectOption[] = [
    { value: 'POLICY-101', label: '[POLICY-101] Profanity, Libel & Harassment', icon: 'warning', color: '#f43f5e' },
    { value: 'POLICY-102', label: '[POLICY-102] Unverified Consultation / Non-Client', icon: 'user', color: '#f59e0b' },
    { value: 'POLICY-103', label: '[POLICY-103] Confidential Case / Privileged Data', icon: 'shield', color: '#38bdf8' },
    { value: 'POLICY-104', label: '[POLICY-104] Brigading / Bot Velocity Suspicion', icon: 'zap', color: '#a855f7' },
    { value: 'CUSTOM', label: 'Custom Moderation Reason...', icon: 'file-text', color: '#94a3b8' }
  ];

  policyPresets = [
    { code: 'POLICY-101', label: '[POLICY-101] Profanity, Libel & Harassment' },
    { code: 'POLICY-102', label: '[POLICY-102] Unverified Consultation / Non-Client' },
    { code: 'POLICY-103', label: '[POLICY-103] Confidential Case / Privileged Data' },
    { code: 'POLICY-104', label: '[POLICY-104] Brigading / Bot Velocity Suspicion' },
    { code: 'CUSTOM', label: 'Custom Moderation Reason...' }
  ];

  openInspectModal(rev: AdminReviewItem): void {
    this.selectedReview = { ...rev };
    this.flagReasonInput = rev.flagReason || '';
    this.redactInputText = rev.redactedContent || rev.content || rev.comment || '';
    this.activeDrawerTab = 'overview';
    this.auditLogs = [];
    this.closeActionMenu();
    this.loadAuditHistory(rev.id);
  }

  closeInspectModal(): void {
    this.selectedReview = null;
    this.flagReasonInput = '';
    this.redactInputText = '';
    this.auditLogs = [];
  }

  loadAuditHistory(reviewId: number): void {
    this.isLoadingAuditHistory = true;
    this.api.getReviewAuditHistory(reviewId).subscribe({
      next: (res) => {
        const envelope = Array.isArray(res) ? null : res;
        this.auditLogs = Array.isArray(res) ? res : (envelope?.data || envelope?.items || []);
        this.isLoadingAuditHistory = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.isLoadingAuditHistory = false;
        this.cdr.markForCheck();
      }
    });
  }

  saveRedactedContent(): void {
    if (!this.selectedReview || !this.redactInputText.trim()) return;
    this.api.redactReviewContent(this.selectedReview.id, {
      redactedContent: this.redactInputText.trim(),
      reasonCode: this.selectedPolicyReason,
      notes: this.flagReasonInput || 'Sanitized by moderator'
    }).subscribe({
      next: () => {
        this.toast.success('Review content sanitized & saved.');
        if (this.selectedReview) {
          this.selectedReview.redactedContent = this.redactInputText.trim();
        }
        this.fetchReviews();
        this.loadAuditHistory(this.selectedReview!.id);
        this.cdr.markForCheck();
      },
      error: (err: HttpErrorResponse) => this.toast.error(err?.error?.message || 'Failed to sanitize review content.')
    });
  }

  autoSanitizeCurrentReview(): void {
    if (!this.redactInputText || !this.redactInputText.trim()) return;

    this.api.autoSanitizeReviewContent(this.redactInputText.trim()).subscribe({
      next: (res: { sanitizedText?: string; hasPii?: boolean; detectedTypes?: string[] }) => {
        if (res && res.sanitizedText) {
          this.redactInputText = res.sanitizedText;
          if (res.hasPii && res.detectedTypes && res.detectedTypes.length > 0) {
            this.toast.success(`Auto-redacted: ${res.detectedTypes.join(', ')}`);
          } else {
            this.toast.info('No PII or confidential patterns detected in text.');
          }
          this.cdr.markForCheck();
        }
      },
      error: (err: HttpErrorResponse) => this.toast.error(err?.error?.message || 'Failed to run auto-sanitizer.')
    });
  }

  resolveDispute(decision: 'Upheld' | 'Rejected'): void {
    if (!this.selectedReview) return;
    this.api.resolveReviewDispute(this.selectedReview.id, {
      decision,
      rationale: this.flagReasonInput || `Dispute resolved as ${decision}`
    }).subscribe({
      next: () => {
        this.toast.success(`Dispute resolved as ${decision}.`);
        if (this.selectedReview) {
          this.selectedReview.isDisputeRequested = false;
          this.selectedReview.moderationStatus = decision === 'Upheld' ? 'Hidden' : 'Approved';
        }
        this.fetchReviews();
        this.closeInspectModal();
        this.cdr.markForCheck();
      },
      error: (err: HttpErrorResponse) => this.toast.error(err?.error?.message || 'Failed to resolve dispute.')
    });
  }

  getTimeSinceSubmission(dateStr: string): { label: string; status: 'green' | 'amber' | 'red' } {
    if (!dateStr) return { label: 'Unknown', status: 'green' };
    const created = new Date(dateStr).getTime();
    const now = Date.now();
    const hours = Math.floor((now - created) / (1000 * 60 * 60));
    if (hours < 24) return { label: `${hours}h ago`, status: 'green' };
    if (hours < 72) return { label: `${Math.floor(hours / 24)}d ago`, status: 'amber' };
    return { label: `${Math.floor(hours / 24)}d overdue`, status: 'red' };
  }

  updateModeration(rev: AdminReviewItem, status: 'Approved' | 'Pending' | 'Flagged' | 'Hidden', reason?: string): void {
    rev.moderationStatus = status;
    if (reason) rev.flagReason = reason;

    const reasonCode = this.selectedPolicyReason !== 'CUSTOM' ? this.selectedPolicyReason : 'MANUAL';

    this.api.updateReviewModeration(rev.id, { moderationStatus: status, flagReason: reason, reasonCode }).subscribe({
      next: () => {
        this.toast.success(`Review status updated to ${status}`);
        this.fetchReviews();
        if (this.selectedReview && this.selectedReview.id === rev.id) {
          this.loadAuditHistory(rev.id);
        }
        this.cdr.markForCheck();
      },
      error: (err: HttpErrorResponse) => this.toast.error(err?.error?.message || 'Failed to update review moderation status')
    });
  }

  approveAdvocateReply(rev: AdminReviewItem): void {
    rev.advocateReplyStatus = 'Approved';
    this.api.updateReviewModeration(rev.id, {
      moderationStatus: rev.moderationStatus || 'Approved',
      flagReason: rev.flagReason,
      advocateReplyStatus: 'Approved'
    }).subscribe({
      next: () => { this.toast.success('Advocate response approved for display'); this.cdr.markForCheck(); },
      error: (err: HttpErrorResponse) => this.toast.error(err?.error?.message || 'Failed to approve advocate response')
    });
  }

  deleteReview(id: number): void {
    this.dialog.confirm({
      title: 'Delete Review',
      message: 'Are you sure you want to permanently delete this client review? This action cannot be undone.',
      confirmText: 'Delete Permanently',
      cancelText: 'Cancel',
      type: 'danger'
    }).then(confirmed => {
      if (confirmed) {
        this.api.deleteReview(id).subscribe({
          next: () => {
            this.toast.success('Review deleted permanently.');
            this.reviews = this.reviews.filter(r => r.id !== id);
            this.closeInspectModal();
            this.cdr.markForCheck();
          },
          error: (err: HttpErrorResponse) => this.toast.error(err?.error?.message || 'Failed to delete review.')
        });
      }
    });
  }

  toggleSelectRow(id: number, event?: Event): void {
    if (event) event.stopPropagation();
    this.selection.toggle(id);
  }

  toggleReviewSelection(id: number, event?: Event): void {
    this.toggleSelectRow(id, event);
  }

  isReviewSelected(id: number): boolean {
    return this.selection.isSelected(id);
  }

  bulkUpdateModeration(status: 'Approved' | 'Hidden' | 'Flagged'): void {
    if (this.selection.isEmpty) return;
    const ids = this.selection.toArray();
    let count = 0;
    this.reviews.forEach(rev => {
      if (this.selection.isSelected(rev.id)) {
        rev.moderationStatus = status;
        count++;
        this.api.updateReviewModeration(rev.id, { moderationStatus: status }).subscribe({
          error: (err: HttpErrorResponse) => this.toast.error(err?.error?.message || 'Failed to update review.')
        });
      }
    });
    this.swrCache.invalidate('reviews');
    this.toast.success(`Bulk updated ${count} review(s) to ${status}.`);
    this.selection.clear();
  }

  // Floating Action Menu matching Users/Lawyers page
  getOpenActionReview(): AdminReviewItem | null {
    if (!this.openActionMenuId) return null;
    return this.reviews.find(r => r.id === this.openActionMenuId) || null;
  }

  getOpenActionItem(): AdminReviewItem | null {
    return this.getOpenActionReview();
  }

  toggleActionMenu(id: number, buttonEl: HTMLElement, event: Event): void {
    event.stopPropagation();
    if (this.openActionMenuId === id) {
      this.openActionMenuId = null;
      return;
    }
    this.openActionMenuId = id;
    if (this.actionMenuRef) {
      this.actionMenuRef.openAt(buttonEl);
    }
  }

  closeActionMenu(): void {
    this.openActionMenuId = null;
  }

  // Export Modal state & logic
  isExportModalOpen = false;
  isExporting = false;
  exportColumns = [
    { key: 'id', label: 'Review ID' },
    { key: 'userName', label: 'Reviewer Name' },
    { key: 'targetName', label: 'Target Advocate' },
    { key: 'rating', label: 'Star Rating' },
    { key: 'comment', label: 'Feedback Comment' },
    { key: 'moderationStatus', label: 'Moderation Status' },
    { key: 'createdAt', label: 'Submitted Date' }
  ];

  openExportModal(): void {
    this.isExportModalOpen = true;
    this.cdr.markForCheck();
  }

  closeExportModal(): void {
    this.isExportModalOpen = false;
    this.cdr.markForCheck();
  }

  handleExport(config: ExportConfig): void {
    if (this.isExporting) return;
    this.isExporting = true;

    let targetReviews = this.reviews;
    if (config.scope === 'selected' && this.selection.size > 0) {
      targetReviews = this.reviews.filter(r => this.selection.isSelected(r.id));
    }

    if (targetReviews.length === 0) {
      this.isExporting = false;
      this.toast.warning('No reviews available to export.');
      this.isExportModalOpen = false;
      this.cdr.markForCheck();
      return;
    }

    const selectedCols = config.columns || this.exportColumns.map(c => c.key);
    const headerLabelsMap: Record<string, string> = {
      id: 'Review ID',
      userName: 'Reviewer Name',
      targetName: 'Target Advocate',
      rating: 'Star Rating',
      comment: 'Feedback Comment',
      moderationStatus: 'Moderation Status',
      createdAt: 'Submitted Date'
    };

    const headers = selectedCols.map(key => headerLabelsMap[key] || key);
    const rows = targetReviews.map(rev => {
      const record = rev as unknown as Record<string, string | number | boolean | null | undefined>;
      return selectedCols.map(key => {
        let val = record[key] ?? '';
        if (key === 'userName') val = this.getReviewerName(rev);
        if (key === 'targetName') val = rev.targetName || rev.lawyerName || 'LegalConnect Platform';
        if (key === 'comment') val = rev.comment || rev.content || '';
        if (key === 'moderationStatus') val = rev.moderationStatus || 'Approved';
        return val;
      });
    });

    try {
      CsvExporter.export('reviews_export', headers, rows);
      this.toast.success(`Exported ${targetReviews.length} review(s) to CSV.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Export failed.';
      this.toast.error(msg);
    } finally {
      this.isExporting = false;
      this.isExportModalOpen = false;
      this.cdr.markForCheck();
    }
  }
}
import { Component, Input, Output, EventEmitter, signal, computed, OnChanges, SimpleChanges, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, Subscription } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { AdminIconComponent, IconName } from '../../../shared/components/icon/icon.component';
import { AdminScrollableTabsComponent } from '../../../shared/components/scrollable-tabs/scrollable-tabs.component';
import { SkeletonComponent } from '../../../shared/components/skeleton/skeleton.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import { AdminApiService } from '../../../core/admin-api.service';
import { ToastService } from '../../../shared/services/toast.service';
import { environment } from '../../../../environments/environment';
import { AuditTimelineComponent } from '../audit-timeline/audit-timeline.component';
import {
  AuditLogDto,
  PracticeAreaAdminItem,
  PracticeAreaResolvedAct,
  asIconName,
  getAccentClasses,
  isSensitiveArea
} from '../practice-areas.models';
import { cleanAuditLogs, describeAuditLog, AuditEntryView } from '../audit-log.utils';

/**
 * Slide-over consumer simulation & dossier preview drawer for Practice Areas.
 * Supports Statutory vs Plain-Citizen copy, EN/HI preview, Discreet mode simulation,
 * resolved Bare Acts, empanelled advocates, landmark decisions, and audit timeline.
 */
@Component({
  selector: 'practice-area-preview-drawer',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    AdminIconComponent,
    AdminScrollableTabsComponent,
    SkeletonComponent,
    TooltipDirective,
    AuditTimelineComponent
  ],
  templateUrl: './preview-drawer.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PreviewDrawerComponent implements OnChanges, OnDestroy {
  @Input() isOpen = false;
  @Input() area: PracticeAreaAdminItem | null = null;
  @Input() allAreas: PracticeAreaAdminItem[] = [];
  @Input() initialTab?: 'overview' | 'acts' | 'faqs' | 'procedure' | 'checklist' | 'lawyers' | 'landmarks' | 'history';
  @Input() refreshTrigger = 0;

  @Output() closed = new EventEmitter<void>();
  @Output() editRequested = new EventEmitter<PracticeAreaAdminItem>();
  @Output() previewNavigated = new EventEmitter<PracticeAreaAdminItem>();

  private destroy$ = new Subject<void>();
  private detailSub?: Subscription;
  private historySub?: Subscription;
  private lastAreaId: string | null = null;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  private inputAreaSignal = signal<PracticeAreaAdminItem | null>(null);
  private allAreasSignal = signal<PracticeAreaAdminItem[]>([]);

  readonly asIconName = asIconName;

  readonly tabList: Array<{ id: 'overview' | 'acts' | 'faqs' | 'procedure' | 'checklist' | 'lawyers' | 'landmarks' | 'history'; label: string; icon: IconName }> = [
    { id: 'overview', label: 'Overview', icon: 'layers' },
    { id: 'acts', label: 'Acts & Courts', icon: 'scale' },
    { id: 'faqs', label: 'FAQs', icon: 'help-circle' },
    { id: 'procedure', label: 'Procedure', icon: 'compass' },
    { id: 'checklist', label: 'Checklist', icon: 'check-square' },
    { id: 'lawyers', label: 'Advocates', icon: 'users' },
    { id: 'landmarks', label: 'Landmarks', icon: 'award' },
    { id: 'history', label: 'Audit History', icon: 'clock' }
  ];

  activeTab = signal<'overview' | 'acts' | 'faqs' | 'procedure' | 'checklist' | 'lawyers' | 'landmarks' | 'history'>('overview');
  jargonMode = signal<'legal' | 'simple'>('legal');
  lang = signal<'en' | 'hi'>('en');
  discreetPreview = signal<boolean>(false);
  enrichedArea = signal<PracticeAreaAdminItem | null>(null);
  isDetailLoading = signal(false);
  historyLogs = signal<AuditLogDto[]>([]);
  isHistoryLoading = signal(false);
  faqSearchQuery = signal<string>('');
  copiedSlug = signal(false);

  displayAreaSignal = computed(() => this.enrichedArea() || this.inputAreaSignal());
  isSensitiveDisplay = computed(() => {
    const area = this.displayAreaSignal();
    return area ? isSensitiveArea(area) : false;
  });
  auditEntries = computed<AuditEntryView[]>(() => this.historyLogs().map(describeAuditLog));

  filteredFaqs = computed(() => {
    const q = this.faqSearchQuery().trim().toLowerCase();
    const faqs = this.displayAreaSignal()?.faqs || [];
    if (!q) return faqs;
    return faqs.filter(f =>
      (f.q || '').toLowerCase().includes(q) ||
      (f.a || '').toLowerCase().includes(q) ||
      (f.q_hi || '').toLowerCase().includes(q) ||
      (f.a_hi || '').toLowerCase().includes(q)
    );
  });

  relatedAreas = computed(() => {
    const current = this.displayAreaSignal();
    if (!current) return [];
    return this.allAreasSignal()
      .filter(a => a.id !== current.id && a.category === current.category)
      .slice(0, 4);
  });

  readonly getAccentClasses = getAccentClasses;

  constructor(
    private api: AdminApiService,
    private toast: ToastService
  ) { }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['allAreas']) {
      this.allAreasSignal.set(this.allAreas || []);
    }
    if (changes['area']) {
      this.inputAreaSignal.set(this.area);
    }

    if (changes['isOpen'] && !this.isOpen) {
      this.detailSub?.unsubscribe();
      this.historySub?.unsubscribe();
      this.enrichedArea.set(null);
      this.historyLogs.set([]);
      this.isDetailLoading.set(false);
      this.isHistoryLoading.set(false);
      this.lastAreaId = null;
      return;
    }
    if (!this.area || !this.isOpen) return;

    const areaId = this.area.id;
    const openedFresh = !!(changes['isOpen'] && this.isOpen && !changes['isOpen'].previousValue);
    const switchedArea = areaId !== this.lastAreaId;

    if (openedFresh || switchedArea) {
      this.lastAreaId = areaId;
      this.activeTab.set(this.initialTab || 'overview');
      this.jargonMode.set('legal');
      this.lang.set('en');
      this.discreetPreview.set(false);
      this.faqSearchQuery.set('');
      this.enrichedArea.set(this.area);
      this.fetchDetail(areaId);
      this.fetchHistory(areaId);
    } else {
      if (changes['initialTab'] && this.initialTab) {
        this.activeTab.set(this.initialTab);
      }
      if (changes['area'] || changes['refreshTrigger']) {
        const prev = this.enrichedArea();
        this.enrichedArea.set(prev && prev.id === areaId ? { ...prev, ...this.area } : this.area);
        this.fetchDetail(areaId);
        this.fetchHistory(areaId);
      }
    }
  }

  ngOnDestroy(): void {
    if (this.copyTimer) {
      clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    this.detailSub?.unsubscribe();
    this.historySub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Loads full enriched dossier while guarding against out-of-order stale area responses. */
  private fetchDetail(areaId: string): void {
    this.detailSub?.unsubscribe();
    this.isDetailLoading.set(true);
    this.detailSub = this.api.getPracticeArea(areaId).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        const currentId = this.area?.id || this.area?._id;
        if (res?.data && (res.data.id === currentId || res.data._id === currentId)) {
          this.enrichedArea.set(res.data);
        }
        this.isDetailLoading.set(false);
      },
      error: () => {
        this.isDetailLoading.set(false);
        this.toast.error('Failed to load full practice area dossier');
      }
    });
  }

  /** Loads chronological editorial revision history while ignoring stale area switches. */
  private fetchHistory(areaId: string): void {
    this.historySub?.unsubscribe();
    this.isHistoryLoading.set(true);
    this.historySub = this.api.getPracticeAreaHistory(areaId).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        const currentId = this.area?.id || this.area?._id;
        if (areaId !== this.lastAreaId && areaId !== currentId) {
          return;
        }
        this.historyLogs.set(cleanAuditLogs(res?.data || []));
        this.isHistoryLoading.set(false);
      },
      error: () => {
        this.isHistoryLoading.set(false);
        this.toast.error('Failed to load audit revision history');
      }
    });
  }

  /** Copies the practice area URL slug and triggers toast confirmation. */
  copySlug(): void {
    const slug = this.displayArea?.id;
    if (!slug) return;
    if (!navigator.clipboard) {
      this.toast.error('Clipboard access is unavailable in this browser');
      return;
    }
    navigator.clipboard.writeText(slug).then(() => {
      this.copiedSlug.set(true);
      this.toast.success(`Copied slug "/${slug}"`);
      if (this.copyTimer) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => {
        this.copiedSlug.set(false);
        this.copyTimer = null;
      }, 2000);
    }).catch(() => {
      this.toast.error('Could not copy slug to clipboard');
    });
  }

  /** Opens the citizen portal view for published areas or warns when the area is still in Draft. */
  openLivePortal(): void {
    const area = this.displayArea;
    if (!area?.id) return;
    if (area.isPublished === false) {
      this.toast.warning(`"${area.name}" is a Draft and hidden from citizens. Publish it first to view live.`);
      return;
    }
    const url = `${environment.userAppUrl}/specializations?area=${encodeURIComponent(area.id)}`;
    const popup = window.open(url, '_blank', 'noopener,noreferrer');
    if (!popup) {
      this.toast.warning('Popup blocked by browser. Allow popups to preview on citizen portal.');
    }
  }

  close(): void {
    this.closed.emit();
  }

  requestEdit(): void {
    const area = this.displayArea;
    if (area) this.editRequested.emit(area);
  }

  navigateToPreview(area: PracticeAreaAdminItem): void {
    this.previewNavigated.emit(area);
  }

  getCtrPercent(area: PracticeAreaAdminItem | null): string {
    if (!area || !area.viewCount) return '0.0';
    return (((area.ctaCount || 0) / area.viewCount) * 100).toFixed(1);
  }

  get displayArea(): PracticeAreaAdminItem | null {
    return this.displayAreaSignal();
  }

  /** Returns server-resolved Bare Act links or falls back to typed placeholder entries while loading. */
  get previewResolvedActs(): PracticeAreaResolvedAct[] {
    const area = this.displayArea;
    if (!area) return [];
    if (Array.isArray(area.resolvedActs) && area.resolvedActs.length > 0) {
      return area.resolvedActs;
    }
    return (area.relevantActs || []).map(name => ({
      name,
      shortName: null,
      year: null,
      sectionCount: 0,
      deepLink: null,
      isResolved: false
    }));
  }
}
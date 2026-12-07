import { Component, Input, Output, EventEmitter, signal, computed, ChangeDetectionStrategy, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AdminIconComponent } from '../../../shared/components/icon/icon.component';
import { AdminEmptyStateComponent } from '../../../shared/components/data-table/data-table-helpers.component';
import { SkeletonComponent } from '../../../shared/components/skeleton/skeleton.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import { CsvExporter } from '../../../core/utils/csv-exporter';
import { ToastService } from '../../../shared/services/toast.service';
import {
  DrilldownFilterType,
  EnrichedPracticeArea,
  PracticeAreaAnalyticsData,
  PracticeDemandGap
} from '../practice-areas.models';

/**
 * Full-catalog intelligence, completeness matrix, advocate supply deficits,
 * unmatched specialization resolver, and citizen demand gap dashboard.
 */
@Component({
  selector: 'admin-practice-areas-analytics',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    AdminIconComponent,
    AdminEmptyStateComponent,
    SkeletonComponent,
    TooltipDirective
  ],
  templateUrl: './practice-areas-analytics.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PracticeAreasAnalyticsComponent {
  private toast = inject(ToastService);

  private analyticsSig = signal<PracticeAreaAnalyticsData | null>(null);
  private demandGapsSig = signal<PracticeDemandGap[]>([]);
  private fallbackAreasSig = signal<EnrichedPracticeArea[]>([]);

  @Input() set analytics(val: PracticeAreaAnalyticsData | null) {
    this.analyticsSig.set(val);
  }
  get analytics(): PracticeAreaAnalyticsData | null {
    return this.analyticsSig();
  }

  @Input() isAnalyticsLoading = false;
  @Input() analyticsError = false;
  @Input() isDemandGapsLoading = false;

  @Input() set demandGaps(val: PracticeDemandGap[]) {
    this.demandGapsSig.set(Array.isArray(val) ? val : []);
  }
  get demandGaps(): PracticeDemandGap[] {
    return this.demandGapsSig();
  }

  @Input() set fallbackAreas(val: EnrichedPracticeArea[]) {
    this.fallbackAreasSig.set(Array.isArray(val) ? val : []);
  }

  @Output() retryAnalytics = new EventEmitter<void>();
  @Output() drilldownFilter = new EventEmitter<DrilldownFilterType>();
  @Output() drilldownCategory = new EventEmitter<string>();
  @Output() switchViewTable = new EventEmitter<void>();
  @Output() openPreviewArea = new EventEmitter<{ id: string; name: string; category: string }>();
  @Output() openEditArea = new EventEmitter<{ id: string; name: string; category: string }>();
  @Output() promptMapAlias = new EventEmitter<string>();
  @Output() createAreaFromSpec = new EventEmitter<string>();
  @Output() createAreaFromGap = new EventEmitter<string>();
  @Output() backfillAliases = new EventEmitter<void>();
  @Output() dismissDemandGap = new EventEmitter<PracticeDemandGap>();

  unmatchedSpecSearch = signal('');

  analyticsTotalAreas = computed(() =>
    (this.analyticsSig()?.summary?.total ?? 0) || this.fallbackAreasSig().length
  );

  analyticsPublishedRate = computed(() => {
    const total = this.analyticsTotalAreas();
    const published =
      this.analyticsSig()?.summary?.published ??
      this.fallbackAreasSig().filter(a => a.isPublished).length;
    return total > 0 ? Math.round((published / total) * 100) : 0;
  });

  analyticsSpecMatchRate = computed(() => {
    const totalSpecs = this.analyticsSig()?.lawyerSpecializationCount || 0;
    const unmatched = this.analyticsSig()?.unmatchedSpecializations?.length || 0;
    if (totalSpecs === 0) return 100;
    return Math.max(0, Math.round(((totalSpecs - unmatched) / totalSpecs) * 100));
  });

  avgHealthScore = computed(() => {
    const serverScore = this.analyticsSig()?.completeness?.avgHealthScore;
    if (typeof serverScore === 'number') return serverScore;
    const arr = this.fallbackAreasSig();
    if (arr.length === 0) return 0;
    const sum = arr.reduce((acc, a) => acc + a.health.score, 0);
    return Math.round(sum / arr.length);
  });

  zeroAdvocatePublishedAreas = computed(() => {
    const serverList = this.analyticsSig()?.zeroAdvocatePublishedAreas;
    if (Array.isArray(serverList)) return serverList;
    return this.fallbackAreasSig().filter(a => a.isPublished && (a.advocateCount || 0) === 0);
  });

  lowHealthAreasCount = computed(() => {
    const serverCount = this.analyticsSig()?.completeness?.lowHealthUnder80Count;
    if (typeof serverCount === 'number') return serverCount;
    return this.fallbackAreasSig().filter(a => a.health.score < 80).length;
  });

  missingHindiCount = computed(() =>
    this.analyticsSig()?.completeness?.missingHindiCount ??
    this.fallbackAreasSig().filter(a => !a.name_hi || !a.description_hi).length
  );

  missingActsCount = computed(() =>
    this.analyticsSig()?.completeness?.missingActsCount ??
    this.fallbackAreasSig().filter(a => !a.relevantActs || a.relevantActs.length < 2).length
  );

  missingFaqsCount = computed(() =>
    this.analyticsSig()?.completeness?.missingFaqsCount ??
    this.fallbackAreasSig().filter(a => !a.faqs || a.faqs.length < 2).length
  );

  missingSimpleCount = computed(() =>
    this.analyticsSig()?.completeness?.missingSimpleCount ??
    this.fallbackAreasSig().filter(a => !a.simpleDescription || a.simpleDescription.length < 10).length
  );

  filteredUnmatchedSpecs = computed(() => {
    const raw = this.analyticsSig()?.unmatchedSpecializations || [];
    const q = this.unmatchedSpecSearch().trim().toLowerCase();
    if (!q) return raw;
    return raw.filter(s => s.toLowerCase().includes(q));
  });

  sortedCategoryStats = computed(() => {
    const counts = this.analyticsSig()?.categoryCounts || {};
    const total = this.analyticsTotalAreas() || 1;
    const entries = Object.entries(counts).map(([key, val]) => ({
      category: key,
      count: Number(val),
      percentage: Math.round((Number(val) / total) * 100)
    }));
    return entries.sort((a, b) => b.count - a.count);
  });

  exportDemandGapsReport(): void {
    const gaps = this.demandGapsSig();
    const unmatched = this.analyticsSig()?.unmatchedSpecializations || [];

    if (gaps.length === 0 && unmatched.length === 0) {
      this.toast.info('No demand gaps or unmatched specializations to export.');
      return;
    }

    const headers = ['Type', 'Term / Query', 'Frequency / Last Seen', 'Suggested Action'];
    const rows: string[][] = [];

    gaps.forEach(g => {
      rows.push([
        'Citizen Demand Gap (0-Results)',
        g.query,
        `${g.count} searches (Last: ${new Date(g.lastSeen).toLocaleDateString()})`,
        'Attach as alias or create new practice area'
      ]);
    });

    unmatched.forEach(s => {
      rows.push(['Unmatched Lawyer Specialization', s, 'Found in verified advocate profile', 'Map alias to practice area']);
    });

    try {
      CsvExporter.export('market_demand_gaps', headers, rows);
      this.toast.success(`Exported ${rows.length} market intelligence items.`);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Export failed.';
      this.toast.error(message);
    }
  }
}
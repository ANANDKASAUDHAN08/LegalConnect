import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AdminIconComponent, IconName } from '../../../shared/components/icon/icon.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import { AdminEmptyStateComponent } from '../../../shared/components/data-table/data-table-helpers.component';
import { PaginationComponent } from '../../../shared/components/pagination/pagination.component';
import { SkeletonComponent } from '../../../shared/components/skeleton/skeleton.component';
import { HighlightPipe } from '../../../shared/pipes/highlight.pipe';
import { RelativeTimePipe } from '../../../shared/pipes/relative-time.pipe';
import {
  PracticeAreaAdminItem,
  PracticeAreaColumns,
  PracticeAreaSortField,
  asIconName,
  getAccentClasses,
  getHealthClasses,
  getHealthTooltip,
  getOrderTooltip
} from '../practice-areas.models';

/** Dense sortable data-table presentation for Practice Areas with column customization, selection, and drag reorder. */
@Component({
  selector: 'admin-practice-areas-table',
  standalone: true,
  imports: [
    CommonModule,
    AdminIconComponent,
    TooltipDirective,
    AdminEmptyStateComponent,
    PaginationComponent,
    SkeletonComponent,
    HighlightPipe,
    RelativeTimePipe
  ],
  templateUrl: './practice-areas-table.component.html',
  styleUrls: ['./practice-areas-table.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PracticeAreasTableComponent {
  @Input({ required: true }) areas: PracticeAreaAdminItem[] = [];
  @Input({ required: true }) columnVisibility!: PracticeAreaColumns;
  @Input({ required: true }) selectedIds: ReadonlySet<string> = new Set<string>();
  @Input() isLoading = false;
  @Input() isNoColumnsVisible = false;
  @Input() isAllSelected = false;
  @Input() search = '';
  @Input() sortBy: PracticeAreaSortField = 'sortOrder';
  @Input() sortDir: 'asc' | 'desc' = 'asc';
  @Input() canReorder = false;
  @Input() total = 0;
  @Input() page = 1;
  @Input() limit = 50;
  @Input() totalPages = 1;

  @Output() columnsReset = new EventEmitter<void>();
  @Output() selectAllToggled = new EventEmitter<void>();
  @Output() rowSelectionToggled = new EventEmitter<string>();
  @Output() rowClicked = new EventEmitter<string>();
  @Output() rowDoubleClicked = new EventEmitter<PracticeAreaAdminItem>();
  @Output() sortChanged = new EventEmitter<PracticeAreaSortField>();
  @Output() autoSequenceRequested = new EventEmitter<void>();
  @Output() previewRequested = new EventEmitter<PracticeAreaAdminItem>();
  @Output() priorityMoved = new EventEmitter<{ area: PracticeAreaAdminItem; direction: 'up' | 'down' }>();
  @Output() dragStartRow = new EventEmitter<{ event: DragEvent; index: number }>();
  @Output() dragOverRow = new EventEmitter<DragEvent>();
  @Output() dropRow = new EventEmitter<{ event: DragEvent; index: number }>();
  @Output() actionMenuToggled = new EventEmitter<{ area: PracticeAreaAdminItem; target: EventTarget | null; event: Event }>();
  @Output() pageChange = new EventEmitter<number>();
  @Output() limitChange = new EventEmitter<number>();

  readonly asIconName = asIconName;
  readonly getAccentClasses = getAccentClasses;
  readonly getHealthClasses = getHealthClasses;
  readonly getHealthTooltip = getHealthTooltip;

  isRowSelected(id: string): boolean {
    return this.selectedIds.has(id);
  }

  orderTooltip(area: PracticeAreaAdminItem): string {
    return getOrderTooltip(area, this.canReorder);
  }

  sortIcon(field: PracticeAreaSortField): IconName {
    if (this.sortBy !== field) return 'sort-unsorted';
    return this.sortDir === 'asc' ? 'sort-asc' : 'sort-desc';
  }

  sortIconClass(field: PracticeAreaSortField): string {
    return this.sortBy === field
      ? 'text-sky-400 shrink-0'
      : 'text-slate-600 group-hover:text-sky-400/70 transition-colors shrink-0';
  }
}
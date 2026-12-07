import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AdminIconComponent } from '../../../shared/components/icon/icon.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import { SkeletonComponent } from '../../../shared/components/skeleton/skeleton.component';
import { PaginationComponent } from '../../../shared/components/pagination/pagination.component';
import { HighlightPipe } from '../../../shared/pipes/highlight.pipe';
import { RelativeTimePipe } from '../../../shared/pipes/relative-time.pipe';
import {
  PracticeAreaAdminItem,
  asIconName,
  getAccentClasses,
  getHealthClasses,
  getHealthRingStyle,
  getHealthTooltip,
  getOrderTooltip
} from '../practice-areas.models';

/**
 * Card-grid presentation for Practice Areas with accent stripes, inline market telemetry,
 * completeness rings, priority steppers, and drag-and-drop reordering.
 */
@Component({
  selector: 'admin-practice-areas-cards',
  standalone: true,
  imports: [
    CommonModule,
    AdminIconComponent,
    TooltipDirective,
    SkeletonComponent,
    PaginationComponent,
    HighlightPipe,
    RelativeTimePipe
  ],
  templateUrl: './practice-areas-cards.component.html',
  styleUrls: ['./practice-areas-cards.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PracticeAreasCardsComponent {
  @Input({ required: true }) areas: PracticeAreaAdminItem[] = [];
  @Input() isLoading = false;
  @Input() search = '';
  @Input() canReorder = false;
  @Input() total = 0;
  @Input() page = 1;
  @Input() limit = 50;
  @Input() totalPages = 1;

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
  readonly getHealthRingStyle = getHealthRingStyle;

  orderTooltip(area: PracticeAreaAdminItem): string {
    return getOrderTooltip(area, this.canReorder);
  }
}
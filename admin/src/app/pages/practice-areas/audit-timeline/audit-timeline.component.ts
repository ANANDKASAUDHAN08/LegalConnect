import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AdminIconComponent } from '../../../shared/components/icon/icon.component';
import { SkeletonComponent } from '../../../shared/components/skeleton/skeleton.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import {
  AuditEntryView,
  getActionBadgeClass,
  getStatusPillClass,
  getDiffTokenClass
} from '../audit-log.utils';

/**
 * Reusable semantic audit timeline shared between the Practice Area Audit Modal
 * and the Preview Drawer History tab.
 */
@Component({
  selector: 'practice-area-audit-timeline',
  standalone: true,
  imports: [CommonModule, AdminIconComponent, SkeletonComponent, TooltipDirective],
  templateUrl: './audit-timeline.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AuditTimelineComponent {
  @Input() entries: AuditEntryView[] = [];
  @Input() isLoading = false;
  @Input() areaName = '';
  @Input() tone: 'indigo' | 'purple' = 'indigo';
  @Input() showEmptyActions = false;
  @Input() showOpenInDrawerAction = false;

  @Output() editRequested = new EventEmitter<void>();
  @Output() openInDrawerRequested = new EventEmitter<void>();

  readonly getActionBadgeClass = getActionBadgeClass;
  readonly getStatusPillClass = getStatusPillClass;
  readonly getDiffTokenClass = getDiffTokenClass;
}
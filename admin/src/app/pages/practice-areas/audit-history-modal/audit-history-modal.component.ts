import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AdminIconComponent } from '../../../shared/components/icon/icon.component';
import { SkeletonComponent } from '../../../shared/components/skeleton/skeleton.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import { AuditTimelineComponent } from '../audit-timeline/audit-timeline.component';
import { AuditEntryView } from '../audit-log.utils';
import { PracticeAreaAdminItem } from '../practice-areas.models';

/** Modal presentation wrapper for chronological Practice Area editorial audit logs. */
@Component({
  selector: 'admin-audit-history-modal',
  standalone: true,
  imports: [CommonModule, AdminIconComponent, SkeletonComponent, TooltipDirective, AuditTimelineComponent],
  templateUrl: './audit-history-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AuditHistoryModalComponent {
  @Input() isOpen = false;
  @Input() area: PracticeAreaAdminItem | null = null;
  @Input() areaName = '';
  @Input() entries: AuditEntryView[] = [];
  @Input() isLoading = false;

  @Output() closed = new EventEmitter<void>();
  @Output() editRequested = new EventEmitter<PracticeAreaAdminItem>();
  @Output() openInDrawerRequested = new EventEmitter<PracticeAreaAdminItem>();
}
import { Component, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DialogService, ActiveDialog } from '../../services/dialog.service';
import { AdminIconComponent } from '../icon/icon.component';

@Component({
  selector: 'admin-dialog',
  standalone: true,
  imports: [CommonModule, AdminIconComponent],
  templateUrl: './dialog.component.html',
  styleUrl: './dialog.component.scss'
})
export class DialogComponent {
  get dialog(): ActiveDialog | null {
    return this.dialogService.activeDialog;
  }

  constructor(public dialogService: DialogService) { }

  confirm(): void {
    this.dialogService.respond(true);
  }

  cancel(): void {
    this.dialogService.respond(false);
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscape(event: KeyboardEvent): void {
    if (this.dialog) {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    }
  }

  @HostListener('document:keydown.enter', ['$event'])
  onEnter(event: KeyboardEvent): void {
    if (this.dialog) {
      event.preventDefault();
      event.stopPropagation();
      this.confirm();
    }
  }
}
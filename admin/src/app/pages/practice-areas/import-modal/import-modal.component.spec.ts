import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { ImportModalComponent } from './import-modal.component';
import { AdminApiService } from '../../../core/admin-api.service';
import { ToastService } from '../../../shared/services/toast.service';

describe('ImportModalComponent', () => {
  let apiSpy: jasmine.SpyObj<AdminApiService>;
  let toastSpy: jasmine.SpyObj<ToastService>;

  beforeEach(async () => {
    apiSpy = jasmine.createSpyObj('AdminApiService', ['importPracticeAreas']);
    apiSpy.importPracticeAreas.and.returnValue(of({
      success: true,
      message: 'Imported 1 practice area',
      upserted: 1,
      skipped: 0,
      skippedInvalid: 0
    }));
    toastSpy = jasmine.createSpyObj('ToastService', ['success', 'error', 'info', 'warning']);

    await TestBed.configureTestingModule({
      imports: [ImportModalComponent],
      providers: [
        { provide: AdminApiService, useValue: apiSpy },
        { provide: ToastService, useValue: toastSpy }
      ]
    }).compileComponents();
  });

  it('reports field-level incomplete record details while counting valid entries', () => {
    const fixture = TestBed.createComponent(ImportModalComponent);
    const component = fixture.componentInstance;

    component.importJsonText.set(JSON.stringify([
      { name: 'Cyber Law' },
      { category: 'Corporate' },
      { name: 'RERA Litigation', category: 'Property Law' }
    ]));

    const stats = component.importParsedStats();
    expect(stats.valid).toBeTrue();
    expect(stats.validCount).toBe(1);
    expect(stats.invalidCount).toBe(2);
    expect(stats.invalidDetails).toEqual([
      'Record #1: missing "category"',
      'Record #2: missing "name"'
    ]);
  });

  it('rejects files larger than 5 MB and resets buffer with info snackbar on clear', () => {
    const fixture = TestBed.createComponent(ImportModalComponent);
    const component = fixture.componentInstance;

    const oversized = { name: 'catalog.json', size: 6 * 1024 * 1024 } as File;
    component.processSelectedFile(oversized);
    expect(component.importError()).toContain('5 MB limit');

    component.importJsonText.set('[{"name":"IP Law","category":"Tech"}]');
    component.clearImportData();
    expect(component.importJsonText()).toBe('');
    expect(toastSpy.info).toHaveBeenCalledWith('Cleared import buffer.');
  });
});
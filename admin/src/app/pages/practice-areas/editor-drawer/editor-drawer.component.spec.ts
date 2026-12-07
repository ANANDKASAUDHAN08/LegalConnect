import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { EditorDrawerComponent } from './editor-drawer.component';
import { AdminApiService } from '../../../core/admin-api.service';
import { DialogService } from '../../../shared/services/dialog.service';
import { ToastService } from '../../../shared/services/toast.service';
import { PracticeAreaAdminItem, computeHealthScore } from '../practice-areas.models';

describe('EditorDrawerComponent', () => {
  let apiSpy: jasmine.SpyObj<AdminApiService>;
  let dialogSpy: jasmine.SpyObj<DialogService>;
  let toastSpy: jasmine.SpyObj<ToastService>;

  const sampleArea: PracticeAreaAdminItem = {
    id: 'bail-matters',
    name: 'Bail Matters',
    name_hi: 'जमानत मामले',
    icon: 'scale',
    category: 'Criminal Law',
    description: 'Comprehensive representation for regular and anticipatory bail.',
    subfields: ['Regular Bail', 'Anticipatory Bail', 'Default Bail'],
    relevantActs: ['BNSS 2023', 'BNS 2023'],
    typicalForums: ['Sessions Court', 'High Court'],
    aliases: ['Bail'],
    faqs: [{ q: 'What is anticipatory bail?', a: 'Pre-arrest bail relief under BNSS 482.' }],
    forumJourney: [{ stage: 'Bail Petition', forum: 'Sessions Court' }],
    documentsChecklist: ['FIR Copy'],
    popular: true,
    isPublished: true,
    version: 3
  };

  beforeEach(async () => {
    apiSpy = jasmine.createSpyObj('AdminApiService', ['createPracticeArea', 'updatePracticeArea']);
    apiSpy.createPracticeArea.and.returnValue(of({ success: true, data: sampleArea }));
    apiSpy.updatePracticeArea.and.returnValue(of({ success: true, data: sampleArea }));

    dialogSpy = jasmine.createSpyObj('DialogService', ['danger', 'confirm']);
    dialogSpy.danger.and.returnValue(Promise.resolve(false));

    toastSpy = jasmine.createSpyObj('ToastService', ['success', 'error', 'info', 'warning']);

    await TestBed.configureTestingModule({
      imports: [EditorDrawerComponent],
      providers: [
        { provide: AdminApiService, useValue: apiSpy },
        { provide: DialogService, useValue: dialogSpy },
        { provide: ToastService, useValue: toastSpy }
      ]
    }).compileComponents();
  });

  it('preserves unsaved dirty form edits when parent refreshes the same area while open', () => {
    const fixture = TestBed.createComponent(EditorDrawerComponent);
    const component = fixture.componentInstance;

    component.isOpen = true;
    component.mode = 'edit';
    component.area = sampleArea;
    component.ngOnChanges({
      isOpen: new SimpleChange(false, true, true),
      area: new SimpleChange(null, sampleArea, true)
    });

    component.form.tagline = 'Unsaved custom tagline';
    expect(component.hasUnsavedChanges()).toBeTrue();

    // Parent passes refreshed copy of the same area mid-edit
    const refreshedArea = { ...sampleArea, viewCount: 99 };
    component.area = refreshedArea;
    component.ngOnChanges({
      area: new SimpleChange(sampleArea, refreshedArea, false)
    });

    expect(component.form.tagline).toBe('Unsaved custom tagline');
  });

  it('uses DialogService.danger with explicit "Discard" and "Cancel" labels when closing with unsaved changes', () => {
    const fixture = TestBed.createComponent(EditorDrawerComponent);
    const component = fixture.componentInstance;

    component.isOpen = true;
    component.mode = 'edit';
    component.area = sampleArea;
    component.ngOnChanges({
      isOpen: new SimpleChange(false, true, true),
      area: new SimpleChange(null, sampleArea, true)
    });

    component.form.name = 'Modified Bail Name';
    component.requestClose();

    expect(dialogSpy.danger).toHaveBeenCalledWith(
      'Discard Unsaved Changes?',
      jasmine.any(String),
      'Discard',
      'Cancel'
    );
  });

  it('ignores incomplete FAQ and journey placeholder rows in counts and matches canonical completeness score', () => {
    const fixture = TestBed.createComponent(EditorDrawerComponent);
    const component = fixture.componentInstance;

    component.isOpen = true;
    component.mode = 'edit';
    component.area = sampleArea;
    component.ngOnChanges({
      isOpen: new SimpleChange(false, true, true),
      area: new SimpleChange(null, sampleArea, true)
    });

    component.addFaq(); // empty row
    component.addJourneyStage(); // empty row

    expect(component.validFaqsCount).toBe(1);
    expect(component.validStagesCount).toBe(1);
    expect(component.completenessScore).toBe(computeHealthScore(sampleArea).score);
  });

  it('closes open icon picker popover before closing or prompting discard on requestClose()', () => {
    const fixture = TestBed.createComponent(EditorDrawerComponent);
    const component = fixture.componentInstance;

    component.isOpen = true;
    component.mode = 'edit';
    component.area = sampleArea;
    component.ngOnChanges({
      isOpen: new SimpleChange(false, true, true),
      area: new SimpleChange(null, sampleArea, true)
    });

    const closedSpy = jasmine.createSpy('closed');
    component.closed.subscribe(closedSpy);

    component.iconPickerOpen.set(true);
    component.form.name = 'Modified Name';
    component.requestClose();

    expect(component.iconPickerOpen()).toBeFalse();
    expect(dialogSpy.danger).not.toHaveBeenCalled();
    expect(closedSpy).not.toHaveBeenCalled();
  });

  it('switches to Content & Jargon tab when saving without required description', () => {
    const fixture = TestBed.createComponent(EditorDrawerComponent);
    const component = fixture.componentInstance;

    component.isOpen = true;
    component.mode = 'create';
    component.area = null;
    component.ngOnChanges({
      isOpen: new SimpleChange(false, true, true)
    });

    component.form.name = 'Aviation Law';
    component.form.category = 'Corporate & Commercial';
    component.form.description = '   ';
    component.saveArea();

    expect(component.editorActiveTab()).toBe('content');
    expect(toastSpy.error).toHaveBeenCalled();
    expect(apiSpy.createPracticeArea).not.toHaveBeenCalled();
  });
});
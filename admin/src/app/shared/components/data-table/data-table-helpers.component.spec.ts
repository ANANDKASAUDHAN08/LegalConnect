import { SimpleChange } from '@angular/core';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { AdminSearchInputComponent } from './data-table-helpers.component';

describe('AdminSearchInputComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AdminSearchInputComponent]
    }).compileComponents();
  });

  it('debounces user typing before emitting sanitized searchChange', fakeAsync(() => {
    const fixture = TestBed.createComponent(AdminSearchInputComponent);
    const component = fixture.componentInstance;
    component.debounceMs = 300;
    fixture.detectChanges();

    const emitted: string[] = [];
    component.searchChange.subscribe(val => emitted.push(val));

    component.onInput('criminal');
    tick(200);
    expect(emitted).toEqual([]);

    tick(100);
    expect(emitted).toEqual(['criminal']);
  }));

  it('cancels pending debounced search when value is reset externally and allows re-entering the same query', fakeAsync(() => {
    const fixture = TestBed.createComponent(AdminSearchInputComponent);
    const component = fixture.componentInstance;
    component.debounceMs = 300;
    fixture.detectChanges();

    const emitted: string[] = [];
    component.searchChange.subscribe(val => emitted.push(val));

    // Type query and let it emit once
    component.onInput('bail');
    tick(300);
    expect(emitted).toEqual(['bail']);

    // Simulate external clear while another pending keystroke is still inside debounce window
    component.onInput('bail act');
    tick(150);
    component.value = '';
    component.ngOnChanges({
      value: new SimpleChange('bail act', '', false)
    });
    tick(300);

    // Pending "bail act" must NOT resurrect after external reset
    expect(emitted).toEqual(['bail']);

    // Re-entering "bail" after external reset must emit again (lastEmitted stayed in sync)
    component.onInput('bail');
    tick(300);
    expect(emitted).toEqual(['bail', 'bail']);
  }));

  it('emits empty string immediately when clearSearch() is clicked', fakeAsync(() => {
    const fixture = TestBed.createComponent(AdminSearchInputComponent);
    const component = fixture.componentInstance;
    component.value = 'contract';
    fixture.detectChanges();

    const emitted: string[] = [];
    component.searchChange.subscribe(val => emitted.push(val));

    component.clearSearch();
    tick(0);
    expect(component.value).toBe('');
    expect(emitted).toEqual(['']);
  }));
});
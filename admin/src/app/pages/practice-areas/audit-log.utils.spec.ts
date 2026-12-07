import {
  cleanAuditLogs,
  computeInlineTextDiff,
  describeAuditLog,
  isMeaningfulAuditLog
} from './audit-log.utils';

describe('audit-log.utils', () => {
  it('filters out semantically empty diffs and key-order / Mongo metadata noise', () => {
    expect(
      isMeaningfulAuditLog({
        fieldChanged: 'description_hi',
        previousValue: '   ',
        newValue: null
      })
    ).toBeFalse();

    expect(
      isMeaningfulAuditLog({
        fieldChanged: 'faqs',
        previousValue: [{ _id: 'abc', a: 'Ans', q: 'Que' }],
        newValue: [{ q: 'Que', a: 'Ans', q_hi: '   ' }]
      })
    ).toBeFalse();

    const logs = cleanAuditLogs([
      { fieldChanged: 'tagline', previousValue: 'Hello', newValue: 'Hello' },
      { fieldChanged: 'tagline', previousValue: 'Old', newValue: 'New' }
    ]);
    expect(logs.length).toBe(1);
    expect(logs[0].newValue).toBe('New');
  });

  it('computes inline token diff for short strings and falls back cleanly for very long text', () => {
    const tokens = computeInlineTextDiff('Consumer law advice', 'Consumer rights advice');
    expect(tokens.some(t => t.type === 'removed' && t.text.includes('law'))).toBeTrue();
    expect(tokens.some(t => t.type === 'added' && t.text.includes('rights'))).toBeTrue();

    const longA = new Array(300).fill('clause').join(' ');
    const longB = longA + ' amendment';
    const fallback = computeInlineTextDiff(longA, longB);
    expect(fallback.some(t => t.type === 'added' && t.text.includes('amendment'))).toBeTrue();
  });

  it('describes status, priority, lifecycle, and bulk_import actions clearly', () => {
    const pubView = describeAuditLog({
      fieldChanged: 'isPublished',
      previousValue: false,
      newValue: true,
      editedBy: 'Admin User',
      version: 2
    });
    expect(pubView.kind).toBe('status');
    expect(pubView.actionLabel).toBe('Published');

    const createdView = describeAuditLog({
      fieldChanged: 'created',
      previousValue: null,
      newValue: 'Cyber Crime',
      version: 1
    });
    expect(createdView.actionLabel).toBe('Created');

    const importView = describeAuditLog({
      fieldChanged: 'bulk_import',
      previousValue: 'v1 — Cyber Crime',
      newValue: 'v2 — Cyber Crime',
      version: 2
    });
    expect(importView.actionLabel).toBe('Imported');
    expect(importView.fieldLabel).toBe('Bulk Catalog Import');
  });

  it('distinguishes array deduplication from genuine array reordering', () => {
    const dedupView = describeAuditLog({
      fieldChanged: 'relevantActs',
      previousValue: ['BNS 2023', 'BNS 2023', 'IT Act'],
      newValue: ['BNS 2023', 'IT Act'],
      version: 3
    });
    expect(dedupView.kind).toBe('list-diff');
    expect(dedupView.actionLabel).toBe('Deduplicated');
    expect(dedupView.summary).toContain('Removed 1 duplicate');
    expect(dedupView.listDiff?.reordered).toBeFalse();

    const reorderedView = describeAuditLog({
      fieldChanged: 'relevantActs',
      previousValue: ['BNS 2023', 'IT Act'],
      newValue: ['IT Act', 'BNS 2023'],
      version: 4
    });
    expect(reorderedView.actionLabel).toBe('Reordered');
    expect(reorderedView.listDiff?.reordered).toBeTrue();
  });
});
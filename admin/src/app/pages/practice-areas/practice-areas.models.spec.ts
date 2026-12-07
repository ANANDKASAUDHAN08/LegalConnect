import {
  PracticeAreaAdminItem,
  computeHealthScore,
  isSensitiveArea,
  slugify
} from './practice-areas.models';

describe('practice-areas.models', () => {
  const fullArea: PracticeAreaAdminItem = {
    id: 'cyber-crime',
    name: 'Cyber Crime',
    name_hi: 'साइबर अपराध',
    icon: 'globe',
    category: 'Technology & Digital Law',
    description: 'Comprehensive statutory guidance on cyber fraud and online impersonation.',
    description_hi: 'साइबर अपराध और ऑनलाइन धोखाधड़ी पर कानूनी सलाह।',
    tagline: 'Protect your digital rights',
    simpleDescription: 'Help if someone hacked your bank or social media account.',
    simpleTagline: 'Fast cyber fraud defense',
    subfields: ['UPI Fraud', 'Identity Theft', 'Data Breach'],
    relevantActs: ['IT Act 2000', 'BNS 2023'],
    typicalForums: ['Cyber Cell', 'Adjudicating Officer'],
    aliases: ['Cybercrime', 'Online Fraud'],
    faqs: [
      { q: 'How to report UPI fraud?', a: 'Call 1930 immediately.' },
      { q: 'Can FIR be filed online?', a: 'Yes on cybercrime.gov.in.' }
    ],
    forumJourney: [
      { stage: '1930 Complaint', forum: 'NCRP Portal' },
      { stage: 'Police FIR', forum: 'Cyber Police Station' }
    ],
    documentsChecklist: [],
    popular: true,
    isPublished: true,
    version: 1
  };

  it('computes 100% score with zero missing items even when optional documentsChecklist is empty', () => {
    const result = computeHealthScore(fullArea);
    expect(result.score).toBe(100);
    expect(result.label).toBe('Excellent');
    expect(result.missingItems.length).toBe(0);
    expect(result.missingSummary).toBe('');
  });

  it('ignores empty placeholder FAQ or journey rows in health score calculation', () => {
    const areaWithPlaceholders: PracticeAreaAdminItem = {
      ...fullArea,
      faqs: [
        { q: '   ', a: '' },
        { q: 'Valid Q?', a: '   ' }
      ],
      forumJourney: [{ stage: ' ', forum: ' ' }]
    };
    const result = computeHealthScore(areaWithPlaceholders);
    expect(result.score).toBe(80);
    expect(result.missingItems).toContain('2+ FAQs');
    expect(result.missingItems).toContain('2+ Procedure Stages');
  });

  it('matches slugify character-for-character with backend slugifyPracticeAreaId rules', () => {
    expect(slugify('  Cyber Crime & IT Act, 2000!!!  ')).toBe('cyber-crime-it-act-2000');
    expect(slugify('!!!')).toBe('');
    expect(slugify('Consumer_Disputes & M&A')).toBe('consumer-disputes-m-a');
  });

  it('flags sensitive practice areas accurately', () => {
    expect(isSensitiveArea({ ...fullArea, id: 'family', name: 'Domestic Violence Protection' })).toBeTrue();
    expect(isSensitiveArea({ ...fullArea, id: 'posh', name: 'Workplace POSH Compliance' })).toBeTrue();
    expect(isSensitiveArea({ ...fullArea, id: 'gst-tax', name: 'GST & Indirect Tax' })).toBeFalse();
  });
});
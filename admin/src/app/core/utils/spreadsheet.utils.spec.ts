import {
  parseCsvToObjects,
  sanitizeSpreadsheetText,
  sanitizeSpreadsheetValue,
  serializeObjectsToCsv,
  serializeRowsToCsv
} from './spreadsheet.utils';

describe('spreadsheet.utils', () => {
  it('neutralizes spreadsheet formula injection prefixes in sanitizeSpreadsheetText', () => {
    expect(sanitizeSpreadsheetText('=CMD("calc")')).toBe('\'=CMD("calc")');
    expect(sanitizeSpreadsheetText('+SUM(A1:A2)')).toBe('\'+SUM(A1:A2)');
    expect(sanitizeSpreadsheetText('-2+3')).toBe('\'-2+3');
    expect(sanitizeSpreadsheetText('@HYPERLINK("https://evil.example")')).toBe('\'@HYPERLINK("https://evil.example")');
    expect(sanitizeSpreadsheetText('\tleading')).toBe('\'\tleading');
    expect(sanitizeSpreadsheetText('Regular Court Name')).toBe('Regular Court Name');
  });

  it('normalizes numbers, booleans, Dates, and nullish values in sanitizeSpreadsheetValue', () => {
    expect(sanitizeSpreadsheetValue(null)).toBe('');
    expect(sanitizeSpreadsheetValue(undefined)).toBe('');
    expect(sanitizeSpreadsheetValue(42)).toBe(42);
    expect(sanitizeSpreadsheetValue(Number.NaN)).toBe('');
    expect(sanitizeSpreadsheetValue(true)).toBe('Yes');
    expect(sanitizeSpreadsheetValue(false)).toBe('No');
    expect(sanitizeSpreadsheetValue(new Date('2026-01-15T10:30:00.000Z'))).toBe('2026-01-15T10:30:00.000Z');
    expect(sanitizeSpreadsheetValue(new Date('invalid-date'))).toBe('');
  });

  it('serializes rows and objects to BOM-prefixed RFC-4180 CSV with escaped quotes', () => {
    const csv = serializeRowsToCsv(
      ['Title', 'Formula', 'Active'],
      [['Supreme Court, "Delhi"', '=1+1', true]]
    );
    expect(csv.startsWith('\uFEFF')).toBeTrue();
    expect(csv).toContain('"Title","Formula","Active"\r\n');
    expect(csv).toContain('"Supreme Court, ""Delhi""","\'=1+1","true"');

    const objCsv = serializeObjectsToCsv([{ Name: 'Consumer Law', Rank: 1 }]);
    expect(objCsv).toContain('"Name","Rank"\r\n"Consumer Law","1"');
    expect(serializeObjectsToCsv([])).toBe('');
  });

  it('parses BOM-prefixed RFC-4180 CSV including quoted commas, escaped quotes, and multiline values', () => {
    const raw =
      '\uFEFF"Name","City","Notes"\r\n' +
      '"High Court, Delhi","New Delhi","He said ""Verified"""\r\n' +
      '"Family Court","Mumbai","Line 1\nLine 2"\r\n\r\n';

    const parsed = parseCsvToObjects(raw);
    expect(parsed.length).toBe(2);
    expect(parsed[0]['Name']).toBe('High Court, Delhi');
    expect(parsed[0]['City']).toBe('New Delhi');
    expect(parsed[0]['Notes']).toBe('He said "Verified"');
    expect(parsed[1]['Notes']).toBe('Line 1\nLine 2');
    expect(parseCsvToObjects('"OnlyHeader"')).toEqual([]);
  });
});
/**
 * Canonical default keyword aliases mapped by PracticeArea slug ID.
 * Used by the Admin alias backfill tool when a taxonomy item has no aliases yet.
 */
export const DEFAULT_PRACTICE_AREA_ALIASES: Record<string, string[]> = {
  'criminal-law': ['Criminal Law', 'Criminal Defense', 'Criminal Litigation'],
  'bail-matters': ['Bail Matters', 'Bail', 'Anticipatory Bail', 'Default Bail'],
  'ndps-cases': ['NDPS Cases', 'NDPS', 'Narcotics', 'Drug Cases'],
  'cyber-crime': ['Cyber Crime', 'Cybercrime', 'IT Law', 'Data Privacy', 'Online Fraud'],
  'property-disputes': ['Property Disputes', 'Property Law', 'Land Disputes', 'Real Estate Law'],
  'rera-compliance': ['RERA', 'Builder Disputes', 'Real Estate'],
  'civil-litigation': ['Civil Law', 'Civil Litigation', 'Contract Law', 'Contracts'],
  'arbitration-adr': ['Arbitration', 'Mediation', 'ADR', 'Alternative Dispute Resolution'],
  'corporate-law': ['Corporate Law', 'Company Law', 'Corporate Governance'],
  'mergers-acquisitions': ['Mergers & Acquisitions', 'M&A', 'Mergers and Acquisitions'],
  'family-law': ['Family Law', 'Domestic Relations'],
  'family-matrimonial': ['Divorce', 'Matrimonial', 'Family Law', 'Domestic Violence'],
  'child-custody': ['Child Custody', 'Guardianship'],
  'consumer-protection': ['Consumer Law', 'Consumer Disputes', 'Consumer Protection'],
  'right-to-information': ['RTI', 'Right to Information'],
  'labour-law': ['Labour Law', 'Labor Law', 'Industrial Law'],
  'labour-employment': ['Employment Disputes', 'Employment Law', 'POSH', 'Wrongful Termination'],
  'employment-disputes': ['Employment Disputes', 'Employment Contracts'],
  'intellectual-property': ['Intellectual Property', 'IPR', 'Trademark', 'Copyright', 'Patent'],
  'data-privacy': ['Data Privacy', 'DPDP', 'Privacy Law'],
  'tax-law': ['Tax Law', 'Income Tax', 'Direct Tax', 'Income Tax Disputes'],
  'gst-indirect-tax': ['GST', 'Indirect Tax', 'Customs', 'Excise'],
  'immigration-law': ['Immigration Law', 'Citizenship', 'Visa Matters', 'Immigration'],
  'insolvency-bankruptcy': ['Insolvency', 'Bankruptcy', 'IBC', 'SARFAESI'],
  'public-interest-litigation': ['PIL', 'Public Interest Litigation', 'Constitutional Law', 'Writ Petition'],
  'cheque-bounce-ni-act': ['Cheque Bounce', 'NI Act', 'Section 138', 'Negotiable Instruments'],
  'motor-accident-claims': ['Motor Accident', 'MACT', 'Road Accident', 'Vehicle Insurance']
};
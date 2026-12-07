import { IconName } from '../../../shared/components/icon/icon.component';
import {
  PracticeAreaAdminItem,
  PracticeAreaForm,
  computeHealthScore,
  splitLines,
  slugify
} from '../practice-areas.models';

export type EditorTabId = 'basic' | 'content' | 'faqs' | 'procedure' | 'taxonomy' | 'preview';

export interface EditorTabConfig {
  id: EditorTabId;
  label: string;
  icon: IconName;
}

export const EDITOR_TAB_LIST: EditorTabConfig[] = [
  { id: 'basic', label: 'Basic Info', icon: 'layers' },
  { id: 'content', label: 'Content & Jargon', icon: 'file-text' },
  { id: 'faqs', label: 'FAQs', icon: 'help-circle' },
  { id: 'procedure', label: 'Procedure Roadmap', icon: 'compass' },
  { id: 'taxonomy', label: 'Taxonomy & Acts', icon: 'scale' },
  { id: 'preview', label: 'Live Client Preview', icon: 'eye' }
];

/** Returns a blank editor form model with one placeholder FAQ and stage row. */
export function emptyPracticeAreaForm(): PracticeAreaForm {
  return {
    id: '',
    name: '',
    name_hi: '',
    icon: 'scale',
    category: '',
    description: '',
    description_hi: '',
    tagline: '',
    simpleDescription: '',
    simpleDescription_hi: '',
    simpleTagline: '',
    accent: 'blue',
    subfieldsText: '',
    relevantActsText: '',
    typicalForumsText: '',
    aliasesText: '',
    documentsChecklistText: '',
    faqs: [{ q: '', a: '', q_hi: '', a_hi: '' }],
    forumJourney: [{ stage: '', forum: '', note: '' }],
    popular: false,
    isFeatured: false,
    isPublished: true,
    sortOrder: 0,
    changeNote: ''
  };
}

/** Hydrates an editor form model from an existing item or create seed. */
export function buildEditorFormState(
  mode: 'create' | 'edit',
  area: PracticeAreaAdminItem | null
): PracticeAreaForm {
  if (mode === 'edit' && area) {
    const form: PracticeAreaForm = {
      id: area.id,
      name: area.name,
      name_hi: area.name_hi || '',
      icon: area.icon || 'scale',
      category: area.category,
      description: area.description || '',
      description_hi: area.description_hi || '',
      tagline: area.tagline || '',
      simpleDescription: area.simpleDescription || '',
      simpleDescription_hi: area.simpleDescription_hi || '',
      simpleTagline: area.simpleTagline || '',
      accent: area.accent || 'blue',
      subfieldsText: (area.subfields || []).join('\n'),
      relevantActsText: (area.relevantActs || []).join('\n'),
      typicalForumsText: (area.typicalForums || []).join('\n'),
      aliasesText: (area.aliases || []).join('\n'),
      documentsChecklistText: (area.documentsChecklist || []).join('\n'),
      faqs: (area.faqs || []).map(f => ({
        q: f.q || '',
        a: f.a || '',
        q_hi: f.q_hi || '',
        a_hi: f.a_hi || ''
      })),
      forumJourney: (area.forumJourney || []).map(j => ({
        stage: j.stage || '',
        forum: j.forum || '',
        note: j.note || ''
      })),
      popular: !!area.popular,
      isFeatured: !!area.isFeatured,
      isPublished: area.isPublished !== false,
      sortOrder: area.sortOrder || 0,
      changeNote: ''
    };
    if (form.faqs.length === 0) form.faqs.push({ q: '', a: '', q_hi: '', a_hi: '' });
    if (form.forumJourney.length === 0) form.forumJourney.push({ stage: '', forum: '', note: '' });
    return form;
  }

  const form = emptyPracticeAreaForm();
  if (area) {
    if (area.name) {
      form.name = area.name;
      form.id = slugify(area.name);
    }
    if (area.category) form.category = area.category;
    if (area.description) form.description = area.description;
    if (area.aliases && area.aliases.length > 0) {
      form.aliasesText = area.aliases.join('\n');
    }
  }
  return form;
}

/** Computes live editorial completeness score from the current form buffer. */
export function computeFormCompletenessScore(
  form: PracticeAreaForm,
  version: number
): number {
  return computeHealthScore({
    id: form.id,
    name: form.name,
    name_hi: form.name_hi,
    icon: form.icon || 'scale',
    category: form.category,
    description: form.description,
    description_hi: form.description_hi,
    tagline: form.tagline,
    simpleDescription: form.simpleDescription,
    simpleDescription_hi: form.simpleDescription_hi,
    simpleTagline: form.simpleTagline,
    subfields: splitLines(form.subfieldsText),
    relevantActs: splitLines(form.relevantActsText),
    typicalForums: splitLines(form.typicalForumsText),
    aliases: splitLines(form.aliasesText),
    faqs: form.faqs.filter(f => f.q.trim() && f.a.trim()),
    forumJourney: form.forumJourney.filter(j => j.stage.trim() && j.forum.trim()),
    documentsChecklist: splitLines(form.documentsChecklistText),
    popular: form.popular,
    isFeatured: form.isFeatured,
    isPublished: form.isPublished,
    version
  }).score;
}

/** Builds the sanitized API create/update payload from an editor form state. */
export function buildPracticeAreaSavePayload(
  form: PracticeAreaForm,
  mode: 'create' | 'edit'
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    name: form.name.trim(),
    name_hi: form.name_hi.trim(),
    icon: form.icon || 'scale',
    category: form.category.trim(),
    description: form.description.trim(),
    description_hi: form.description_hi.trim(),
    tagline: form.tagline.trim(),
    simpleDescription: form.simpleDescription.trim(),
    simpleDescription_hi: form.simpleDescription_hi.trim(),
    simpleTagline: form.simpleTagline.trim(),
    accent: form.accent || 'blue',
    subfields: splitLines(form.subfieldsText),
    relevantActs: splitLines(form.relevantActsText),
    typicalForums: splitLines(form.typicalForumsText),
    aliases: splitLines(form.aliasesText),
    documentsChecklist: splitLines(form.documentsChecklistText),
    faqs: form.faqs
      .filter(f => f.q.trim() && f.a.trim())
      .map(f => ({
        q: f.q.trim(),
        a: f.a.trim(),
        q_hi: f.q_hi.trim(),
        a_hi: f.a_hi.trim()
      })),
    forumJourney: form.forumJourney
      .filter(j => j.stage.trim() && j.forum.trim())
      .map(j => ({
        stage: j.stage.trim(),
        forum: j.forum.trim(),
        note: j.note.trim()
      })),
    popular: form.popular,
    isFeatured: form.isFeatured,
    isPublished: form.isPublished,
    sortOrder: Number(form.sortOrder) || 0
  };

  if (mode === 'create' && form.id.trim()) {
    payload['id'] = form.id.trim();
  } else if (mode === 'edit' && form.changeNote.trim()) {
    payload['changeNote'] = form.changeNote.trim();
  }

  return payload;
}
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import readline from 'readline';
import BareAct, { SectionModel, IChapter, ISection } from '../models/BareAct';
import { normalizeActInfo, classifyActCategory, generateHierarchicalId } from './actNormalizer';
import HelpCategory from '../models/HelpCategory';
import HelpRoadmap from '../models/HelpRoadmap';
import HelpHelpline from '../models/HelpHelpline';
import LegalResource from '../models/LegalResource';
import Lawyer from '../models/Lawyer';
import SeedManifestModel, { releaseSeedLease, tryAcquireSeedLease } from '../models/SeedManifest';
import { defaultHelpRoadmaps } from '../data/defaultHelpRoadmaps';
import { buildSlsaAuthorityDocuments } from '../data/slsaAuthoritiesSeed';
import { streamJsonArrayObjects } from './jsonArrayStream';
import { splitTitle, getParsedContent } from './textParser';

function findSeedFile(relativePath: string): string | null {
  const possiblePaths = [
    path.resolve(__dirname, '../data', relativePath),
    path.resolve(__dirname, '../../src/data', relativePath),
    path.resolve(process.cwd(), 'src/data', relativePath),
    path.resolve(process.cwd(), 'dist/data', relativePath),
    path.resolve(process.cwd(), 'data', relativePath)
  ];
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function computeActsCorpusHash(centralActsPath: string | null): Promise<string> {
  const parts: string[] = [];
  if (centralActsPath) {
    parts.push(`central:${await computeFileSha256(centralActsPath)}`);
  }
  const rawDir = findSeedFile('raw');
  if (rawDir && fs.existsSync(rawDir)) {
    const entries = fs.readdirSync(rawDir).filter(f => /\.(json|jsonl|md)$/i.test(f)).sort();
    for (const rel of entries) {
      const fullPath = path.join(rawDir, rel);
      parts.push(`raw:${rel}:${await computeFileSha256(fullPath)}`);
    }
  }
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex');
}

function cleanText(text: string): string {
  if (!text) return '';
  let cleaned = text.trim();
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
    cleaned = cleaned.substring(1, cleaned.length - 1);
  }
  return cleaned.replace(/\\"/g, '"').trim();
}

function parseSection(
  sectionNum: string,
  rawTitle: string,
  content: string,
  rawTitleHi?: string,
  contentHi?: string
): ISection {
  const title = cleanText(rawTitle) || `Section ${sectionNum}`;
  let body = cleanText(content);
  if (!body) {
    body = 'No description available.';
  }

  const { cleanTitle, introText } = splitTitle(title);
  const contentBlocks = getParsedContent(body, introText);

  const sectionObj: ISection = {
    section_number: sectionNum,
    title,
    content: body,
    clean_title: cleanTitle,
    introduction_text: introText || undefined,
    content_blocks: contentBlocks.map(b => ({ type: b.type, text: b.text }))
  };

  if (rawTitleHi || contentHi) {
    const titleHi = cleanText(rawTitleHi || '');
    const bodyHi = cleanText(contentHi || '');

    const { cleanTitle: cleanTitleHi, introText: introTextHi } = splitTitle(titleHi || title);
    const contentBlocksHi = getParsedContent(bodyHi || body, introTextHi);

    if (rawTitleHi || titleHi) {
      sectionObj.title_hi = titleHi || undefined;
      sectionObj.clean_title_hi = cleanTitleHi;
      sectionObj.introduction_text_hi = introTextHi || undefined;
    }
    if (bodyHi) {
      sectionObj.content_hi = bodyHi;
      sectionObj.content_blocks_hi = contentBlocksHi.map(b => ({ type: b.type, text: b.text }));
    }
  }

  return sectionObj;
}

async function loadBilingualMap(jsonlFilename: string): Promise<Map<string, string>> {
  const filePath = findSeedFile(`raw/${jsonlFilename}`);
  const map = new Map<string, string>();
  if (!filePath) {
    return map;
  }

  const fileStream = fs.createReadStream(filePath);
  const rl = readline.createInterface({
    input: fileStream,
    crlfDelay: Infinity
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      const secNum = parsed.section_number?.toString().trim();
      const textHi = parsed.text_hi?.trim();
      if (secNum && textHi) {
        map.set(secNum, textHi);
      }
    } catch (e) {
      // Ignored
    }
  }
  return map;
}

const CORE_RAW_SHORT_NAMES = [
  'BNS', 'BNSS', 'BSA', 'IPC', 'CrPC', 'IEA', 'NIA',
  'CPC', 'MVA', 'HMA', 'RTI', 'DVA', 'HSA'
] as const;

export const seedFullDatabaseIfEmpty = async () => {
  // Note: Legal knowledge catalogs (StatutoryRight, PracticeArea, EmergencyScenario,
  // LegalTemplate, DiagnosticCrisis, DiagnosticRule, FAQ, JudicialDecision) are synced
  // additively in runLegalPlatformMigration().
  const leaseKey = '__lease__:autoSeeder';
  const leaseOwner = `seeder-${process.pid}-${Date.now()}`;
  const acquired = await tryAcquireSeedLease(leaseKey, leaseOwner, 120_000);
  if (!acquired) {
    console.log('⏳ Another instance holds the autoSeeder DB lease; skipping redundant boot seeding.');
    return;
  }

  try {

  // --- 1. Help Categories Seeding (Additive by `id`, never skips new items) ---
  try {
    const seedCategories = [
      { id: 'Property Dispute', name: 'Property Dispute', icon: 'home', description: 'Land, Rent, Inheritance, Housing', subcategories: ['Tenant Eviction & Rent', 'Land Partition & Boundary', 'RERA & Builder Delays', 'Property Title Search'] },
      { id: 'Family Law', name: 'Family Law', icon: 'users', description: 'Divorce, Custody, Maintenance', subcategories: ['Mutual & Contested Divorce', 'Child Custody & Guardianship', 'Alimony & Maintenance', 'Domestic Violence Help'] },
      { id: 'Consumer Complaint', name: 'Consumer Complaint', icon: 'shopping-cart', description: 'Faulty Products, Fraud, Bills', subcategories: ['Defective Product Claims', 'Insurance Claim Rejection', 'Flight & Hotel Refund', 'Medical Negligence'] },
      { id: 'Labour Issue', name: 'Labour Issue', icon: 'briefcase', description: 'Wages, Harassment, Contracts', subcategories: ['Illegal Termination', 'Unpaid Wages & Bonus', 'POSH Harassment Inquiry', 'PF & Gratuity Claims'] },
      { id: 'Criminal Matter', name: 'Criminal Matter', icon: 'shield', description: 'Theft, Assault, Police Reports', subcategories: ['Anticipatory & Regular Bail', 'FIR Quashing (482 CrPC)', 'Police Station Assistance', 'Cheating & Fraud (420)'] },
      { id: 'Business Dispute', name: 'Business Dispute', icon: 'briefcase', description: 'Partnerships, Tax, Contracts', subcategories: ['Contract Breach', 'MSME Delayed Payment', 'Partnership Dispute', 'GST & Corporate Tax'] },
      { id: 'Cyber Crime', name: 'Cyber Crime', icon: 'shield', description: 'Hacking, Online Scam, Phishing', subcategories: ['UPI & Bank Fraud Helpline', 'Identity Theft & Hacking', 'Cyber Stalking & Harassment', 'Data Privacy Violation'] },
      { id: 'Other / Not Sure', name: 'Other / Not Sure', icon: 'question', description: 'Chat with our smart AI assistant', subcategories: ['AI Scenario Solver', 'Legal Help Navigator'] }
    ];
    const existingCatDocs = await HelpCategory.find({}, 'id').lean();
    const existingCatIds = new Set(existingCatDocs.map(c => String(c.id || '').trim()));
    const missingCategories = seedCategories.filter(c => !existingCatIds.has(c.id));
    if (missingCategories.length > 0) {
      await HelpCategory.bulkWrite(
        missingCategories.map(cat => ({
          updateOne: {
            filter: { id: cat.id },
            update: { $setOnInsert: cat },
            upsert: true
          }
        })),
        { ordered: false }
      );
      console.log(`🌱 Synchronized HelpCategory: +${missingCategories.length} added.`);
    }
  } catch (err: any) {
    console.error('Category seed error:', err?.message || err);
  }

  // --- 1b. Help Roadmaps Seeding (Additive by `category`) ---
  try {
    const existingRoadmaps = await HelpRoadmap.find({}, 'category').lean();
    const existingCategories = new Set(existingRoadmaps.map(r => String(r.category || '').trim()));
    const missingRoadmaps = defaultHelpRoadmaps.filter(rm => !existingCategories.has(rm.category));
    if (missingRoadmaps.length > 0) {
      await HelpRoadmap.bulkWrite(
        missingRoadmaps.map(rm => ({
          updateOne: {
            filter: { category: rm.category },
            update: { $setOnInsert: rm },
            upsert: true
          }
        })),
        { ordered: false }
      );
      console.log(`🌱 Synchronized HelpRoadmap: +${missingRoadmaps.length} added.`);
    }
  } catch (err: any) {
    console.error('HelpRoadmap seed error:', err?.message || err);
  }

  // --- 2. Helplines Seeding (Additive by normalized phone number) ---
  try {
    const seedHelplines = [
      { name: 'National Emergency Response System', number: '112', description: 'All-in-one emergency dispatch for Police, Fire, and Ambulance.', category: 'General' },
      { name: 'Women Helpline (Domestic Violence / Abuse)', number: '1091', description: '24/7 dedicated helpline for women in distress or danger.', category: 'family' },
      { name: 'National Legal Services Authority (NALSA)', number: '15100', description: 'Free legal aid guidance and tele-law consultation helpline.', category: 'General' },
      { name: 'National Cyber Crime Reporting Helpline', number: '1930', description: 'Financial fraud freeze and online harassment reporting line.', category: 'cyber' },
      { name: 'Childline Emergency Assistance', number: '1098', description: '24/7 free emergency helpline for children in need of care.', category: 'General' }
    ];
    const existingHelplines = await HelpHelpline.find({}, 'number').lean();
    const existingNumbers = new Set(existingHelplines.map(h => String(h.number || '').trim()));
    const missingHelplines = seedHelplines.filter(h => !existingNumbers.has(h.number));
    if (missingHelplines.length > 0) {
      await HelpHelpline.insertMany(missingHelplines, { ordered: false });
      console.log(`🌱 Synchronized HelpHelpline: +${missingHelplines.length} added.`);
    }
  } catch (err: any) {
    console.error('Helpline seed error:', err?.message || err);
  }

  // --- 3. Legal Resources & SLSA/NALSA Authorities Seeding (Additive by normalized name + city) ---
  try {
    const existingResources = await LegalResource.find({}, 'name city').lean();
    const existingResKeys = new Set(
      existingResources.map(r => `${String(r.name || '').trim().toLowerCase()}||${String(r.city || '').trim().toLowerCase()}`)
    );

    const combinedSeedResources: Record<string, unknown>[] = [];
    const resourcesPath = findSeedFile('resources.seed.json');
    if (resourcesPath) {
      const seedResources = JSON.parse(fs.readFileSync(resourcesPath, 'utf-8')) as Record<string, unknown>[];
      combinedSeedResources.push(...seedResources);
    }
    combinedSeedResources.push(...buildSlsaAuthorityDocuments());

    const missingResources: Record<string, unknown>[] = [];
    for (const r of combinedSeedResources) {
      const key = `${String(r.name || '').trim().toLowerCase()}||${String(r.city || '').trim().toLowerCase()}`;
      if (!r.name || existingResKeys.has(key)) continue;
      existingResKeys.add(key);
      missingResources.push({
        ...r,
        status: (r.status as string) || 'approved'
      });
    }

    if (missingResources.length > 0) {
      await LegalResource.insertMany(missingResources, { ordered: false });
      console.log(`🌱 Synchronized LegalResource & Authorities: +${missingResources.length} added.`);
    }
  } catch (err: any) {
    console.error('Resource seed error:', err?.message || err);
  }

  // --- 4. Lawyers Seeding (Additive by normalized email or name + city) ---
  try {
    const lawyersPath = findSeedFile('lawyers.seed.json');
    if (lawyersPath) {
      const seedLawyers = JSON.parse(fs.readFileSync(lawyersPath, 'utf-8'));
      const existingLawyers = await Lawyer.find({}, 'email name city').lean();
      const existingEmails = new Set(
        existingLawyers.map(l => String(l.email || '').trim().toLowerCase()).filter(Boolean)
      );
      const existingNameCities = new Set(
        existingLawyers.map(l => `${String(l.name || '').trim().toLowerCase()}||${String(l.city || '').trim().toLowerCase()}`)
      );
      const missingLawyers: any[] = [];
      for (const l of seedLawyers) {
        if (!l?.name) continue;
        const email = String(l.email || '').trim().toLowerCase();
        const nameCity = `${String(l.name || '').trim().toLowerCase()}||${String(l.city || '').trim().toLowerCase()}`;
        if ((email && existingEmails.has(email)) || existingNameCities.has(nameCity)) continue;
        if (email) existingEmails.add(email);
        existingNameCities.add(nameCity);
        missingLawyers.push(l);
      }
      if (missingLawyers.length > 0) {
        await Lawyer.insertMany(missingLawyers, { ordered: false });
        console.log(`🌱 Synchronized Lawyer catalog: +${missingLawyers.length} added.`);
      }
    }
  } catch (err: any) {
    console.error('Lawyer seed error:', err?.message || err);
  }

  // --- 5. Bare Acts & Central Acts Seeding (Hash-aware so new acts trigger automatic sync) ---
  try {
    const [existingActDocs, sectionsCount, manifest] = await Promise.all([
      BareAct.find({}, 'shortName actName').lean(),
      SectionModel.countDocuments({}),
      SeedManifestModel.findOne({ key: 'autoSeeder:bareActs' }).lean()
    ]);

    const existingActCodes = new Set(
      existingActDocs.map(a => String(a.shortName || '').trim().toUpperCase()).filter(Boolean)
    );
    const existingActNames = new Set(
      existingActDocs.map(a => String(a.actName || '').trim().toUpperCase()).filter(Boolean)
    );
    const missingCoreActs = CORE_RAW_SHORT_NAMES.filter(code => !existingActCodes.has(code.toUpperCase()));
    const centralActsPath = findSeedFile('central_acts.seed.json');
    const corpusHash = await computeActsCorpusHash(centralActsPath);

    const needsActSync =
      existingActCodes.size === 0 ||
      sectionsCount <= 1000 ||
      missingCoreActs.length > 0 ||
      !manifest ||
      manifest.contentHash !== corpusHash;

    if (!needsActSync) {
      console.log(`ℹ️ BareActs verified (${existingActCodes.size} acts, ${sectionsCount} sections, hash matches manifest).`);
    } else {
      console.log('🚀 Synchronizing Bare Acts & Central Acts corpus (streaming batch mode)...');
      const startTime = Date.now();
      const skipAlreadyPresentActs = existingActCodes.size > 0 && sectionsCount > 1000;

      const ACT_BATCH_SIZE = 25;
      const SECTION_BATCH_SIZE = 500;
      let pendingActOps: any[] = [];
      let pendingSectionOps: any[] = [];
      let addedActsCount = 0;
      let addedSectionsCount = 0;
      const acceptedActCodes = new Set<string>();
      const acceptedActNames = new Set<string>();

      const flushPendingBatches = async (forceFlush: boolean) => {
        if (pendingActOps.length >= ACT_BATCH_SIZE || (forceFlush && pendingActOps.length > 0)) {
          const ops = pendingActOps;
          pendingActOps = [];
          await BareAct.bulkWrite(ops, { ordered: false }).catch((err: unknown) => {
            console.warn('⚠️ BareAct batch write warning:', err instanceof Error ? err.message : err);
          });
        }
        if (pendingSectionOps.length >= SECTION_BATCH_SIZE || (forceFlush && pendingSectionOps.length > 0)) {
          const ops = pendingSectionOps;
          pendingSectionOps = [];
          await SectionModel.bulkWrite(ops, { ordered: false }).catch((err: unknown) => {
            console.warn('⚠️ Section batch write warning:', err instanceof Error ? err.message : err);
          });
        }
      };

      const queueActWithSections = async (act: any, rawSections: any[]) => {
        const norm = normalizeActInfo(act.actName || act.name || act.title, act.shortName, act.year);
        const normCodeUpper = norm.shortName.toUpperCase();
        const normNameUpper = norm.actName.trim().toUpperCase();
        if (skipAlreadyPresentActs && (existingActCodes.has(normCodeUpper) || existingActNames.has(normNameUpper))) {
          return;
        }
        if (acceptedActCodes.has(normCodeUpper) || acceptedActNames.has(normNameUpper)) {
          return;
        }

        const category = classifyActCategory(norm.actName);
        const hierarchical_id = generateHierarchicalId(norm.shortName, act.year, category);
        act.actName = norm.actName;
        act.shortName = norm.shortName;
        act.category = category;
        act.hierarchical_id = hierarchical_id;
        act.act_code = norm.shortName;
        acceptedActCodes.add(normCodeUpper);
        acceptedActNames.add(normNameUpper);

        addedActsCount++;
        pendingActOps.push({
          updateOne: {
            filter: { shortName: act.shortName },
            update: { $setOnInsert: act },
            upsert: true
          }
        });

        const seenSectionNums = new Set<string>();
        for (const sec of rawSections) {
          const secNum = String(sec.section_number ?? '').trim();
          if (!secNum || seenSectionNums.has(secNum)) continue;
          seenSectionNums.add(secNum);
          const sectionDoc = { ...sec, actShortName: act.shortName, section_number: secNum };
          addedSectionsCount++;
          pendingSectionOps.push({
            updateOne: {
              filter: { actShortName: sectionDoc.actShortName, section_number: sectionDoc.section_number },
              update: { $setOnInsert: sectionDoc },
              upsert: true
            }
          });
          if (pendingSectionOps.length >= SECTION_BATCH_SIZE) {
            await flushPendingBatches(false);
          }
        }

        if (pendingActOps.length >= ACT_BATCH_SIZE) {
          await flushPendingBatches(false);
        }
      };

      // --- 1. BNS, BNSS, BSA (New Criminal Acts) ---
      const newActs = [
        { enFile: 'bns_en.json', hiFile: 'bns_bilingual.jsonl', shortName: 'BNS', actName: 'Bharatiya Nyaya Sanhita', year: 2023, description: 'The primary criminal code of India, replacing the Indian Penal Code.' },
        { enFile: 'bnss_en.json', hiFile: 'bnss_bilingual.jsonl', shortName: 'BNSS', actName: 'Bharatiya Nagarik Suraksha Sanhita', year: 2023, description: 'The primary legislation on procedure for administration of substantive criminal law in India, replacing the Code of Criminal Procedure.' },
        { enFile: 'bsa_en.json', hiFile: 'bsa_bilingual.jsonl', shortName: 'BSA', actName: 'Bharatiya Sakshya Adhiniyam', year: 2023, description: 'The rules of evidence for Indian courts, replacing the Indian Evidence Act.' }
      ];

      const pendingNewActs = newActs.filter(na => !skipAlreadyPresentActs || !existingActCodes.has(na.shortName.toUpperCase()));
      const maps = await Promise.all(pendingNewActs.map(na => loadBilingualMap(na.hiFile)));

      for (let index = 0; index < pendingNewActs.length; index++) {
        const na = pendingNewActs[index];
        const enPath = findSeedFile(`raw/${na.enFile}`);
        if (!enPath) continue;

        const enData = JSON.parse(fs.readFileSync(enPath, 'utf-8'));
        const hiMap = maps[index];
        const chaptersMap = new Map<string, { title: string; sections: ISection[] }>();
        const actSections: any[] = [];

        let sections = enData.sections || [];
        if (
          sections.length > 2 &&
          sections[0].section_number?.toString().trim() === '1' &&
          sections[1].section_number?.toString().trim() === '2' &&
          sections[2].section_number?.toString().trim() === '1'
        ) {
          const sec1 = sections[0];
          const sec2 = sections[1];
          const footnoteSec = sections[2];
          const headingText = footnoteSec.heading || '';
          const textContent = footnoteSec.text || '';
          const newlineIndex = textContent.indexOf('\n');

          let footnoteContinuation = '';
          let restOfSec2Text = '';

          if (newlineIndex !== -1) {
            footnoteContinuation = textContent.slice(0, newlineIndex).trim();
            restOfSec2Text = textContent.slice(newlineIndex + 1).trim();
          } else {
            footnoteContinuation = textContent.trim();
          }

          sec1.text = (sec1.text || '') + '\n\n' + `[Footnote: ${headingText} ${footnoteContinuation}]`;
          if (restOfSec2Text) sec2.text = (sec2.text || '') + '\n' + restOfSec2Text;
          if (footnoteSec.clauses) sec2.clauses = [...(sec2.clauses || []), ...footnoteSec.clauses];
          sections = [...sections.slice(0, 2), ...sections.slice(3)];
        }

        for (const sec of sections) {
          const secNum = sec.section_number?.toString().trim();
          const chapCode = sec.chapter?.code?.toString().trim() || 'I';
          const chapTitle = sec.chapter?.title?.trim() || 'PRELIMINARY';
          const contentHi = hiMap.get(secNum) || '';

          let body = cleanText(sec.text || '');
          if (!body && sec.clauses) {
            body = sec.clauses.map((c: any) => `${c.label ? `(${c.label}) ` : ''}${c.text ? cleanText(c.text) : ''}`).join('\n');
          }

          const sectionObj = parseSection(secNum, sec.heading || `Section ${secNum}`, body || 'No description available.', undefined, contentHi);
          if (!chaptersMap.has(chapCode)) {
            chaptersMap.set(chapCode, { title: chapTitle, sections: [] });
          }
          chaptersMap.get(chapCode)!.sections.push(sectionObj);

          actSections.push({
            actShortName: na.shortName,
            chapterNumber: chapCode,
            section_number: secNum,
            title: sectionObj.title,
            content: sectionObj.content,
            content_hi: sectionObj.content_hi,
            clean_title: sectionObj.clean_title,
            clean_title_hi: sectionObj.clean_title_hi,
            introduction_text: sectionObj.introduction_text,
            introduction_text_hi: sectionObj.introduction_text_hi,
            content_blocks: sectionObj.content_blocks,
            content_blocks_hi: sectionObj.content_blocks_hi
          });
        }

        const chapters: IChapter[] = Array.from(chaptersMap.entries()).map(([code, data]) => ({
          chapterNumber: code,
          title: data.title,
          sections: data.sections
        }));

        await queueActWithSections(
          {
            actName: na.actName,
            shortName: na.shortName,
            year: na.year,
            description: na.description,
            chapters
          },
          actSections
        );
      }

      // --- 2. Constitution of India ---
      const constPath = !skipAlreadyPresentActs || !existingActCodes.has('CONSTITUTION')
        ? findSeedFile('raw/constitution_en.json')
        : null;
      if (constPath) {
        const constData = JSON.parse(fs.readFileSync(constPath, 'utf-8'));
        const articles = constData.articles || [];
        const chaptersMap = new Map<string, { title: string; sections: ISection[] }>();
        const actSections: any[] = [];

        for (const art of articles) {
          const artNum = art.article_number?.toString().trim();
          const partCode = art.part?.part_code?.toString().trim() || 'I';
          const partTitle = art.part?.title?.trim() || 'THE UNION AND ITS TERRITORY';

          const sectionObj = parseSection(artNum, art.heading || `Article ${artNum}`, art.text || '');
          if (!chaptersMap.has(partCode)) {
            chaptersMap.set(partCode, { title: partTitle, sections: [] });
          }
          chaptersMap.get(partCode)!.sections.push(sectionObj);

          actSections.push({
            actShortName: 'Constitution',
            chapterNumber: partCode,
            section_number: artNum,
            title: sectionObj.title,
            content: sectionObj.content,
            clean_title: sectionObj.clean_title,
            introduction_text: sectionObj.introduction_text,
            content_blocks: sectionObj.content_blocks
          });
        }

        const chapters: IChapter[] = Array.from(chaptersMap.entries()).map(([code, data]) => ({
          chapterNumber: code,
          title: data.title,
          sections: data.sections
        }));

        await queueActWithSections(
          {
            actName: 'Constitution of India',
            shortName: 'Constitution',
            year: 1950,
            description: 'The supreme law of India.',
            chapters
          },
          actSections
        );
      }

      // --- 3. IPC, CrPC, IEA, NIA ---
      const oldActs = [
        { fileName: 'ipc.json', shortName: 'IPC', actName: 'Indian Penal Code', year: 1860, description: 'The official criminal code of India (historical, replaced by BNS).' },
        { fileName: 'crpc.json', shortName: 'CrPC', actName: 'Code of Criminal Procedure', year: 1973, description: 'The procedure for administration of criminal law in India (historical, replaced by BNSS).' },
        { fileName: 'iea.json', shortName: 'IEA', actName: 'Indian Evidence Act', year: 1872, description: 'The rules of evidence for Indian courts (historical, replaced by BSA).' },
        { fileName: 'nia.json', shortName: 'NIA', actName: 'Negotiable Instruments Act', year: 1881, description: 'Laws relating to promissory notes, bills of exchange and cheques in India.' }
      ];

      for (const oa of oldActs) {
        if (skipAlreadyPresentActs && existingActCodes.has(oa.shortName.toUpperCase())) continue;
        const filePath = findSeedFile(`raw/${oa.fileName}`);
        if (!filePath) continue;

        const rawData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const chaptersMap = new Map<string, { title: string; sections: ISection[] }>();
        const actSections: any[] = [];

        for (const item of rawData) {
          const secNum = (item.section !== undefined ? item.section : item.Section)?.toString().trim();
          if (!secNum) continue;

          const chapNum = item.chapter ? item.chapter.toString().trim() : 'I';
          const chapTitle = item.chapter_title?.trim() || `Chapter ${chapNum}`;

          const sectionObj = parseSection(secNum, item.section_title || `Section ${secNum}`, item.section_desc || '');
          if (!chaptersMap.has(chapNum)) {
            chaptersMap.set(chapNum, { title: chapTitle, sections: [] });
          }
          chaptersMap.get(chapNum)!.sections.push(sectionObj);

          actSections.push({
            actShortName: oa.shortName,
            chapterNumber: chapNum,
            section_number: secNum,
            title: sectionObj.title,
            content: sectionObj.content,
            clean_title: sectionObj.clean_title,
            introduction_text: sectionObj.introduction_text,
            content_blocks: sectionObj.content_blocks
          });
        }

        const chapters: IChapter[] = Array.from(chaptersMap.entries()).map(([code, data]) => ({
          chapterNumber: code,
          title: data.title,
          sections: data.sections
        }));

        await queueActWithSections(
          {
            actName: oa.actName,
            shortName: oa.shortName,
            year: oa.year,
            description: oa.description,
            chapters
          },
          actSections
        );
      }

      // --- 4. CPC, MVA, IDA ---
      const flatActs = [
        { fileName: 'cpc.json', shortName: 'CPC', actName: 'Code of Civil Procedure', year: 1908, description: 'The procedure for civil dispute resolution in India.' },
        { fileName: 'MVA.json', shortName: 'MVA', actName: 'Motor Vehicles Act', year: 1988, description: 'Laws relating to road transport vehicles in India.' },
        { fileName: 'ida.json', shortName: 'IDA', actName: 'Indian Divorce Act', year: 1869, description: 'Laws relating to divorce among Christians in India.' }
      ];

      for (const fa of flatActs) {
        if (skipAlreadyPresentActs && existingActCodes.has(fa.shortName.toUpperCase())) continue;
        const filePath = findSeedFile(`raw/${fa.fileName}`);
        if (!filePath) continue;

        const rawData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const sections: ISection[] = [];
        const actSections: any[] = [];

        for (const item of rawData) {
          const secNum = (item.section !== undefined ? item.section : item.Section)?.toString().trim();
          if (!secNum) continue;

          const sectionObj = parseSection(secNum, item.title || item.section_title || `Section ${secNum}`, item.description || item.section_desc || '');
          sections.push(sectionObj);

          actSections.push({
            actShortName: fa.shortName,
            chapterNumber: 'I',
            section_number: secNum,
            title: sectionObj.title,
            content: sectionObj.content,
            clean_title: sectionObj.clean_title,
            introduction_text: sectionObj.introduction_text,
            content_blocks: sectionObj.content_blocks
          });
        }

        const chapters: IChapter[] = [{ chapterNumber: 'I', title: 'Sections', sections }];
        await queueActWithSections(
          {
            actName: fa.actName,
            shortName: fa.shortName,
            year: fa.year,
            description: fa.description,
            chapters
          },
          actSections
        );
      }

      // --- 5. Structured JSON Acts (HMA, RTI, DVA, HSA) ---
      const structuredActs = [
        { fileName: 'hma.json', shortName: 'HMA', actName: 'Hindu Marriage Act', year: 1955, description: 'Laws relating to marriage and divorce among Hindus in India.' },
        { fileName: 'rti.json', shortName: 'RTI', actName: 'Right to Information Act', year: 2005, description: 'An Act to provide for setting out the practical regime of right to information for citizens.' },
        { fileName: 'dva.json', shortName: 'DVA', actName: 'Domestic Violence Act', year: 2005, description: 'An Act to provide for more effective protection of the rights of women guaranteed under the Constitution who are victims of violence.' },
        { fileName: 'hsa.json', shortName: 'HSA', actName: 'Hindu Succession Act', year: 1956, description: 'An Act to amend and codify the law relating to intestate succession among Hindus.' }
      ];

      for (const sa of structuredActs) {
        if (skipAlreadyPresentActs && existingActCodes.has(sa.shortName.toUpperCase())) continue;
        const filePath = findSeedFile(`raw/${sa.fileName}`);
        if (!filePath) continue;

        const rawData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const chaptersMap = new Map<string, { title: string; sections: ISection[] }>();
        const actSections: any[] = [];

        for (const item of rawData) {
          const secNum = item.section?.toString().trim();
          if (!secNum) continue;

          const chapNum = item.chapter ? item.chapter.toString().trim() : '1';
          const chapTitle = item.chapter_title?.trim() || `Chapter ${chapNum}`;

          const sectionObj = parseSection(secNum, item.section_title || `Section ${secNum}`, item.section_desc || '');
          if (!chaptersMap.has(chapNum)) {
            chaptersMap.set(chapNum, { title: chapTitle, sections: [] });
          }
          chaptersMap.get(chapNum)!.sections.push(sectionObj);

          actSections.push({
            actShortName: sa.shortName,
            chapterNumber: chapNum,
            section_number: secNum,
            title: sectionObj.title,
            content: sectionObj.content,
            clean_title: sectionObj.clean_title,
            introduction_text: sectionObj.introduction_text,
            content_blocks: sectionObj.content_blocks
          });
        }

        const chapters: IChapter[] = Array.from(chaptersMap.entries()).map(([code, data]) => ({
          chapterNumber: code,
          title: data.title,
          sections: data.sections
        }));

        await queueActWithSections(
          {
            actName: sa.actName,
            shortName: sa.shortName,
            year: sa.year,
            description: sa.description,
            chapters
          },
          actSections
        );
      }

      // --- 6. Annotated Central Acts Library (Streamed object-by-object to avoid V8 heap spike) ---
      if (centralActsPath) {
        console.log(`📖 Streaming Central Acts Library from ${centralActsPath}...`);
        const streamedCount = await streamJsonArrayObjects<any>(centralActsPath, async (act) => {
          const norm = normalizeActInfo(act.actName || act.name || act.title, act.shortName, act.year);
          const normUpper = norm.shortName.toUpperCase();
          if ((skipAlreadyPresentActs && existingActCodes.has(normUpper)) || acceptedActCodes.has(normUpper)) {
            return;
          }

          const actSections: any[] = [];
          if (Array.isArray(act.chapters)) {
            for (const chap of act.chapters) {
              if (!Array.isArray(chap.sections)) continue;
              for (const sec of chap.sections) {
                actSections.push({
                  actShortName: norm.shortName,
                  chapterNumber: chap.chapterNumber,
                  section_number: sec.section_number,
                  title: sec.title,
                  content: sec.content,
                  clean_title: sec.title,
                  content_blocks: [{ type: 'paragraph', text: sec.content }]
                });
              }
            }
          }

          await queueActWithSections(act, actSections);
        });
        console.log(`  Streamed ${streamedCount} acts from Central Acts Library seed.`);
      }

      await flushPendingBatches(true);

      await SeedManifestModel.updateOne(
        { key: 'autoSeeder:bareActs' },
        {
          $set: {
            contentHash: corpusHash,
            itemCount: existingActCodes.size + addedActsCount,
            lastSyncedAt: new Date()
          }
        },
        { upsert: true }
      );

      const duration = ((Date.now() - startTime) / 1000).toFixed(2);
      console.log(`✅ BareActs check complete! Added ${addedActsCount} new Acts & ${addedSectionsCount} Sections in ${duration}s.`);
    }
  } catch (error: any) {
    console.error('❌ Auto-seeding check failed:', error.message);
  }
  } finally {
    await releaseSeedLease(leaseKey, leaseOwner);
  }
};
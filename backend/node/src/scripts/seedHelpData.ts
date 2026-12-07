import mongoose from 'mongoose';
import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';
import HelpCategory from '../models/HelpCategory';
import HelpRoadmap from '../models/HelpRoadmap';
import HelpHelpline from '../models/HelpHelpline';
import { defaultHelpRoadmaps } from '../data/defaultHelpRoadmaps';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const categories = [
  {
    id: 'Property Dispute',
    name: 'Property Dispute',
    icon: 'home',
    description: 'Legal issues related to land ownership, tenancy, builder disputes, RERA complaints, and property registration.',
    subcategories: ['Land Ownership', 'Tenancy Dispute', 'Builder Fraud', 'RERA Complaint', 'Property Registration', 'Ancestral Property', 'Encroachment']
  },
  {
    id: 'Family Law',
    name: 'Family Law',
    icon: 'users',
    description: 'Matters regarding marriage, divorce, child custody, alimony, and inheritance.',
    subcategories: ['Divorce', 'Mutual Divorce', 'Child Custody', 'Alimony / Maintenance', 'Inheritance', 'Wills & Estates']
  },
  {
    id: 'Consumer Complaint',
    name: 'Consumer Complaint',
    icon: 'shopping-cart',
    description: 'Redressal against defective goods, deficient services, overcharging, and unfair trade practices.',
    subcategories: ['Product Defect', 'Service Deficiency', 'Online Scam', 'Insurance Claim', 'Banking Dispute', 'Medical Negligence']
  },
  {
    id: 'Labour Issue',
    name: 'Labour Issue',
    icon: 'briefcase',
    description: 'Employee-employer disputes, wage claims, wrongful termination, and workplace harassment.',
    subcategories: ['Unpaid Wages', 'Wrongful Termination', 'PF / Gratuity Dispute', 'Workplace Harassment', 'Contract Breach']
  },
  {
    id: 'Criminal Matter',
    name: 'Criminal Matter',
    icon: 'scale',
    description: 'Defense representation, bail applications, police harassment, and filing FIRs.',
    subcategories: ['FIR Filing', 'Bail Application', 'Anticipatory Bail', 'Police Harassment', 'Cheque Bounce']
  },
  {
    id: 'Business Dispute',
    name: 'Business Dispute',
    icon: 'building',
    description: 'Company formation, partnership disputes, commercial contracts, and intellectual property rights.',
    subcategories: ['Contract Violation', 'Partnership Dispute', 'IPR Infringement', 'Taxation Issue', 'Debt Recovery']
  },
  {
    id: 'Cyber Crime',
    name: 'Cyber Crime',
    icon: 'shield',
    description: 'Reporting phishing scams, online identity theft, hacking, cyberbullying, and financial frauds.',
    subcategories: ['Phishing / Online Scam', 'Hacking', 'Identity Theft', 'Cyber Bullying', 'Financial Fraud']
  },
  {
    id: 'Other / Not Sure',
    name: 'Other / Not Sure',
    icon: 'question',
    description: 'Describe your situation to our AI Assistant to find relevant resources and categories.',
    subcategories: ['General Consultation', 'Unsure of Category']
  }
];

const helplines = [
  // General Helplines
  {
    name: 'National Legal Aid Helpline (NALSA)',
    number: '15100',
    description: 'Free legal aid services and counseling available 24/7 across India. Click to connect to a DLSA front office.',
    category: 'General'
  },
  {
    name: 'Emergency Police Support',
    number: '112',
    description: 'National emergency service provider for police, fire, and ambulance.',
    category: 'General'
  },
  {
    name: 'Elderline (Senior Citizens)',
    number: '14567',
    description: 'National helpline for senior citizens providing advice, guidance, and rescue services.',
    category: 'General'
  },
  // Cyber Crime
  {
    name: 'National Cyber Crime Helpline',
    number: '1930',
    description: 'Toll-free emergency number to report financial cyber fraud immediately (Golden Hour window).',
    category: 'Cyber Crime'
  },
  {
    name: 'State Bank of India (SBI) Fraud Block Helpline',
    number: '1800111109',
    description: 'Immediate toll-free hotline to report unauthorized transactions and block SBI credit/debit cards and netbanking.',
    category: 'Cyber Crime'
  },
  {
    name: 'HDFC Bank Cyber Fraud Support',
    number: '18002664332',
    description: 'Direct HDFC customer security hotline to block accounts, credit cards, and UPI handlers following cyber theft.',
    category: 'Cyber Crime'
  },
  {
    name: 'ICICI Bank Fraud Reporting Desk',
    number: '18002662',
    description: '24/7 dedicated ICICI toll-free customer desk to freeze compromised digital banking services.',
    category: 'Cyber Crime'
  },
  {
    name: 'Axis Bank Emergency Blocking Hotline',
    number: '18604195555',
    description: 'Axis bank hotline to freeze netbanking access, block UPI transactions, and deactivate credit/debit cards.',
    category: 'Cyber Crime'
  },
  // Family Law & Domestic Abuse
  {
    name: 'National Women Helpline (NCW)',
    number: '1091',
    description: 'Dedicated helpline for women facing harassment or domestic distress.',
    category: 'Family Law'
  },
  {
    name: 'Women & Child Helpline',
    number: '181',
    description: 'Single contact number for women in distress, functioning 24/7.',
    category: 'Family Law'
  },
  {
    name: 'Childline India',
    number: '1098',
    description: '24/7 free emergency phone outreach service for children in need of care and protection.',
    category: 'Family Law'
  },
  // Consumer
  {
    name: 'National Consumer Helpline',
    number: '1915',
    description: 'Government toll-free helpline for consumer grievance registration and company resolution.',
    category: 'Consumer Complaint'
  },
  // Labour
  {
    name: 'Labour Grievance Cell',
    number: '155214',
    description: 'Shram Suvidha helpline for workers and industrial dispute guidance.',
    category: 'Labour Issue'
  }
];

const roadmaps = defaultHelpRoadmaps;

const seedHelpData = async () => {
  try {
    const mongoUri = process.env.MONGODB_URI as string;
    if (!mongoUri) {
      throw new Error('MONGODB_URI environment variable is missing.');
    }
    console.log('📦 Connecting to MongoDB to seed categories/roadmaps/helplines...');
    await mongoose.connect(mongoUri);
    console.log('✅ Connected to MongoDB!');

    console.log('🗑️  Clearing existing HelpCategory, HelpRoadmap, HelpHelpline records...');
    await HelpCategory.deleteMany({});
    await HelpRoadmap.deleteMany({});
    await HelpHelpline.deleteMany({});

    console.log('💾 Seeding HelpCategory records...');
    for (const cat of categories) {
      await new HelpCategory(cat).save();
      console.log(`  ✅ Seeded Category: ${cat.name}`);
    }

    console.log('💾 Seeding HelpRoadmap records...');
    for (const rm of roadmaps) {
      await new HelpRoadmap(rm).save();
      console.log(`  ✅ Seeded Roadmap: ${rm.category}`);
    }

    console.log('💾 Seeding HelpHelpline records...');
    const processedHelplineIds = new Set();
    for (const hp of helplines) {
      const hash = crypto.createHash('md5').update(hp.name).digest('hex');
      const deterministicId = hash.substring(0, 24);
      if (processedHelplineIds.has(deterministicId)) {
        console.log(`  ⚠️ Skipping duplicate helpline: "${hp.name}"`);
        continue;
      }
      processedHelplineIds.add(deterministicId);
      await new HelpHelpline({
        _id: new mongoose.Types.ObjectId(deterministicId),
        ...hp
      }).save();
      console.log(`  ✅ Seeded Helpline: ${hp.name} [ID: ${deterministicId}]`);
    }

    console.log('\n🎉 Help metadata seeded successfully!');
    process.exit(0);
  } catch (error: any) {
    console.error('❌ Seeding help data failed:', error.message);
    process.exit(1);
  }
};

seedHelpData();
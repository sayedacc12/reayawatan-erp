/** التوظيف والمقابلات الشخصية (الإجراء QP-HR-01): الأنواع والألوان المشتركة بين الشاشات */

export interface Criterion { code: string; name: string; description: string | null; weight: number }
export interface RecruitmentConfig { criteria: Criterion[]; passScore: number; minCommittee: number; requireInterview: boolean; updatedByName?: string; updatedAt?: string }
export interface Lookups {
  config: RecruitmentConfig;
  jobs: { id: string; code: string; title: string; status: string }[];
  employees: { id: string; fullName: string; jobTitle: string | null }[];
  postings: { id: string; title: string; jobId: string; isPublished: boolean }[];
  statuses: Record<string, string>; sources: Record<string, string>; engagements: Record<string, string>; modes: Record<string, string>;
  recommendations: Record<string, string>; interviewStatuses: Record<string, string>;
}
export interface CandidateRow {
  id: string; candidateNo: number; fullName: string; email: string; phone: string | null; source: string; sourceLabel: string; jobId: string | null; jobTitle: string | null;
  engagement: string; education: string | null; experienceYears: number | null; status: string; statusLabel: string; hasCv: boolean; createdAt: string; score: number | null;
}
export interface History { action: string; actionLabel: string; note: string | null; actorName: string; at: string }
export interface Candidate {
  id: string; candidateNo: number; fullName: string; email: string; phone: string | null; city: string | null; nationality: string | null; gender: 'male' | 'female' | null;
  education: string | null; specialization: string | null; experienceYears: number | null; currentEmployer: string | null; availability: string | null; coverLetter: string | null;
  relativeDisclosure: string | null; source: string; sourceLabel: string; postingId: string | null; postingTitle: string | null; jobId: string | null; jobTitle: string | null;
  engagement: 'staff' | 'contractor'; engagementLabel: string; cvName: string | null; hasCv: boolean; status: string; statusLabel: string; note: string | null;
  employeeId: string | null; employee: { id: string; fullName: string; employeeNo: number } | null; consentAt: string | null; createdAt: string; createdByName: string;
  interviews: { id: string; interviewNo: number; round: number; interviewDate: string; jobTitle: string | null; score: number | null; recommendation: string | null; status: string; statusLabel: string }[];
  history: History[];
}
export interface Member { key: string; employeeId: string | null; name: string; title: string | null; role: 'chair' | 'member' }
export interface Evaluation {
  memberKey: string; scores: Record<string, number>; total: number; strengths: string | null; weaknesses: string | null; recommendation: 'accept' | 'reject' | 'hold';
  note: string | null; noConflict: true; enteredByName: string; at: string;
}
export interface Checks { qualifications: boolean; experience: boolean; noLegalBar: boolean; noRelative: boolean }
export interface Interview {
  id: string; interviewNo: number; round: number; interviewDate: string; interviewTime: string | null; mode: string; modeLabel: string; location: string | null;
  committee: Member[]; criteria: Criterion[]; passScore: number; evaluations: Evaluation[]; score: number | null; recommendation: 'accept' | 'reject' | 'hold' | null;
  recommendationLabel: string | null; recommendationNote: string | null; checks: Checks | null; recommendedByName: string | null; recommendedAt: string | null;
  status: string; statusLabel: string; decisionNote: string | null; boardDecisionRef: string | null; decidedByName: string | null; decidedAt: string | null;
  createdByName: string; createdAt: string; minCommittee: number; canDecide: boolean;
  job: { id: string; code: string; title: string; qualifications: string | null; experienceYears: number; purpose: string | null; qualityCode: string | null } | null;
  candidate: {
    id: string; candidateNo: number; fullName: string; email: string; phone: string | null; city: string | null; nationality: string | null; gender: string | null;
    education: string | null; specialization: string | null; experienceYears: number | null; currentEmployer: string | null; availability: string | null;
    relativeDisclosure: string | null; engagement: string; engagementLabel: string; sourceLabel: string; status: string; statusLabel: string; hasCv: boolean; employeeId: string | null;
  };
  history: History[];
}
export interface HireDraft {
  candidateId: string; fullName: string; email: string | null; phone: string | null; nationality: string | null; isSaudi: boolean; gender: 'male' | 'female' | null;
  jobId: string | null; employmentKind: 'staff' | 'contractor';
}

export const EDUCATION = ['ثانوي', 'دبلوم', 'بكالوريوس', 'ماجستير', 'دكتوراه', 'أخرى'];
export const CAND_COLOR: Record<string, string> = {
  new: '#0ea5e9', screening: '#6366f1', interview: '#f59e0b', pending: '#f97316', approved: '#10b981', rejected: '#ef4444', on_hold: '#94a3b8', hired: '#047857', withdrawn: '#94a3b8',
};
export const INT_COLOR: Record<string, string> = { scheduled: '#f59e0b', pending: '#f97316', approved: '#10b981', rejected: '#ef4444', on_hold: '#94a3b8', cancelled: '#94a3b8' };
export const REC_COLOR: Record<string, string> = { accept: '#10b981', reject: '#ef4444', hold: '#94a3b8' };
/** وصف الدرجة في نموذج التقييم */
export const SCALE = [
  { v: 1, l: 'ضعيف' }, { v: 2, l: 'مقبول' }, { v: 3, l: 'جيد' }, { v: 4, l: 'جيد جدًا' }, { v: 5, l: 'ممتاز' },
];
/** نتيجة عضو من 100 بالأوزان (مثل الخادم) لعرضها أثناء التعبئة */
export function memberTotal(criteria: Criterion[], scores: Record<string, number>) {
  const w = criteria.reduce((s, c) => s + c.weight, 0);
  const sum = criteria.reduce((s, c) => s + ((scores[c.code] ?? 0) / 5) * c.weight, 0);
  return w ? Math.round((sum / w) * 10000) / 100 : 0;
}
export const tag = (color: string) => ({ background: `${color}22`, color });

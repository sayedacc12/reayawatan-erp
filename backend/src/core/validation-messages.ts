import { BadRequestException, ValidationError } from '@nestjs/common';

/**
 * رسائل التحقق بالعربية لكل النظام: الرسالة العربية المكتوبة في الحقل تبقى كما هي، والرسالة الإنجليزية
 * الافتراضية من class-validator تُستبدل بعبارة عربية بسيطة تذكر اسم الحقل. والحقول غير المتوقعة في الطلب
 * تُجمع في رسالة واحدة توجّه المستخدم لتحديث الصفحة، بدل سطر إنجليزي لكل حقل.
 */

const ARABIC = /[؀-ۿ]/;

/** أسماء عربية للحقول الشائعة؛ ما لم يُذكر يظهر باسمه كما هو */
const FIELD_NAMES: Record<string, string> = {
  title: 'العنوان', name: 'الاسم', fullName: 'الاسم الكامل', description: 'الوصف', note: 'الملاحظة', notes: 'الملاحظات', code: 'الرمز',
  email: 'البريد الإلكتروني', phone: 'رقم الجوال', mobile: 'رقم الجوال', password: 'كلمة المرور', username: 'اسم المستخدم', login: 'اسم الدخول',
  amount: 'المبلغ', date: 'التاريخ', startDate: 'تاريخ البداية', endDate: 'تاريخ النهاية', dueDate: 'تاريخ الاستحقاق', status: 'الحالة',
  category: 'التصنيف', type: 'النوع', kind: 'النوع', source: 'المصدر', unitId: 'الوحدة', ownerName: 'المالك', reason: 'السبب',
  quantity: 'الكمية', price: 'السعر', year: 'السنة', month: 'الشهر', items: 'البنود', lines: 'البنود', actions: 'الإجراءات', file: 'الملف',
  decision: 'القرار', priority: 'الأولوية', frequency: 'الدورية', treatment: 'المعالجة', causes: 'الأسباب', consequences: 'النتائج المحتملة',
  likelihood: 'الاحتمالية', impact: 'الأثر', inherentLikelihood: 'الاحتمالية الكامنة', inherentImpact: 'الأثر الكامن',
  residualLikelihood: 'الاحتمالية المتبقية', residualImpact: 'الأثر المتبقي', identifiedDate: 'تاريخ التحديد', nationalId: 'رقم الهوية',
};

const label = (path: string) => {
  const last = path.replace(/\[\d+\]/g, '').split('.').pop() ?? path;
  const row = [...path.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]) + 1);
  const name = FIELD_NAMES[last] ? `«${FIELD_NAMES[last]}»` : `«${last}»`;
  return row.length ? `${name} في السطر ${row.join('-')}` : name;
};
const num = (msg: string) => msg.match(/-?\d+(\.\d+)?/)?.[0] ?? '';

/** عبارة عربية لقيد بالإنجليزية، أو null إن لم يُعرف (فتُبنى عبارة عامة) */
function arabicFor(key: string, msg: string, field: string): string {
  const n = num(msg);
  switch (key) {
    case 'isNotEmpty': case 'isDefined': case 'arrayNotEmpty': return `${field} مطلوب`;
    case 'isString': return `${field} يجب أن يكون نصًا`;
    case 'isInt': return `${field} يجب أن يكون رقمًا صحيحًا`;
    case 'isNumber': case 'isNumberString': case 'isDecimal': return `${field} يجب أن يكون رقمًا`;
    case 'isPositive': return `${field} يجب أن يكون أكبر من صفر`;
    case 'min': return `${field} يجب ألا يقل عن ${n}`;
    case 'max': return `${field} يجب ألا يزيد على ${n}`;
    case 'minLength': return `${field} يجب ألا يقل عن ${n} حرفًا`;
    case 'maxLength': return `${field} يجب ألا يزيد على ${n} حرفًا`;
    case 'length': return `طول ${field} غير صحيح`;
    case 'arrayMinSize': return `أضف ${n} على الأقل في ${field}`;
    case 'arrayMaxSize': return `الحد الأعلى ${n} في ${field}`;
    case 'arrayUnique': return `في ${field} قيم مكررة`;
    case 'isArray': return `${field} يجب أن يكون قائمة`;
    case 'isObject': case 'nestedValidation': return `${field} غير مكتمل`;
    case 'isBoolean': return `${field} يجب أن يكون نعم أو لا`;
    case 'isUuid': case 'isUUID': return `${field}: القيمة المختارة غير صالحة`;
    case 'isIn': case 'isEnum': return `${field}: اختر قيمة من القائمة`;
    case 'isDateString': case 'isIso8601': case 'isISO8601': case 'isDate': return `${field} يجب أن يكون تاريخًا صحيحًا`;
    case 'isEmail': return `${field} غير صحيح`;
    case 'matches': return `صيغة ${field} غير صحيحة`;
    default: return `${field} غير صحيح`;
  }
}

/** كل الأخطاء مسطحة بمسارها (actions[0].title) */
function flatten(errors: ValidationError[], parent = ''): { path: string; key: string; msg: string }[] {
  const out: { path: string; key: string; msg: string }[] = [];
  for (const e of errors) {
    const path = parent ? (/^\d+$/.test(e.property) ? `${parent}[${e.property}]` : `${parent}.${e.property}`) : e.property;
    for (const [key, msg] of Object.entries(e.constraints ?? {})) out.push({ path, key, msg });
    if (e.children?.length) out.push(...flatten(e.children, path));
  }
  return out;
}

export function arabicValidationMessages(errors: ValidationError[]): string[] {
  const all = flatten(errors);
  const unexpected = all.filter((x) => x.key === 'whitelistValidation').map((x) => x.path);
  const messages: string[] = [];
  for (const x of all) {
    if (x.key === 'whitelistValidation') continue;
    const m = ARABIC.test(x.msg) ? x.msg : arabicFor(x.key, x.msg, label(x.path));
    if (!messages.includes(m)) messages.push(m);
  }
  if (unexpected.length) {
    const shown = unexpected.slice(0, 5).join('، ');
    messages.push(`أُرسلت مع الطلب بيانات لا يقبلها النظام (${shown}${unexpected.length > 5 ? ` و${unexpected.length - 5} غيرها` : ''}). لم يُحفظ شيء. حدّث الصفحة وأعد المحاولة، وإن تكرر فأبلغ الدعم الفني`);
  }
  return messages.length ? messages : ['البيانات المرسلة غير صحيحة'];
}

export const arabicValidationFactory = (errors: ValidationError[]) => new BadRequestException(arabicValidationMessages(errors));

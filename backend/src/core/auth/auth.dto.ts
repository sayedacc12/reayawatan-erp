import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { IsStrongPassword } from '../validation';

export class LoginDto {
  /** البريد الإلكتروني أو اسم المستخدم */
  @ValidateIf((o: LoginDto) => o.email === undefined)
  @IsString({ message: 'اكتب البريد الإلكتروني أو اسم المستخدم' })
  @MinLength(1, { message: 'اكتب البريد الإلكتروني أو اسم المستخدم' })
  @MaxLength(254)
  login?: string;

  /** الاسم القديم للحقل، مقبول للتوافق مع الواجهات القديمة */
  @IsOptional()
  @IsString()
  @MaxLength(254)
  email?: string;

  @IsString()
  @MinLength(1, { message: 'كلمة المرور مطلوبة' })
  @MaxLength(200)
  password!: string;

  /** معرف الشركة (slug) من رابط صفحة دخولها. بدونه الدخول لمدير المنصة فقط */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organization?: string;

  /** رموز الأجهزة الموثوقة المحفوظة في هذا المتصفح (لتخطي رمز التحقق بخطوتين فيها) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  deviceTokens?: string[];
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(1, { message: 'كلمة المرور الحالية مطلوبة' })
  currentPassword!: string;

  @IsStrongPassword()
  newPassword!: string;
}

export class ForgotPasswordDto {
  /** البريد الإلكتروني أو اسم المستخدم */
  @IsString({ message: 'اكتب البريد الإلكتروني أو اسم المستخدم' })
  @MinLength(1, { message: 'اكتب البريد الإلكتروني أو اسم المستخدم' })
  @MaxLength(254)
  login!: string;

  /** معرف الشركة من رابط صفحة دخولها، وبدونه الطلب لفريق المنصة */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organization?: string;
}

/** الخطوة الثانية من الدخول */
export class LoginTwoFactorDto {
  @IsString()
  @MinLength(20)
  @MaxLength(2000)
  token!: string;

  @IsString({ message: 'اكتب الرمز' })
  @MinLength(1, { message: 'اكتب الرمز' })
  @MaxLength(20)
  code!: string;

  /** تذكّر هذا الجهاز 30 يومًا */
  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}

export class TwoFactorTokenDto {
  @IsString()
  @MinLength(20)
  @MaxLength(2000)
  token!: string;
}

export class TwoFactorSetupDto {
  @IsIn(['totp', 'sms'], { message: 'اختر طريقة التحقق' })
  method!: 'totp' | 'sms';

  @IsString()
  @MinLength(1, { message: 'كلمة المرور مطلوبة' })
  @MaxLength(200)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;
}

export class TwoFactorCodeDto {
  @IsString({ message: 'اكتب الرمز' })
  @MinLength(1, { message: 'اكتب الرمز' })
  @MaxLength(20)
  code!: string;
}

/** تأكيد التفعيل: رمز التطبيق أو الرسالة، ورمز البريد */
export class TwoFactorEnableDto {
  @IsString({ message: 'اكتب الرمز' })
  @MinLength(1, { message: 'اكتب الرمز' })
  @MaxLength(20)
  code!: string;

  @IsString({ message: 'اكتب الرمز المرسل إلى بريدك' })
  @MinLength(1, { message: 'اكتب الرمز المرسل إلى بريدك' })
  @MaxLength(20)
  emailCode!: string;
}

export class TwoFactorDisableDto {
  @IsString()
  @MinLength(1, { message: 'كلمة المرور مطلوبة' })
  @MaxLength(200)
  password!: string;

  @IsString({ message: 'اكتب الرمز أو رمز استعادة' })
  @MinLength(1, { message: 'اكتب الرمز أو رمز استعادة' })
  @MaxLength(20)
  code!: string;
}

export class TwoFactorPasswordDto {
  @IsString()
  @MinLength(1, { message: 'كلمة المرور مطلوبة' })
  @MaxLength(200)
  password!: string;
}

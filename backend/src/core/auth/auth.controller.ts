import { Body, Controller, Delete, Get, HttpCode, Ip, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AuthService } from './auth.service';
import {
  ChangePasswordDto, ForgotPasswordDto, LoginDto, LoginTwoFactorDto, TwoFactorDisableDto, TwoFactorEnableDto,
  TwoFactorPasswordDto, TwoFactorSetupDto, TwoFactorTokenDto,
} from './auth.dto';
import { AllowDuringTwoFactorSetup, AllowWithTempPassword, AuthenticatedOnly, AuthUser, CurrentUser, Public } from './decorators';
import { ClientInfo, TwoFactorService } from './two-factor.service';

const clientOf = (req: Request): ClientInfo => ({ ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });
const OWN = 'حساب المستخدم نفسه: التحقق بخطوتين وأجهزته الموثوقة';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly twoFactor: TwoFactorService) {}

  /** الدخول الموحد لكل وحدات النظام */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto.login ?? dto.email ?? '', dto.password, dto.organization, { deviceTokens: dto.deviceTokens, client: clientOf(req) });
  }

  /** الخطوة الثانية لمن فعّل التحقق بخطوتين: رمز موقّع صالح 10 دقائق + الرمز. القفل 15 دقيقة بعد 5 أخطاء لكل حساب */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/two-factor')
  @HttpCode(200)
  loginTwoFactor(@Body() dto: LoginTwoFactorDto, @Req() req: Request) {
    return this.auth.loginTwoFactor(dto.token, dto.code, !!dto.remember, clientOf(req));
  }

  /** إعادة إرسال رمز الرسالة النصية أثناء الدخول (دقيقة بين رسالتين وخمس في الساعة) */
  @Public()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('login/two-factor/resend')
  @HttpCode(200)
  resendTwoFactor(@Body() dto: TwoFactorTokenDto) {
    return this.auth.resendTwoFactor(dto.token);
  }

  // ---------------- التحقق بخطوتين للمستخدم نفسه ----------------

  @AuthenticatedOnly(OWN)
  @AllowDuringTwoFactorSetup()
  @Get('two-factor')
  twoFactorStatus(@CurrentUser() user: AuthUser) {
    return this.twoFactor.status(user);
  }

  @AuthenticatedOnly(OWN)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @AllowDuringTwoFactorSetup()
  @Post('two-factor/setup')
  @HttpCode(200)
  twoFactorSetup(@CurrentUser() user: AuthUser, @Body() dto: TwoFactorSetupDto) {
    return this.twoFactor.setup(user, dto);
  }

  @AuthenticatedOnly(OWN)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @AllowDuringTwoFactorSetup()
  @Post('two-factor/setup/resend')
  @HttpCode(200)
  twoFactorSetupResend(@CurrentUser() user: AuthUser) {
    return this.twoFactor.resendSetup(user);
  }

  /** إعادة إرسال رمز التفعيل إلى البريد (دقيقة بين رسالتين) */
  @AuthenticatedOnly(OWN)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @AllowDuringTwoFactorSetup()
  @Post('two-factor/setup/email-resend')
  @HttpCode(200)
  twoFactorSetupEmailResend(@CurrentUser() user: AuthUser) {
    return this.twoFactor.resendSetupEmail(user);
  }

  @AuthenticatedOnly(OWN)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @AllowDuringTwoFactorSetup()
  @Post('two-factor/enable')
  @HttpCode(200)
  twoFactorEnable(@CurrentUser() user: AuthUser, @Body() dto: TwoFactorEnableDto, @Req() req: Request) {
    return this.twoFactor.enable(user, dto.code, dto.emailCode, clientOf(req));
  }

  @AuthenticatedOnly(OWN)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('two-factor/disable')
  @HttpCode(200)
  twoFactorDisable(@CurrentUser() user: AuthUser, @Body() dto: TwoFactorDisableDto, @Req() req: Request) {
    return this.twoFactor.disable(user, dto.password, dto.code, clientOf(req));
  }

  @AuthenticatedOnly(OWN)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('two-factor/disable/send-code')
  @HttpCode(200)
  twoFactorDisableCode(@CurrentUser() user: AuthUser) {
    return this.twoFactor.sendDisableCode(user);
  }

  @AuthenticatedOnly(OWN)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('two-factor/recovery-codes')
  @HttpCode(200)
  twoFactorRecovery(@CurrentUser() user: AuthUser, @Body() dto: TwoFactorPasswordDto, @Req() req: Request) {
    return this.twoFactor.regenerate(user, dto.password, clientOf(req));
  }

  @AuthenticatedOnly(OWN)
  @Delete('devices/:id')
  revokeDevice(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.twoFactor.revokeOwnDevice(user, id, clientOf(req));
  }

  /** بيانات صفحة دخول الشركة (اسمها فقط) */
  @Public()
  @Get('org/:slug')
  organization(@Param('slug') slug: string) {
    return this.auth.organizationLogin(slug);
  }

  /** نسيت كلمة المرور: 5 طلبات كل 15 دقيقة لكل عنوان، والرد واحد دائمًا */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @Post('forgot')
  @HttpCode(200)
  forgot(@Body() dto: ForgotPasswordDto, @Ip() ip: string) {
    return this.auth.forgot(dto.login, dto.organization, ip ?? null);
  }

  @AllowWithTempPassword()
  @AllowDuringTwoFactorSetup()
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.session(user.id);
  }

  @AllowWithTempPassword()
  @AllowDuringTwoFactorSetup()
  @Post('change-password')
  @HttpCode(204)
  async changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    await this.auth.changePassword(user.id, dto.currentPassword, dto.newPassword);
  }
}

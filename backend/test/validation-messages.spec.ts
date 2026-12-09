import { Type } from 'class-transformer';
import { ArrayMaxSize, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, ValidateNested } from 'class-validator';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { arabicValidationFactory } from '../src/core/validation-messages';

class LineDto {
  @IsString() @MaxLength(5) title!: string;
}
class SampleDto {
  @IsString() @MaxLength(10) title!: string;
  @IsInt() @Max(5) likelihood!: number;
  @IsIn(['a', 'b'], { message: 'اختر النوع' }) kind!: string;
  @IsOptional() @ValidateNested({ each: true }) @Type(() => LineDto) @ArrayMaxSize(2) lines?: LineDto[];
}

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, exceptionFactory: arabicValidationFactory });
async function messages(body: unknown): Promise<string[]> {
  try {
    await pipe.transform(body, { type: 'body', metatype: SampleDto });
    return [];
  } catch (e) {
    return ((e as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('Arabic validation messages', () => {
  it('translates default messages, keeps Arabic ones, and groups unexpected fields', async () => {
    const m = await messages({ title: 'عنوان طويل جدًا جدًا', likelihood: 9, kind: 'x', lines: [{ title: 'طويل جدًا' }], id: '1', code: 'RSK-001' });
    expect(m).toContain('«العنوان» يجب ألا يزيد على 10 حرفًا');
    expect(m).toContain('«الاحتمالية» يجب ألا يزيد على 5');
    expect(m).toContain('اختر النوع');
    expect(m).toContain('«العنوان» في السطر 1 يجب ألا يزيد على 5 حرفًا');
    expect(m.find((x) => x.startsWith('أُرسلت مع الطلب بيانات لا يقبلها النظام (id، code)'))).toBeTruthy();
    expect(m.every((x) => /[؀-ۿ]/.test(x))).toBe(true);
    expect(await messages({ title: 'ok', likelihood: 2, kind: 'a' })).toEqual([]);
  });
});

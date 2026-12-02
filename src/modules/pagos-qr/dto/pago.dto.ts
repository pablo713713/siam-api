import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

/**
 * Forma de pago de una venta al contado o de un pago de crédito.
 * Es uno u otro (no hay pago mixto). Con QR firma el dueño de la cuenta QR:
 * elige su usuario en el combo y pone su contraseña cuando le llegó el pago.
 */
export class PagoDto {
  @IsIn(['EFECTIVO', 'QR'], {
    message: 'La forma de pago debe ser EFECTIVO o QR',
  })
  metodo: 'EFECTIVO' | 'QR';

  @ValidateIf((o: PagoDto) => o.metodo === 'QR')
  @IsString()
  @Length(7, 7, { message: 'Seleccione la cuenta QR' })
  cod_usu_cuenta_qr?: string;

  @ValidateIf((o: PagoDto) => o.metodo === 'QR')
  @IsString()
  @IsNotEmpty({ message: 'La cuenta QR debe ingresar su contraseña' })
  @MaxLength(100)
  password_cuenta_qr?: string;
}

export const TIPOS_PAGO_QR = [
  'VENTA',
  'PAGO_CREDITO',
  'PAGO_MULTIPLE',
] as const;
export type TipoPagoQr = (typeof TIPOS_PAGO_QR)[number];

export class FiltrosPagoQrDto {
  @IsOptional()
  @IsDateString({}, { message: 'fecha_ini debe ser una fecha (AAAA-MM-DD)' })
  fecha_ini?: string;

  @IsOptional()
  @IsDateString({}, { message: 'fecha_fin debe ser una fecha (AAAA-MM-DD)' })
  fecha_fin?: string;

  @IsOptional()
  @IsIn([...TIPOS_PAGO_QR])
  tipo?: TipoPagoQr;

  @IsOptional()
  @IsString()
  @MaxLength(7)
  cod_usu_cuenta?: string;

  @IsOptional()
  @IsString()
  @MaxLength(7)
  cod_usu_registra?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;
}

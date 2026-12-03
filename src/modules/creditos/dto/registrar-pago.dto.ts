import { Type } from 'class-transformer';
import { IsNotEmpty, Length } from 'class-validator';
import {
  IsString,
  IsOptional,
  IsNumber,
  IsPositive,
  ValidateNested,
  IsArray,
  ArrayNotEmpty,
  MaxLength,
} from 'class-validator';
import { PagoDto } from '../../pagos-qr/dto/pago.dto';

export class RegistrarPagoDto {
  @IsNumber()
  @IsPositive()
  monto: number;

  // Se ignora si viene `pago`: el tipo lo da la forma de pago (EFECTIVO / QR)
  @IsString()
  @IsOptional()
  tipoPago?: string;

  @IsString()
  @IsOptional()
  obs?: string;

  // Efectivo (por defecto) o QR con la firma del dueño de la cuenta QR
  @IsOptional()
  @ValidateNested()
  @Type(() => PagoDto)
  pago?: PagoDto;
}

/**
 * Descuento al total de los créditos que se están pagando (acuerdo con el cliente).
 * Monto en Bs, no porcentaje. Firma el vendedor que registra el pago (su contraseña)
 * y se elige qué administrador lo autorizó. Sin tope: lo decide el administrador.
 */
export class DescuentoCreditoDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'El descuento debe ser un monto en Bs (máximo 2 decimales)' })
  @IsPositive({ message: 'El descuento debe ser mayor a 0' })
  monto: number;

  @IsString()
  @Length(7, 7, { message: 'Seleccione el administrador que autorizó el descuento' })
  cod_usu_admin: string;

  @IsString()
  @IsNotEmpty({ message: 'El vendedor debe firmar con su contraseña' })
  @MaxLength(100)
  password_vendedor: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  motivo?: string;
}

export class PagoMultipleDto {
  @IsArray()
  @ArrayNotEmpty({ message: 'Debe seleccionar al menos un crédito' })
  @IsString({ each: true })
  @MaxLength(13, { each: true })
  cod_cre: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PagoDto)
  pago?: PagoDto;

  // Descuento acordado con el cliente (opcional)
  @IsOptional()
  @ValidateNested()
  @Type(() => DescuentoCreditoDto)
  descuento?: DescuentoCreditoDto;
}

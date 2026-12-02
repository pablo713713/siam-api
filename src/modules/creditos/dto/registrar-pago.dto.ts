import { Type } from 'class-transformer';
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
}

import { Type } from 'class-transformer';
import {
  IsString, IsNotEmpty, IsBoolean, IsOptional,
  IsArray, ValidateNested, IsInt, IsPositive, IsNumber, Min,
} from 'class-validator';
import { PagoDto } from '../../pagos-qr/dto/pago.dto';
import { AutorizacionPrecioDto } from './autorizacion-precio.dto';

export class DistribucionAlmacenDto {
  @IsString()
  @IsNotEmpty()
  cod_suc: string;

  @IsInt()
  @IsPositive()
  cantidad: number;
}

export class ItemVentaDto {
  @IsInt()
  @IsPositive()
  id_fab: number;

  @IsString()
  @IsNotEmpty()
  cod_fab: string;

  @IsInt()
  @IsPositive()
  cantidad: number;

  @IsNumber()
  @Min(0)
  precio_venta: number;

  @IsNumber()
  @Min(0)
  prec_lista: number;

  @IsInt()
  existencia: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DistribucionAlmacenDto)
  @IsOptional()
  distribucion?: DistribucionAlmacenDto[];
}

export class CreateVentaDto {
  @IsInt()
  @IsPositive()
  cod_cli: number;

  @IsString()
  @IsNotEmpty()
  cod_suc: string;

  @IsBoolean()
  factura: boolean;

  @IsString()
  @IsOptional()
  estado?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  descuento?: number;

  @IsString()
  @IsOptional()
  obs?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ItemVentaDto)
  items: ItemVentaDto[];

  // Efectivo (por defecto) o QR con la firma del dueño de la cuenta QR
  @IsOptional()
  @ValidateNested()
  @Type(() => PagoDto)
  pago?: PagoDto;

  // Firma de un Administrador: solo hace falta si algún precio está por
  // debajo del precio Mayor ("Confirmar venta bajo autorización")
  @IsOptional()
  @ValidateNested()
  @Type(() => AutorizacionPrecioDto)
  autorizacion?: AutorizacionPrecioDto;

  // Se ignora: la venta se registra a nombre del usuario del token.
  // Si se envía y no coincide con el token, la API responde 403.
  @IsOptional()
  @IsString()
  cod_usu: string;
}
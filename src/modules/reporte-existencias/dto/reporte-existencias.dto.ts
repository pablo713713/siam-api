import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/** Filtros del reporte: coincidencia en código de fábrica y/o en descripción. */
export class GenerarReporteDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  cod_fab?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  descripcion?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Seleccione al menos un almacén' })
  @ArrayMaxSize(60)
  @IsString({ each: true })
  @Length(5, 5, { each: true, message: 'Código de almacén no válido' })
  almacenes: string[];

  /** Solo productos con TOTAL > 0 en los almacenes elegidos. */
  @IsOptional()
  @IsBoolean()
  solo_con_existencia?: boolean;
}

export class ModAutoDto {
  @IsInt()
  id_fab: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200, { message: 'El MOD AUTO puede tener hasta 200 caracteres' })
  mod_auto: string;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** Reporte 3 (clasificación): ventas de una sucursal (por defecto MOTOR ZONE) en un período. */
export class ClasificacionDto extends GenerarReporteDto {
  @Matches(FECHA, { message: 'Fecha de inicio no válida' })
  desde: string;

  @Matches(FECHA, { message: 'Fecha de fin no válida' })
  hasta: string;

  @IsOptional()
  @IsString()
  @Length(5, 5, { message: 'Código de sucursal no válido' })
  cod_suc_ventas?: string;
}

/** Reporte guardado: filtros, almacenes y el MOD AUTO de cada producto. */
export class GuardarReporteDto extends GenerarReporteDto {
  // Período de la clasificación (reporte 3), si se usó
  @IsOptional()
  @Matches(FECHA, { message: 'Fecha de inicio no válida' })
  clasif_desde?: string;

  @IsOptional()
  @Matches(FECHA, { message: 'Fecha de fin no válida' })
  clasif_hasta?: string;

  // Sucursal de ventas de la clasificación (null = MOTOR ZONE)
  @IsOptional()
  @IsString()
  @Length(5, 5, { message: 'Código de sucursal no válido' })
  clasif_cod_suc?: string;

  @IsString()
  @IsNotEmpty({ message: 'Ponga un nombre al reporte' })
  @MaxLength(100)
  nombre: string;

  @IsArray()
  @ArrayMaxSize(20000)
  @ValidateNested({ each: true })
  @Type(() => ModAutoDto)
  mod_auto: ModAutoDto[];
}

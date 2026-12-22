import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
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
}

export class ModAutoDto {
  @IsInt()
  id_fab: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200, { message: 'El MOD AUTO puede tener hasta 200 caracteres' })
  mod_auto: string;
}

/** Reporte guardado: filtros, almacenes y el MOD AUTO de cada producto. */
export class GuardarReporteDto extends GenerarReporteDto {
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

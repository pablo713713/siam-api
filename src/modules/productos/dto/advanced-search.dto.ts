import { IsOptional, IsString, MaxLength, IsInt, Min, IsIn } from 'class-validator';
import { Type } from 'class-transformer';

export class AdvancedSearchProductoDto {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsString()
  codigo?: string;

  // Si se envía, cada producto trae su stock en ese almacén (stockAlmacen)
  @IsOptional()
  @IsString()
  @MaxLength(5)
  cod_suc?: string;

  // Orden de los resultados: por defecto código de fábrica, ascendente
  @IsOptional()
  @IsIn(['codFab', 'marca', 'descPro'], { message: 'orden debe ser codFab, marca o descPro' })
  orden?: 'codFab' | 'marca' | 'descPro';

  @IsOptional()
  @IsIn(['asc', 'desc'], { message: 'dir debe ser asc o desc' })
  dir?: 'asc' | 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number = 20;
}

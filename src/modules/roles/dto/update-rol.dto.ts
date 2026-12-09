import { IsString, IsOptional, MaxLength } from 'class-validator';

/**
 * Al editar un rol solo se cambia la descripción. El nombre no: el código
 * reconoce los roles por su nombre ("Administrador", "Vendedor", ...), así que
 * renombrarlo dejaría sin permisos a quienes lo tienen. `nombre` se acepta solo
 * para avisar con un error claro si alguien intenta cambiarlo.
 */
export class UpdateRolDto {
  @IsString()
  @IsOptional()
  @MaxLength(50)
  nombre?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  descripcion?: string;
}

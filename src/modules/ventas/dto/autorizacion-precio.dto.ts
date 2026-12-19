import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';

/**
 * Firma de un Administrador para vender por debajo del precio Mayor
 * (p. ej. productos que llevan años sin venderse). Elige su usuario en el
 * combo y pone su contraseña. La contraseña solo se usa para verificar.
 */
export class AutorizacionPrecioDto {
  @IsString()
  @Length(7, 7, { message: 'Seleccione el administrador que autoriza' })
  cod_usu_admin: string;

  @IsString()
  @IsNotEmpty({ message: 'El administrador debe ingresar su contraseña' })
  @MaxLength(100)
  password_admin: string;

  @IsOptional()
  @IsString()
  @MaxLength(200, { message: 'El motivo puede tener hasta 200 caracteres' })
  motivo?: string;
}

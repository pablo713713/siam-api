import { IsNotEmpty, IsString, Length, MaxLength } from 'class-validator';

/** Firma del revisor: elige su usuario en el combo y pone su contraseña. */
export class RevisarVentaDto {
  @IsString()
  @Length(7, 7, { message: 'Seleccione el revisor' })
  cod_usu_revisor: string;

  @IsString()
  @IsNotEmpty({ message: 'El revisor debe ingresar su contraseña' })
  @MaxLength(100)
  password_revisor: string;
}

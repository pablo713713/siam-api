import { IsBoolean } from 'class-validator';

/** Marcas de un almacén (pantalla Administración → Almacenes). */
export class ActualizarAlmacenConfigDto {
  @IsBoolean({ message: 'kardex debe ser verdadero o falso' })
  kardex: boolean;

  @IsBoolean({ message: 'traspaso_interno debe ser verdadero o falso' })
  traspaso_interno: boolean;

  @IsBoolean({ message: 'traspaso_externo debe ser verdadero o falso' })
  traspaso_externo: boolean;
}

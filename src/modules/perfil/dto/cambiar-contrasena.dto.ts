import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class CambiarContrasenaDto {
  @IsString()
  @IsNotEmpty({ message: 'Ingrese su contraseña actual' })
  @MaxLength(100)
  actual: string;

  @IsString()
  @MinLength(3, {
    message: 'La contraseña nueva debe tener al menos 3 caracteres',
  })
  @MaxLength(100)
  nueva: string;
}

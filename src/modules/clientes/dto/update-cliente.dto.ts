import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

const recortar = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Edición de los datos del cliente (Administrador). Mismos campos que el alta,
 * todos opcionales: solo se cambia lo que llega. El crédito y las devoluciones
 * se editan aparte (PUT :cod_cli/extension).
 */
export class UpdateClienteDto {
  @Transform(recortar)
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'El nombre no puede quedar vacío' })
  @MaxLength(30)
  nom_cli?: string;

  @Transform(recortar)
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'El apellido no puede quedar vacío' })
  @MaxLength(50)
  ape_cli?: string;

  @Transform(recortar)
  @IsOptional()
  @IsString()
  @MaxLength(150)
  razon_social?: string;

  @IsOptional()
  @IsIn(['CI', 'NIT', 'NIN'], {
    message: 'Tipo de documento: CI, NIT o NIN (ninguno)',
  })
  tipo_doc?: 'CI' | 'NIT' | 'NIN';

  @Transform(recortar)
  @IsOptional()
  @IsString()
  @MaxLength(20)
  num_ci_nit?: string;

  @Transform(recortar)
  @IsOptional()
  @IsString()
  @MaxLength(15)
  telefono?: string;

  @Transform(recortar)
  @IsOptional()
  @IsString()
  @MaxLength(20)
  celular?: string;

  // Ubicación de la tienda del cliente (CLIENTE.DOMICILIO)
  @Transform(recortar)
  @IsOptional()
  @IsString()
  @MaxLength(255)
  domicilio?: string;

  @Transform(recortar)
  @IsOptional()
  @IsString()
  @MaxLength(50)
  email?: string;

  @Transform(recortar)
  @IsOptional()
  @IsString()
  @MaxLength(50)
  ciudad?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  codigo?: string;
}

import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { TIPOS_DOCUMENTO_KARDEX } from '../kardex-documento.service';

export class DocumentoKardexDto {
  @IsIn(TIPOS_DOCUMENTO_KARDEX as unknown as string[], { message: 'Tipo de documento no válido' })
  tipo: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  codigo: string;
}

import { IsBoolean, IsOptional, IsNumber, IsString, MaxLength, Min } from 'class-validator';

export class UpdateClienteExtensionDto {
  @IsBoolean()
  @IsOptional()
  acepta_devoluciones?: boolean;

  @IsNumber()
  @IsOptional()
  @Min(0)
  limite_credito?: number;

  // Compras a crédito: false = sin crédito; true = con el tope limite_credito (> 0).
  // Sin este campo, limite_credito se guarda como antes (0 = el del sistema anterior).
  @IsBoolean()
  @IsOptional()
  credito_habilitado?: boolean;

  @IsNumber()
  @IsOptional()
  @Min(0)
  nivel_fidelidad?: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  observaciones?: string;
}
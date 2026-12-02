/**
 * Empresas que pueden usar SIAM. Por defecto solo la 001 (MAC): su forma de
 * vender (todo desde MOTOR ZONE) no sirve para empresas que venden desde
 * varias sucursales. Se puede ampliar con EMPRESAS_HABILITADAS=001,002 en el .env.
 */
export function empresaHabilitada(cod_emp: string | null | undefined): boolean {
  const habilitadas = (process.env.EMPRESAS_HABILITADAS ?? '001')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
  return habilitadas.includes(String(cod_emp ?? '').trim());
}

export const MENSAJE_EMPRESA_NO_HABILITADA =
  'SIAM solo está habilitado para la empresa MAC. Su usuario pertenece a otra empresa.';

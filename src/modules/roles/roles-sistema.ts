/**
 * Roles que el código usa por su nombre para dar permisos. No se pueden
 * renombrar ni eliminar desde la pantalla Roles: sin ellos el sistema deja de
 * funcionar (por ejemplo, sin "Administrador" nadie puede volver a asignar roles).
 */
export const ROL_ADMINISTRADOR = 'Administrador';
export const ROL_ENCARGADO_ALMACEN = 'Encargado de Almacen';
export const ROL_KARDEX = 'Acceso al Kardex';
// Pantalla Registro de productos (bloque 16 de sql/siam_scripts.sql)
export const ROL_REGISTRO_PRODUCTOS = 'Registro de Productos';
// Área de créditos, separada de Vendedor (bloque 17 de sql/siam_scripts.sql)
export const ROL_CREDITOS = 'Créditos';
// Área de reportes de existencias (bloque 18)
export const ROL_REPORTES = 'Reportes';

/**
 * Vendedor, Revisor y Cuenta QR se pueden configurar en el .env (ROL_VENDEDOR,
 * ROL_REVISOR, ROL_CUENTA_QR); se usan los mismos valores por defecto que
 * UsuariosService.
 */
export function rolesDelSistema(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return [
    ROL_ADMINISTRADOR,
    ROL_ENCARGADO_ALMACEN,
    ROL_KARDEX,
    ROL_REGISTRO_PRODUCTOS,
    ROL_CREDITOS,
    ROL_REPORTES,
    env.ROL_VENDEDOR || 'Vendedor',
    env.ROL_REVISOR || 'Revisor',
    env.ROL_CUENTA_QR || 'Cuenta QR',
  ];
}

export function esRolDelSistema(
  nombre: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return rolesDelSistema(env).includes(nombre.trim());
}

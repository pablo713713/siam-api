import { esRolDelSistema, rolesDelSistema } from './roles-sistema';

describe('roles del sistema', () => {
  it('son los 9 que usa el código', () => {
    expect(rolesDelSistema({})).toEqual([
      'Administrador',
      'Encargado de Almacen',
      'Acceso al Kardex',
      'Registro de Productos',
      'Créditos',
      'Reportes',
      'Vendedor',
      'Revisor',
      'Cuenta QR',
    ]);
  });

  it('respeta los nombres configurados en el .env', () => {
    const env = { ROL_VENDEDOR: 'Ventas' };
    expect(esRolDelSistema('Ventas', env)).toBe(true);
    expect(esRolDelSistema('Vendedor', env)).toBe(false);
  });
});

import { cargoPorRoles } from './cargo-por-roles';

const CARGOS = [
  { codCar: '001', descCar: 'ADMINISTRADOR' },
  { codCar: '002', descCar: 'VENDEDOR' },
  { codCar: '003', descCar: 'ENCARGADO DE ALMACÉN' },
  { codCar: '004', descCar: 'CAJERO' },
];

describe('cargoPorRoles', () => {
  it('elige el cargo del rol de más jerarquía', () => {
    expect(cargoPorRoles(['Vendedor', 'Administrador'], CARGOS)).toBe('001');
    expect(cargoPorRoles(['Vendedor', 'Encargado de Almacen'], CARGOS)).toBe(
      '003',
    );
    expect(cargoPorRoles(['Cuenta QR'], CARGOS)).toBe('004');
  });

  it('sin coincidencia usa el cargo vendedor', () => {
    expect(cargoPorRoles(['Acceso al Kardex'], CARGOS)).toBe('002');
    expect(cargoPorRoles([], CARGOS)).toBe('002');
  });

  it('sin cargo vendedor usa el primero por código', () => {
    expect(
      cargoPorRoles(
        [],
        [
          { codCar: '009', descCar: 'CHOFER' },
          { codCar: '005', descCar: 'GERENTE' },
        ],
      ),
    ).toBe('005');
  });

  it('sin cargos devuelve null', () => {
    expect(cargoPorRoles(['Vendedor'], [])).toBeNull();
  });
});

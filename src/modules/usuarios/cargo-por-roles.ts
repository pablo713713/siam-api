/**
 * El formulario de alta ya no pide cargo ni sucursal: los permisos de SIAM salen
 * de los roles. Pero USUARIO.COD_CAR es obligatorio en la base legacy, así que
 * se elige el cargo cuyo nombre corresponde al rol de más jerarquía marcado.
 *
 * Orden de jerarquía y palabras que se buscan en CARGO.DESC_CAR (sin tildes ni
 * mayúsculas). Si ningún rol coincide con un cargo, se usa el cargo "vendedor";
 * si tampoco existe, el primer cargo por código.
 */
const JERARQUIA: { rol: string; palabras: string[] }[] = [
  { rol: 'Administrador', palabras: ['ADMIN'] },
  {
    rol: 'Encargado de Almacen',
    palabras: ['ENCARGADO', 'ALMACEN', 'ALMACENERO'],
  },
  { rol: 'Revisor', palabras: ['REVISOR'] },
  { rol: 'Cuenta QR', palabras: ['CAJ'] },
  { rol: 'Créditos', palabras: ['CREDITO', 'COBRA'] },
  { rol: 'Reportes', palabras: ['REPORT'] },
  { rol: 'Vendedor', palabras: ['VENDEDOR', 'VENTA'] },
];

const normalizar = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();

export interface Cargo {
  codCar: string;
  descCar: string;
}

export function cargoPorRoles(
  rolesElegidos: string[],
  cargos: Cargo[],
): string | null {
  if (!cargos.length) return null;
  const buscar = (palabras: string[]) =>
    cargos.find((c) => palabras.some((p) => normalizar(c.descCar).includes(p)));

  for (const { rol, palabras } of JERARQUIA) {
    if (!rolesElegidos.includes(rol)) continue;
    const c = buscar(palabras);
    if (c) return c.codCar;
  }
  const vendedor = buscar(['VENDEDOR']);
  if (vendedor) return vendedor.codCar;
  return [...cargos].sort((a, b) => a.codCar.localeCompare(b.codCar))[0].codCar;
}

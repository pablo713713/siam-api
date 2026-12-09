/**
 * Almacenes que estaban fijos en el código. Desde el bloque 14 de
 * sql/siam_scripts.sql la configuración vive en SISTEMA_ALMACEN_CONFIG y la
 * gestiona el Administrador; esta lista solo se usa como respaldo mientras
 * esa tabla no exista.
 */
export const ALMACENES_AUTORIZADOS_MAC = [
  '00011', // MOTOR ZONE (Principal)
  '00005', // ALMACEN II
  '00006', // ALMACEN III
  '00007', // ALMACEN IV
  '00010', // ALMACEN 2H
  '00012', // DPTO MOTOR ZONE (DEPOSITO M.Z.)
  '00013', // ROD ZONE
  '00014', // DEPTO ROD ZONE (DEPOSITO ROD ZONE)
];

// Almacén principal: único desde el que se puede vender (empresa 001).
// Es el ÚNICO lugar donde está escrito: todo el backend lo importa de aquí.
export const COD_SUC_PRINCIPAL = '00011';
export const NOM_SUC_PRINCIPAL = 'MOTOR ZONE';

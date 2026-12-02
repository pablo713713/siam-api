import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ALMACENES_AUTORIZADOS_MAC } from '../productos/productos.service';

export const ROL_KARDEX = 'Acceso al Kardex';

export interface AlmacenKardex {
  codSuc: string;
  nomSuc: string;
}

/**
 * Qué almacenes puede ver cada usuario en el Kardex (bloque 13 de sql/siam_scripts.sql).
 * - Administrador: todos los almacenes habilitados, sin asignación.
 * - Rol "Acceso al Kardex": solo los asignados en SISTEMA_USUARIO_KARDEX.
 * - Cualquier otro: ninguno.
 * Es independiente de los almacenes para traspasos (SISTEMA_USUARIO_ALMACEN).
 */
@Injectable()
export class KardexAccesoService {
  private readonly logger = new Logger(KardexAccesoService.name);
  private tablaLista = false;

  constructor(private readonly dataSource: DataSource) {}

  async tablaDisponible(): Promise<boolean> {
    if (this.tablaLista) return true;
    const r = await this.dataSource.query<{ ok: number | null }[]>(
      `SELECT OBJECT_ID('dbo.SISTEMA_USUARIO_KARDEX', 'U') as ok`,
    );
    this.tablaLista = r[0]?.ok != null;
    if (!this.tablaLista)
      this.logger.warn(
        'Falta SISTEMA_USUARIO_KARDEX: ejecute el bloque 13 de sql/siam_scripts.sql.',
      );
    return this.tablaLista;
  }

  private async sucursales(codigos: string[]): Promise<AlmacenKardex[]> {
    if (codigos.length === 0) return [];
    const ph = codigos.map((_, i) => `@${i}`).join(', ');
    return this.dataSource.query<AlmacenKardex[]>(
      `
      SELECT COD_SUC as codSuc, NOM_SUC as nomSuc
      FROM SUCURSAL
      WHERE COD_SUC IN (${ph})
      ORDER BY CASE WHEN COD_SUC = '00011' THEN 0 ELSE 1 END, NOM_SUC ASC
    `,
      codigos,
    );
  }

  /** Almacenes asignados a un usuario (sin considerar si es Administrador). */
  async asignados(cod_usu: string): Promise<AlmacenKardex[]> {
    if (!(await this.tablaDisponible())) return [];
    const filas = await this.dataSource.query<{ codSuc: string }[]>(
      `SELECT cod_suc as codSuc FROM SISTEMA_USUARIO_KARDEX WHERE cod_usu = @0 AND activo = 1`,
      [cod_usu],
    );
    const habilitados = filas
      .map((f) => f.codSuc.trim())
      .filter((c) => ALMACENES_AUTORIZADOS_MAC.includes(c));
    return this.sucursales(habilitados);
  }

  /** Almacenes cuyo kardex puede ver el usuario en sesión. */
  async permitidos(user: JwtPayload): Promise<AlmacenKardex[]> {
    if (user.roles?.includes('Administrador'))
      return this.sucursales([...ALMACENES_AUTORIZADOS_MAC]);
    if (!user.roles?.includes(ROL_KARDEX)) return [];
    return this.asignados(user.cod_usu);
  }

  /** Lanza 403 si el usuario no puede ver el kardex de ese almacén. */
  async exigir(user: JwtPayload, cod_suc: string): Promise<void> {
    const permitidos = await this.permitidos(user);
    if (!permitidos.some((a) => a.codSuc === cod_suc)) {
      throw new ForbiddenException(
        'No tiene acceso al kardex de este almacén.',
      );
    }
  }

  async asignar(
    cod_usu: string,
    cod_suc: string,
  ): Promise<{ message: string }> {
    if (!(await this.tablaDisponible())) {
      throw new BadRequestException(
        'Falta ejecutar el bloque 13 del script de base de datos (SISTEMA_USUARIO_KARDEX).',
      );
    }
    if (!ALMACENES_AUTORIZADOS_MAC.includes(cod_suc)) {
      throw new BadRequestException(
        'Ese almacén no está habilitado en el sistema.',
      );
    }
    const usuario = await this.dataSource.query<{ c: string }[]>(
      `SELECT COD_USU as c FROM USUARIO WHERE COD_USU = @0`,
      [cod_usu],
    );
    if (usuario.length === 0)
      throw new NotFoundException(`El usuario ${cod_usu} no existe`);

    const existe = await this.dataSource.query<
      { id: number; activo: boolean | number }[]
    >(
      `SELECT id, activo FROM SISTEMA_USUARIO_KARDEX WHERE cod_usu = @0 AND cod_suc = @1`,
      [cod_usu, cod_suc],
    );
    if (existe[0]) {
      if (Number(existe[0].activo) === 1 || existe[0].activo === true) {
        throw new ConflictException(
          'El usuario ya tiene acceso al kardex de ese almacén',
        );
      }
      await this.dataSource.query(
        `UPDATE SISTEMA_USUARIO_KARDEX SET activo = 1 WHERE id = @0`,
        [existe[0].id],
      );
    } else {
      await this.dataSource.query(
        `INSERT INTO SISTEMA_USUARIO_KARDEX (cod_usu, cod_suc) VALUES (@0, @1)`,
        [cod_usu, cod_suc],
      );
    }
    return { message: `Acceso al kardex del almacén ${cod_suc} asignado` };
  }

  async quitar(cod_usu: string, cod_suc: string): Promise<{ message: string }> {
    if (!(await this.tablaDisponible()))
      throw new NotFoundException('El usuario no tiene ese acceso');
    const r = await this.dataSource.query<{ id: number }[]>(
      `SELECT id FROM SISTEMA_USUARIO_KARDEX WHERE cod_usu = @0 AND cod_suc = @1 AND activo = 1`,
      [cod_usu, cod_suc],
    );
    if (r.length === 0)
      throw new NotFoundException(
        'El usuario no tiene acceso al kardex de ese almacén',
      );
    await this.dataSource.query(
      `UPDATE SISTEMA_USUARIO_KARDEX SET activo = 0 WHERE id = @0`,
      [r[0].id],
    );
    return { message: `Acceso al kardex del almacén ${cod_suc} quitado` };
  }
}

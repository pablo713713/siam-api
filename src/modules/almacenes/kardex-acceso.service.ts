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
import { AlmacenConfigService } from './almacen-config.service';
import { ROL_KARDEX } from '../roles/roles-sistema';

export { ROL_KARDEX };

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

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: AlmacenConfigService,
  ) {}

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

  /** Almacenes asignados a un usuario que siguen con el kardex habilitado en su empresa. */
  async asignados(cod_usu: string, cod_emp: string): Promise<AlmacenKardex[]> {
    if (!(await this.tablaDisponible())) return [];
    const filas = await this.dataSource.query<{ codSuc: string }[]>(
      `SELECT cod_suc as codSuc FROM SISTEMA_USUARIO_KARDEX WHERE cod_usu = @0 AND activo = 1`,
      [cod_usu],
    );
    const asignados = new Set(filas.map((f) => f.codSuc.trim()));
    return (await this.config.habilitados(cod_emp, 'KARDEX')).filter((a) => asignados.has(a.codSuc.trim()));
  }

  /** Almacenes cuyo kardex puede ver el usuario en sesión (solo de su empresa). */
  async permitidos(user: JwtPayload): Promise<AlmacenKardex[]> {
    if (user.roles?.includes('Administrador')) return this.config.habilitados(user.cod_emp, 'KARDEX');
    if (!user.roles?.includes(ROL_KARDEX)) return [];
    return this.asignados(user.cod_usu, user.cod_emp);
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
    cod_emp: string,
  ): Promise<{ message: string }> {
    if (!(await this.tablaDisponible())) {
      throw new BadRequestException(
        'Falta ejecutar el bloque 13 del script de base de datos (SISTEMA_USUARIO_KARDEX).',
      );
    }
    if (!(await this.config.codigos(cod_emp, 'KARDEX')).includes(cod_suc)) {
      throw new BadRequestException(
        'Ese almacén no tiene el kardex habilitado (Administración → Almacenes).',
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

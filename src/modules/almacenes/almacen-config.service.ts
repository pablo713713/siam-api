import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  ALMACENES_AUTORIZADOS_MAC,
  COD_SUC_PRINCIPAL,
} from './almacenes.constants';

export type MarcaAlmacen = 'KARDEX' | 'TRASPASO_INTERNO' | 'TRASPASO_EXTERNO';
export const MARCAS_ALMACEN: MarcaAlmacen[] = [
  'KARDEX',
  'TRASPASO_INTERNO',
  'TRASPASO_EXTERNO',
];

export interface AlmacenBasico {
  codSuc: string;
  nomSuc: string;
}

export interface AlmacenConfig extends AlmacenBasico {
  kardex: boolean;
  traspasoInterno: boolean;
  traspasoExterno: boolean;
}

/** Respaldo mientras no exista SISTEMA_ALMACEN_CONFIG (antes del bloque 14). */
const RESPALDO: Record<MarcaAlmacen, string[]> = {
  KARDEX: ALMACENES_AUTORIZADOS_MAC,
  TRASPASO_INTERNO: ALMACENES_AUTORIZADOS_MAC,
  TRASPASO_EXTERNO: [],
};

/**
 * Qué almacenes de la empresa se usan para kardex, traspaso interno y traspaso
 * externo (SISTEMA_ALMACEN_CONFIG, bloque 14). La gestiona el Administrador.
 * Siempre se filtra por la empresa del usuario: nunca se ven ni se configuran
 * almacenes de otra empresa.
 */
@Injectable()
export class AlmacenConfigService {
  private readonly logger = new Logger(AlmacenConfigService.name);
  private tablaLista = false;

  constructor(private readonly dataSource: DataSource) {}

  async tablaDisponible(): Promise<boolean> {
    if (this.tablaLista) return true;
    const r = await this.dataSource.query<{ ok: number | null }[]>(
      `SELECT OBJECT_ID('dbo.SISTEMA_ALMACEN_CONFIG', 'U') as ok`,
    );
    this.tablaLista = r[0]?.ok != null;
    if (!this.tablaLista)
      this.logger.warn(
        'Falta SISTEMA_ALMACEN_CONFIG: ejecute el bloque 14 de sql/siam_scripts.sql.',
      );
    return this.tablaLista;
  }

  private ordenSql(alias: string) {
    return `ORDER BY CASE WHEN ${alias}.COD_SUC = '${COD_SUC_PRINCIPAL}' THEN 0 ELSE 1 END, ${alias}.NOM_SUC ASC`;
  }

  /** Almacenes de la empresa con una marca activa (MOTOR ZONE primero). */
  async habilitados(
    cod_emp: string,
    marca: MarcaAlmacen,
  ): Promise<AlmacenBasico[]> {
    if (!MARCAS_ALMACEN.includes(marca))
      throw new BadRequestException('Marca de almacén no válida');
    if (await this.tablaDisponible()) {
      return this.dataSource.query<AlmacenBasico[]>(
        `
        SELECT s.COD_SUC as codSuc, s.NOM_SUC as nomSuc
        FROM SISTEMA_ALMACEN_CONFIG c
        INNER JOIN SUCURSAL s ON s.COD_SUC = c.COD_SUC
        WHERE s.COD_EMP = @0 AND c.${marca} = 1
        ${this.ordenSql('s')}
      `,
        [cod_emp],
      );
    }
    const codigos = RESPALDO[marca];
    if (codigos.length === 0) return [];
    const ph = codigos.map((_, i) => `@${i + 1}`).join(', ');
    return this.dataSource.query<AlmacenBasico[]>(
      `
      SELECT s.COD_SUC as codSuc, s.NOM_SUC as nomSuc
      FROM SUCURSAL s
      WHERE s.COD_EMP = @0 AND s.COD_SUC IN (${ph})
      ${this.ordenSql('s')}
    `,
      [cod_emp, ...codigos],
    );
  }

  async codigos(cod_emp: string, marca: MarcaAlmacen): Promise<string[]> {
    return (await this.habilitados(cod_emp, marca)).map((a) => a.codSuc.trim());
  }

  /** Todos los almacenes de la empresa con sus tres marcas (pantalla de Administración). */
  async listar(
    cod_emp: string,
  ): Promise<{ tablaDisponible: boolean; almacenes: AlmacenConfig[] }> {
    const tabla = await this.tablaDisponible();
    const filas = await this.dataSource.query<
      {
        codSuc: string;
        nomSuc: string;
        kardex: number | boolean;
        interno: number | boolean;
        externo: number | boolean;
      }[]
    >(
      tabla
        ? `
      SELECT s.COD_SUC as codSuc, s.NOM_SUC as nomSuc,
             ISNULL(c.KARDEX, 0) as kardex, ISNULL(c.TRASPASO_INTERNO, 0) as interno,
             ISNULL(c.TRASPASO_EXTERNO, 0) as externo
      FROM SUCURSAL s
      LEFT JOIN SISTEMA_ALMACEN_CONFIG c ON c.COD_SUC = s.COD_SUC
      WHERE s.COD_EMP = @0
      ${this.ordenSql('s')}
    `
        : `
      SELECT s.COD_SUC as codSuc, s.NOM_SUC as nomSuc, 0 as kardex, 0 as interno, 0 as externo
      FROM SUCURSAL s WHERE s.COD_EMP = @0
      ${this.ordenSql('s')}
    `,
      [cod_emp],
    );
    const si = (v: number | boolean) => v === true || Number(v) === 1;
    return {
      tablaDisponible: tabla,
      almacenes: filas.map((f) => ({
        codSuc: f.codSuc.trim(),
        nomSuc: f.nomSuc,
        kardex: tabla
          ? si(f.kardex)
          : RESPALDO.KARDEX.includes(f.codSuc.trim()),
        traspasoInterno: tabla
          ? si(f.interno)
          : RESPALDO.TRASPASO_INTERNO.includes(f.codSuc.trim()),
        traspasoExterno: tabla ? si(f.externo) : false,
      })),
    };
  }

  async actualizar(
    cod_suc: string,
    marcas: {
      kardex: boolean;
      traspaso_interno: boolean;
      traspaso_externo: boolean;
    },
    cod_emp: string,
    cod_usu: string,
  ): Promise<{ antes: AlmacenConfig; despues: AlmacenConfig }> {
    if (!(await this.tablaDisponible())) {
      throw new BadRequestException(
        'Falta ejecutar el bloque 14 del script de base de datos (SISTEMA_ALMACEN_CONFIG).',
      );
    }
    const { almacenes } = await this.listar(cod_emp);
    const antes = almacenes.find((a) => a.codSuc === cod_suc);
    if (!antes)
      throw new NotFoundException(
        'Ese almacén no existe o no pertenece a su empresa.',
      );

    await this.dataSource.query(
      `
      MERGE SISTEMA_ALMACEN_CONFIG WITH (HOLDLOCK) AS t
      USING (SELECT @0 AS COD_SUC) AS s ON t.COD_SUC = s.COD_SUC
      WHEN MATCHED THEN UPDATE SET
        KARDEX = @1, TRASPASO_INTERNO = @2, TRASPASO_EXTERNO = @3, COD_USU_MOD = @4,
        UPDATED_AT = DATEADD(HOUR, -4, SYSUTCDATETIME())
      WHEN NOT MATCHED THEN INSERT (COD_SUC, KARDEX, TRASPASO_INTERNO, TRASPASO_EXTERNO, COD_USU_MOD)
        VALUES (@0, @1, @2, @3, @4);
    `,
      [
        cod_suc,
        marcas.kardex ? 1 : 0,
        marcas.traspaso_interno ? 1 : 0,
        marcas.traspaso_externo ? 1 : 0,
        cod_usu,
      ],
    );

    return {
      antes,
      despues: {
        ...antes,
        kardex: marcas.kardex,
        traspasoInterno: marcas.traspaso_interno,
        traspasoExterno: marcas.traspaso_externo,
      },
    };
  }
}
